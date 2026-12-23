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
}

/**
 * Fetch-based SSE client supporting `Authorization: Bearer` headers (required on Android Tauri WebView
 * where browser `EventSource` cannot attach custom Authorization headers) and `Last-Event-ID` resume.
 */
export class InpaceEventStream {
  private baseUrl: string;
  private token: string | null;
  private lastVersion: number;
  private readonly fetchImpl: typeof fetch;
  private readonly callbacks: EventStreamCallbacks;
  private abortController: AbortController | null = null;
  private running = false;

  constructor(options: EventStreamOptions, callbacks: EventStreamCallbacks) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
    this.lastVersion = options.sinceVersion ?? 0;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.callbacks = callbacks;
  }

  updateLastVersion(version: number): void {
    if (version > this.lastVersion) {
      this.lastVersion = version;
    }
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
    this.callbacks.onStateChange?.("disconnected");
  }

  private async loop(): Promise<void> {
    let backoffMs = 1000;

    while (this.running) {
      this.callbacks.onStateChange?.("connecting");
      this.abortController = new AbortController();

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
          signal: this.abortController.signal,
        });

        if (resp.status === 401) {
          this.callbacks.onStateChange?.("unauthorized", "Unauthorized SSE connection");
          this.running = false;
          return;
        }
        if (!resp.ok || !resp.body) {
          throw new Error(`SSE stream failed with HTTP ${resp.status}`);
        }

        backoffMs = 1000;
        this.callbacks.onStateChange?.("connected");
        await this.readStream(resp.body);
      } catch (err) {
        if (!this.running) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.callbacks.onStateChange?.("disconnected", msg);
      }

      if (!this.running) {
        return;
      }

      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30_000);
    }
  }

  private async readStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let eventName = "";
    let dataLines: string[] = [];

    try {
      while (this.running) {
        const { done, value } = await reader.read();
        if (done) {
          return;
        }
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
            // Keepalive comment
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
    } finally {
      reader.releaseLock();
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
