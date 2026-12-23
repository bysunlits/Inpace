import {
  ConflictError,
  InpaceApiClient,
  OfflineError,
  UnauthorizedError,
} from "../api/client";
import { InpaceEventStream, type StreamConnectionState } from "../api/sse";
import {
  NoopNotificationBridge,
  type NotificationBridge,
} from "../platform/notifications";
import {
  computeClockOffsetMs,
  estimateServerNowMs,
  projectTimer,
} from "../timer/clock";
import type {
  BreakRequest,
  CreateGoalRequest,
  CreateTaskRequest,
  PatchSettingsRequest,
  ProjectedTimer,
  ResumeRequest,
  SnapshotResponse,
  StreamEvent,
  SwitchRequest,
  TaskMutationResponse,
} from "../types/inpace";

export type StoreConnectionStatus = "idle" | "connecting" | "online" | "offline" | "unauthorized";

export interface InpaceStoreState {
  status: StoreConnectionStatus;
  streamState: StreamConnectionState;
  snapshot: SnapshotResponse | null;
  clockOffsetMs: number;
  lastError: string | null;
  lastConflictMessage: string | null;
}

export type StoreListener = (state: InpaceStoreState) => void;

/**
 * Headless thin-client state store.
 * - Server is the single source of truth; writes immediately fail when offline.
 * - Subscribes to `/v1/stream` SSE and refreshes snapshot whenever `state_version` advances.
 * - Compensates device clock skew so timer display renders locally without 1Hz HTTP polling.
 * - Syncs Android Tauri countdown/break notifications when active interval changes.
 */
export class InpaceStore {
  readonly api: InpaceApiClient;
  private readonly notifications: NotificationBridge;
  private readonly fetchImpl?: typeof fetch;
  private stream: InpaceEventStream | null = null;
  private listeners = new Set<StoreListener>();
  private refreshInFlight: Promise<SnapshotResponse> | null = null;

  private state: InpaceStoreState = {
    status: "idle",
    streamState: "disconnected",
    snapshot: null,
    clockOffsetMs: 0,
    lastError: null,
    lastConflictMessage: null,
  };

  constructor(
    api: InpaceApiClient,
    options: { notifications?: NotificationBridge; fetchImpl?: typeof fetch } = {},
  ) {
    this.api = api;
    this.notifications = options.notifications ?? new NoopNotificationBridge();
    this.fetchImpl = options.fetchImpl;
  }

  getState(): InpaceStoreState {
    return this.state;
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(patch: Partial<InpaceStoreState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  /**
   * Computes current live timer state locally from authoritative `(start_ms, server_now_ms, timer_state)`.
   */
  getProjectedActiveTimer(clientNowMs: number = Date.now()): ProjectedTimer | null {
    const active = this.state.snapshot?.active;
    if (!active) {
      return null;
    }
    const serverNow = estimateServerNowMs(this.state.clockOffsetMs, clientNowMs);
    return projectTimer(active.interval.time_ms, serverNow, active.interval.timer_state);
  }

  async connect(): Promise<SnapshotResponse> {
    this.disconnect();
    this.update({ status: "connecting", lastError: null });
    const snapshot = await this.refreshSnapshot();

    this.stream = new InpaceEventStream(
      {
        baseUrl: this.api.getBaseUrl(),
        token: this.api.getToken(),
        sinceVersion: snapshot.state_version,
        fetchImpl: this.fetchImpl,
      },
      {
        onEvent: (ev) => this.handleStreamEvent(ev),
        onStateChange: (streamState, err) => this.handleStreamState(streamState, err),
      },
    );
    this.stream.start();
    return snapshot;
  }

  disconnect(): void {
    this.stream?.stop();
    this.stream = null;
    this.update({ status: "idle", streamState: "disconnected" });
  }

  async refreshSnapshot(): Promise<SnapshotResponse> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }
    const promise = (async () => {
      try {
        const snapshot = await this.api.getSnapshot();
        const clockOffsetMs = computeClockOffsetMs(snapshot.server_now_ms);
        this.stream?.updateLastVersion(snapshot.state_version);
        this.update({
          status: "online",
          snapshot,
          clockOffsetMs,
          lastError: null,
        });
        await this.notifications.syncActiveTimer(snapshot.active, clockOffsetMs, snapshot);
        return snapshot;
      } catch (err) {
        this.recordError(err);
        throw err;
      } finally {
        this.refreshInFlight = null;
      }
    })();
    this.refreshInFlight = promise;
    return promise;
  }

  // --- Authoritative Write Actions (Online-only, never queued offline) ---

  async switchInterval(req: SwitchRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.switchInterval(req);
      this.stream?.updateLastVersion(resp.state_version);
      return this.refreshSnapshot();
    });
  }

  switchToGoal(goalId: string, opts: Omit<SwitchRequest, "target"> = {}): Promise<SnapshotResponse> {
    return this.switchInterval({ ...opts, target: { kind: "goal", goal_id: goalId } });
  }

  switchToTask(taskId: string, opts: Omit<SwitchRequest, "target"> = {}): Promise<SnapshotResponse> {
    return this.switchInterval({ ...opts, target: { kind: "task", task_id: taskId } });
  }

  switchToSmallTasks(opts: Omit<SwitchRequest, "target"> = {}): Promise<SnapshotResponse> {
    return this.switchInterval({ ...opts, target: { kind: "small_tasks" } });
  }

  switchToFreeTime(opts: Omit<SwitchRequest, "target"> = {}): Promise<SnapshotResponse> {
    return this.switchInterval({ ...opts, target: { kind: "free_time" } });
  }

  async startBreak(req: BreakRequest = {}): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.startBreak(req);
      this.stream?.updateLastVersion(resp.state_version);
      return this.refreshSnapshot();
    });
  }

  async resumeBreak(req: ResumeRequest = {}): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.resumeBreak(req);
      this.stream?.updateLastVersion(resp.state_version);
      return this.refreshSnapshot();
    });
  }

  async createGoal(req: CreateGoalRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createGoal(req);
      return this.refreshSnapshot();
    });
  }

  async overrideGoal(goalId: string, completed: boolean | null): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.overrideGoal(goalId, completed);
      return this.refreshSnapshot();
    });
  }

  async createTask(req: CreateTaskRequest): Promise<TaskMutationResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.createTask(req);
      await this.refreshSnapshot();
      return resp;
    });
  }

  async completeTask(
    taskId: string,
    switchToFreeTimeIfActive = false,
  ): Promise<TaskMutationResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.completeTask(taskId, switchToFreeTimeIfActive);
      await this.refreshSnapshot();
      return resp;
    });
  }

  async reopenTask(taskId: string): Promise<TaskMutationResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.reopenTask(taskId);
      await this.refreshSnapshot();
      return resp;
    });
  }

  async dismissTask(
    taskId: string,
    switchToFreeTimeIfActive = false,
  ): Promise<TaskMutationResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.dismissTask(taskId, switchToFreeTimeIfActive);
      await this.refreshSnapshot();
      return resp;
    });
  }

  async toggleChecklistItem(itemId: string, checked: boolean): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateChecklistItem(itemId, { checked });
      return this.refreshSnapshot();
    });
  }

  async patchSettings(req: PatchSettingsRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.patchSettings(req);
      return this.refreshSnapshot();
    });
  }

  private async runWrite<T>(fn: () => Promise<T>): Promise<T> {
    this.update({ lastError: null, lastConflictMessage: null });
    try {
      return await fn();
    } catch (err) {
      this.recordError(err);
      if (err instanceof ConflictError) {
        // Server refreshed latest remote state on 409 Conflict; re-pull snapshot immediately.
        void this.refreshSnapshot().catch(() => {});
      }
      throw err;
    }
  }

  private handleStreamEvent(ev: StreamEvent): void {
    const clockOffsetMs = computeClockOffsetMs(ev.server_now_ms);
    const current = this.state.snapshot;
    if (current && ev.state_version <= current.state_version) {
      this.update({ clockOffsetMs });
      return;
    }
    if (current) {
      // Optimistically reflect active interval immediately while fetching full snapshot.
      const patched: SnapshotResponse = {
        ...current,
        state_version: ev.state_version,
        server_now_ms: ev.server_now_ms,
        active: ev.active,
      };
      this.update({ snapshot: patched, clockOffsetMs, status: "online" });
      void this.notifications.syncActiveTimer(ev.active, clockOffsetMs, patched);
    }
    void this.refreshSnapshot().catch(() => {});
  }

  private handleStreamState(streamState: StreamConnectionState, err?: string): void {
    if (streamState === "connected") {
      this.update({ streamState, status: "online", lastError: null });
    } else if (streamState === "unauthorized") {
      this.update({ streamState, status: "unauthorized", lastError: err ?? "Unauthorized" });
    } else if (streamState === "connecting") {
      this.update({
        streamState,
        status: this.state.snapshot ? this.state.status : "connecting",
      });
    } else {
      this.update({
        streamState,
        status: "offline",
        lastError: err ?? "Disconnected from server",
      });
    }
  }

  private recordError(err: unknown): void {
    if (err instanceof UnauthorizedError) {
      this.update({ status: "unauthorized", lastError: err.message });
    } else if (err instanceof OfflineError) {
      this.update({ status: "offline", lastError: err.message });
    } else if (err instanceof ConflictError) {
      this.update({ lastConflictMessage: err.message, lastError: err.message });
    } else if (err instanceof Error) {
      this.update({ lastError: err.message });
    } else {
      this.update({ lastError: String(err) });
    }
  }
}
