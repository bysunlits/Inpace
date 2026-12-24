import type { StreamEvent } from "../types/inpace";

export type StreamConnectionState = "disconnected" | "connecting" | "connected" | "unauthorized";

export interface EventStreamCallbacks {
  onEvent: (event: StreamEvent) => void;
  onStateChange?: (state: StreamConnectionState, error?: string) => void;
}

export interface EventStreamOptions {
  baseUrl: string;
  token?: string | null;
  sinceVersion?: number;
  fetchImpl?: typeof fetch;
  /** Reconnect if no bytes (including `: keepalive`) arrive within this window. Server keepalive is 15s. */
  heartbeatTimeoutMs?: number;
  /** Abort hanging initial TCP/TLS handshakes after this timeout. */
  connectTimeoutMs?: number;
}

/**
 * Fetch-based SSE client supporting `Authorization: Bearer` headers (required on Android Tauri WebView
 * where browser `EventSource` cannot attach custom Authorization headers), `Last-Event-ID` resume,
 * heartbeat liveness detection for silent Android Doze drops, and instant foreground reconnect.
 */
export class InpaceEventStream {
  private baseUrl: string;
  private token: string | null;
  private lastVersion: number;
  private readonly fetchImpl: typeof fetch;
  private readonly callbacks: EventStreamCallbacks;
  private readonly heartbeatTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private abortController: AbortController | null = null;
  private running = false;
  private lastActivityMs = 0;
  private wakeSleepFn: (() => void) | null = null;
  private forceImmediateRetry = false;

  constructor(options: EventStreamOptions, callbacks: EventStreamCallbacks) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
    this.lastVersion = options.sinceVersion ?? 0;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.callbacks = callbacks;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 35_000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
  }

  updateLastVersion(version: number): void {
    if (version > this.lastVersion) {
      this.lastVersion = version;
    }
  }

  getLastActivityMs(): number {
    return this.lastActivityMs;
  }

  isStale(maxSilenceMs = 25_000): boolean {
    if (this.lastActivityMs === 0) return true;
    return Date.now() - this.lastActivityMs > maxSilenceMs;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    void this.loop();
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
    this.abortController = null;
    this.wakeSleep();
    this.callbacks.onStateChange?.("disconnected");
  }

  /**
   * Aborts any stalled socket or pending backoff delay and reconnects immediately with reset backoff.
   */
  reconnectNow(): void {
    if (!this.running) {
      this.start();
      return;
    }
    this.forceImmediateRetry = true;
    this.abortController?.abort();
    this.wakeSleep();
  }

  private wakeSleep(): void {
    const fn = this.wakeSleepFn;
    this.wakeSleepFn = null;
    fn?.();
  }

  private sleepCancellable(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wakeSleepFn = null;
        resolve();
      }, ms);
      this.wakeSleepFn = () => {
        clearTimeout(timer);
        this.wakeSleepFn = null;
        resolve();
      };
    });
  }

  private async loop(): Promise<void> {
    let backoffMs = 1000;

    while (this.running) {
      if (this.forceImmediateRetry) {
        backoffMs = 1000;
        this.forceImmediateRetry = false;
      }

      this.callbacks.onStateChange?.("connecting");
      const controller = new AbortController();
      this.abortController = controller;
      let connectTimedOut = false;
      const connectTimer = setTimeout(() => {
        connectTimedOut = true;
        controller.abort();
      }, this.connectTimeoutMs);

      try {
        const headers: Record<string, string> = {
          Accept: "text/event-stream",
        };
        if (this.token) {
          headers["Authorization"] = `Bearer ${this.token}`;
        }
        if (this.lastVersion > 0) {
          headers["Last-Event-ID"] = String(this.lastVersion);
        }

        const qs = this.lastVersion > 0 ? `?since_version=${this.lastVersion}` : "";
        const resp = await this.fetchImpl(`${this.baseUrl}/v1/stream${qs}`, {
          method: "GET",
          headers,
          credentials: "include",
          signal: controller.signal,
        });
        clearTimeout(connectTimer);

        if (resp.status === 401) {
          this.callbacks.onStateChange?.("unauthorized", "Unauthorized SSE connection");
          this.running = false;
          return;
        }
        if (!resp.ok || !resp.body) {
          throw new Error(`SSE stream failed with HTTP ${resp.status}`);
        }

        backoffMs = 1000;
        this.lastActivityMs = Date.now();
        this.callbacks.onStateChange?.("connected");
        await this.readStream(resp.body, controller);

        if (this.running && !this.forceImmediateRetry) {
          this.callbacks.onStateChange?.("disconnected", "SSE stream closed by server");
        }
      } catch (err) {
        clearTimeout(connectTimer);
        if (!this.running) {
          return;
        }
        const msg = connectTimedOut
          ? "SSE connect timeout"
          : err instanceof Error
            ? err.message
            : String(err);
        if (!this.forceImmediateRetry) {
          this.callbacks.onStateChange?.("disconnected", msg);
        }
      } finally {
        clearTimeout(connectTimer);
        if (this.abortController === controller) {
          this.abortController = null;
        }
      }

      if (!this.running) {
        return;
      }
      if (this.forceImmediateRetry) {
        backoffMs = 1000;
        this.forceImmediateRetry = false;
        continue;
      }

      await this.sleepCancellable(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30_000);
    }
  }

  private async readStream(
    body: ReadableStream<Uint8Array>,
    controller: AbortController,
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let eventName = "";
    let dataLines: string[] = [];
    let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatExpired = false;

    const resetWatchdog = () => {
      if (heartbeatTimer !== null) {
        clearTimeout(heartbeatTimer);
      }
      if (this.heartbeatTimeoutMs > 0) {
        heartbeatTimer = setTimeout(() => {
          heartbeatExpired = true;
          controller.abort();
        }, this.heartbeatTimeoutMs);
      }
    };

    resetWatchdog();

    try {
      while (this.running) {
        const { done, value } = await reader.read();
        if (done) {
          return;
        }
        this.lastActivityMs = Date.now();
        resetWatchdog();
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
          buffer = buffer.slice(newlineIdx + 1);

          if (line === "") {
            if (dataLines.length > 0 && (eventName === "" || eventName === "change")) {
              const raw = dataLines.join("\n");
              try {
                const parsed = JSON.parse(raw) as StreamEvent;
                this.updateLastVersion(parsed.state_version);
                this.callbacks.onEvent(parsed);
              } catch {
                // Ignore malformed keepalive or non-JSON frames.
              }
            }
            eventName = "";
            dataLines = [];
          } else if (line.startsWith(":")) {
            // Keepalive comment — already reset watchdog above.
          } else if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          } else if (line.startsWith("id:")) {
            const idNum = Number(line.slice(3).trim());
            if (Number.isFinite(idNum)) {
              this.updateLastVersion(idNum);
            }
          }

          newlineIdx = buffer.indexOf("\n");
        }
      }
    } catch (err) {
      if (heartbeatExpired) {
        throw new Error("SSE heartbeat timeout");
      }
      throw err;
    } finally {
      if (heartbeatTimer !== null) {
        clearTimeout(heartbeatTimer);
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore release errors when stream is already cancelled.
      }
    }
  }
}
