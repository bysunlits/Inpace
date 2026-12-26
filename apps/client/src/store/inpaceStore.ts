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
  CalendarSyncStatus,
  CreateChecklistItemRequest,
  CreateChecklistRequest,
  CreateGoalRequest,
  CreateNoteFolderRequest,
  CreateNoteRequest,
  CreateRepeatingRequest,
  CreateShortcutRequest,
  CreateTaskRequest,
  PatchSettingsRequest,
  ProjectedTimer,
  ResumeRequest,
  RolloverOutcome,
  SnapshotResponse,
  StarterTemplateResponse,
  StreamEvent,
  SwitchRequest,
  TaskMutationResponse,
  UpdateChecklistItemRequest,
  UpdateChecklistRequest,
  UpdateGoalRequest,
  UpdateNoteFolderRequest,
  UpdateNoteRequest,
  UpdateRepeatingRequest,
  UpdateShortcutRequest,
  UpdateTaskRequest,
} from "../types/inpace";

export type StoreConnectionStatus = "idle" | "connecting" | "online" | "offline" | "unauthorized";

export interface InpaceStoreState {
  status: StoreConnectionStatus;
  streamState: StreamConnectionState;
  autoReconnecting: boolean;
  snapshot: SnapshotResponse | null;
  calendarStatus: CalendarSyncStatus | null;
  clockOffsetMs: number;
  lastError: string | null;
  lastConflictMessage: string | null;
}

export type StoreListener = (state: InpaceStoreState) => void;

/**
 * Authoritative thin-client state store.
 * - Server is the single source of truth; writes immediately fail when offline.
 * - Subscribes to `/v1/stream` SSE and refreshes snapshot whenever `state_version` advances.
 * - Automatically reconnects with exponential backoff after initial failures, network drops, or Android Doze.
 * - Compensates device clock skew so timer display renders locally without 1Hz HTTP polling.
 * - Syncs Android Tauri countdown/break notifications and Screen WakeLock when active interval changes.
 */
export class InpaceStore {
  readonly api: InpaceApiClient;
  private readonly notifications: NotificationBridge;
  private readonly fetchImpl?: typeof fetch;
  private readonly heartbeatTimeoutMs?: number;
  private readonly initialReconnectMs: number;
  private stream: InpaceEventStream | null = null;
  private listeners = new Set<StoreListener>();
  private refreshInFlight: Promise<SnapshotResponse> | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  private wantConnected = false;
  private wasDisconnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs: number;
  private lastSnapshotAtMs = 0;
  private lastResumeAtMs = 0;

  private state: InpaceStoreState = {
    status: "idle",
    streamState: "disconnected",
    autoReconnecting: false,
    snapshot: null,
    calendarStatus: null,
    clockOffsetMs: 0,
    lastError: null,
    lastConflictMessage: null,
  };

  constructor(
    api: InpaceApiClient,
    options: {
      notifications?: NotificationBridge;
      fetchImpl?: typeof fetch;
      heartbeatTimeoutMs?: number;
      initialReconnectMs?: number;
    } = {},
  ) {
    this.api = api;
    this.notifications = options.notifications ?? new NoopNotificationBridge();
    this.fetchImpl = options.fetchImpl;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs;
    this.initialReconnectMs = options.initialReconnectMs ?? 1500;
    this.reconnectDelayMs = this.initialReconnectMs;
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
    this.stopTransportOnly();
    this.wantConnected = true;
    this.wasDisconnected = false;
    this.reconnectDelayMs = this.initialReconnectMs;
    this.update({ status: "connecting", autoReconnecting: false, lastError: null });

    try {
      const snapshot = await this.refreshSnapshot();
      this.startStream(snapshot.state_version);
      void this.refreshCalendarStatus().catch(() => {});
      return snapshot;
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        this.wantConnected = false;
        this.clearReconnectTimer();
        this.update({ status: "unauthorized", autoReconnecting: false });
      } else if (this.wantConnected) {
        this.wasDisconnected = true;
        this.scheduleBackgroundReconnect();
      }
      throw err;
    }
  }

  disconnect(): void {
    this.wantConnected = false;
    this.wasDisconnected = false;
    this.stopTransportOnly();
    void this.releaseWakeLock();
    this.update({ status: "idle", streamState: "disconnected", autoReconnecting: false });
  }

  /**
   * Invoked on browser `online`, Android foreground `visibilitychange`, `focus`, `pageshow`,
   * or user-triggered manual reconnect. Cancels pending backoff timers and heals stale SSE sockets.
   */
  handleResume(force = false): void {
    if (!this.wantConnected || this.state.status === "unauthorized") {
      return;
    }
    const now = Date.now();
    if (!force && now - this.lastResumeAtMs < 1500) {
      return;
    }
    this.lastResumeAtMs = now;

    if (!this.stream) {
      this.clearReconnectTimer();
      this.reconnectDelayMs = this.initialReconnectMs;
      void this.attemptBackgroundConnect();
      return;
    }

    const needsReconnect =
      force ||
      this.state.status !== "online" ||
      this.state.streamState !== "connected" ||
      this.stream.isStale(25_000);

    if (needsReconnect) {
      this.wasDisconnected = true;
      this.update({ status: "connecting", autoReconnecting: true });
      this.stream.reconnectNow();
      void this.refreshSnapshot()
        .then(() => this.refreshCalendarStatus().catch(() => {}))
        .catch(() => {});
    } else if (now - this.lastSnapshotAtMs > 10_000) {
      void this.refreshSnapshot().catch(() => {});
    }
  }

  private stopTransportOnly(): void {
    this.clearReconnectTimer();
    if (this.stream) {
      const old = this.stream;
      this.stream = null;
      old.stop();
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startStream(sinceVersion: number): void {
    this.clearReconnectTimer();
    this.stream?.stop();
    const stream = new InpaceEventStream(
      {
        baseUrl: this.api.getBaseUrl(),
        token: this.api.getToken(),
        sinceVersion,
        fetchImpl: this.fetchImpl,
        heartbeatTimeoutMs: this.heartbeatTimeoutMs,
      },
      {
        onEvent: (ev) => this.handleStreamEvent(ev),
        onStateChange: (streamState, err) => this.handleStreamState(stream, streamState, err),
      },
    );
    this.stream = stream;
    stream.start();
  }

  private scheduleBackgroundReconnect(): void {
    if (!this.wantConnected || this.reconnectTimer !== null) {
      return;
    }
    this.update({ autoReconnecting: true });
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(Math.round(this.reconnectDelayMs * 1.8), 30_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptBackgroundConnect();
    }, delay);
  }

  private async attemptBackgroundConnect(): Promise<void> {
    if (!this.wantConnected || this.stream) {
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.update({ status: "offline", autoReconnecting: true });
      this.scheduleBackgroundReconnect();
      return;
    }
    this.update({ status: "connecting", autoReconnecting: true });
    try {
      const snapshot = await this.refreshSnapshot();
      if (!this.wantConnected) {
        return;
      }
      this.reconnectDelayMs = this.initialReconnectMs;
      this.wasDisconnected = false;
      this.startStream(snapshot.state_version);
      void this.refreshCalendarStatus().catch(() => {});
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        this.wantConnected = false;
        this.clearReconnectTimer();
        this.update({ status: "unauthorized", autoReconnecting: false });
      } else if (this.wantConnected) {
        this.scheduleBackgroundReconnect();
      }
    }
  }

  async refreshSnapshot(): Promise<SnapshotResponse> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }
    const promise = (async () => {
      try {
        const snapshot = await this.api.getSnapshot();
        const clockOffsetMs = computeClockOffsetMs(snapshot.server_now_ms);
        this.lastSnapshotAtMs = Date.now();
        this.stream?.updateLastVersion(snapshot.state_version);
        this.update({
          status: "online",
          autoReconnecting: false,
          snapshot,
          clockOffsetMs,
          lastError: null,
        });
        await this.notifications.syncActiveTimer(snapshot.active, clockOffsetMs, snapshot);
        void this.syncWakeLock(snapshot);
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

  async refreshCalendarStatus(): Promise<CalendarSyncStatus> {
    const calendarStatus = await this.api.getCalendarStatus();
    this.update({ calendarStatus });
    return calendarStatus;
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

  async updateIntervalNote(intervalId: string, note: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateIntervalNote(intervalId, note);
      return this.refreshSnapshot();
    });
  }

  async updateInterval(
    intervalId: string,
    req: { note?: string; time_ms?: number },
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateInterval(intervalId, req);
      return this.refreshSnapshot();
    });
  }

  // --- Goals ---

  async createGoal(req: CreateGoalRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createGoal(req);
      return this.refreshSnapshot();
    });
  }

  async updateGoal(goalId: string, req: UpdateGoalRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateGoal(goalId, req);
      return this.refreshSnapshot();
    });
  }

  async deleteGoal(goalId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteGoal(goalId);
      return this.refreshSnapshot();
    });
  }

  async overrideGoal(goalId: string, completed: boolean | null): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.overrideGoal(goalId, completed);
      return this.refreshSnapshot();
    });
  }

  async adjustGoalCounter(
    goalId: string,
    req: { delta?: number; value?: number },
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.adjustGoalCounter(goalId, req);
      return this.refreshSnapshot();
    });
  }

  async overrideSmallTasks(completed: boolean | null): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.overrideSmallTasks(completed);
      return this.refreshSnapshot();
    });
  }

  // --- Tasks ---

  async createTask(req: CreateTaskRequest): Promise<TaskMutationResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.createTask(req);
      await this.refreshSnapshot();
      return resp;
    });
  }

  async updateTask(taskId: string, req: UpdateTaskRequest): Promise<TaskMutationResponse> {
    return this.runWrite(async () => {
      const resp = await this.api.updateTask(taskId, req);
      await this.refreshSnapshot();
      return resp;
    });
  }

  async deleteTask(taskId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteTask(taskId);
      return this.refreshSnapshot();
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

  // --- Checklists ---

  async createChecklist(req: CreateChecklistRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createChecklist(req);
      return this.refreshSnapshot();
    });
  }

  async updateChecklist(
    checklistId: string,
    req: UpdateChecklistRequest,
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateChecklist(checklistId, req);
      return this.refreshSnapshot();
    });
  }

  async deleteChecklist(checklistId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteChecklist(checklistId);
      return this.refreshSnapshot();
    });
  }

  async createChecklistItem(
    checklistId: string,
    req: CreateChecklistItemRequest,
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createChecklistItem(checklistId, req);
      return this.refreshSnapshot();
    });
  }

  async updateChecklistItem(
    itemId: string,
    req: UpdateChecklistItemRequest,
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateChecklistItem(itemId, req);
      return this.refreshSnapshot();
    });
  }

  async deleteChecklistItem(itemId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteChecklistItem(itemId);
      return this.refreshSnapshot();
    });
  }

  async toggleChecklistItem(itemId: string, checked: boolean): Promise<SnapshotResponse> {
    return this.updateChecklistItem(itemId, { checked });
  }

  // --- Repeatings ---

  async createRepeating(req: CreateRepeatingRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createRepeating(req);
      return this.refreshSnapshot();
    });
  }

  async updateRepeating(
    repeatingId: string,
    req: UpdateRepeatingRequest,
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateRepeating(repeatingId, req);
      return this.refreshSnapshot();
    });
  }

  async deleteRepeating(repeatingId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteRepeating(repeatingId);
      return this.refreshSnapshot();
    });
  }

  // --- Shortcuts ---

  async createShortcut(req: CreateShortcutRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createShortcut(req);
      return this.refreshSnapshot();
    });
  }

  async updateShortcut(
    shortcutId: string,
    req: UpdateShortcutRequest,
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateShortcut(shortcutId, req);
      return this.refreshSnapshot();
    });
  }

  async deleteShortcut(shortcutId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteShortcut(shortcutId);
      return this.refreshSnapshot();
    });
  }

  // --- Notes & Folders ---

  async createNoteFolder(req: CreateNoteFolderRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createNoteFolder(req);
      return this.refreshSnapshot();
    });
  }

  async updateNoteFolder(
    folderId: string,
    req: UpdateNoteFolderRequest,
  ): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateNoteFolder(folderId, req);
      return this.refreshSnapshot();
    });
  }

  async deleteNoteFolder(folderId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteNoteFolder(folderId);
      return this.refreshSnapshot();
    });
  }

  async createNote(req: CreateNoteRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.createNote(req);
      return this.refreshSnapshot();
    });
  }

  async updateNote(noteId: string, req: UpdateNoteRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.updateNote(noteId, req);
      return this.refreshSnapshot();
    });
  }

  async deleteNote(noteId: string): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.deleteNote(noteId);
      return this.refreshSnapshot();
    });
  }

  // --- Settings, Calendar & Maintenance ---

  async patchSettings(req: PatchSettingsRequest): Promise<SnapshotResponse> {
    return this.runWrite(async () => {
      await this.api.patchSettings(req);
      return this.refreshSnapshot();
    });
  }

  async syncCalendarNow(): Promise<{ changed: boolean; status: CalendarSyncStatus }> {
    return this.runWrite(async () => {
      const res = await this.api.syncCalendarNow();
      this.update({ calendarStatus: res.status });
      await this.refreshSnapshot();
      return res;
    });
  }

  async triggerRollover(): Promise<RolloverOutcome> {
    return this.runWrite(async () => {
      const res = await this.api.triggerRollover();
      await this.refreshSnapshot();
      return res;
    });
  }

  async applyStarterTemplate(): Promise<StarterTemplateResponse> {
    return this.runWrite(async () => {
      const res = await this.api.applyStarterTemplate();
      await this.refreshSnapshot();
      return res;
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
      } else if (err instanceof OfflineError && this.wantConnected) {
        this.wasDisconnected = true;
        if (!this.stream) {
          this.scheduleBackgroundReconnect();
        } else if (this.state.streamState !== "connected" || this.stream.isStale(15_000)) {
          this.stream.reconnectNow();
        }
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
      const patched: SnapshotResponse = {
        ...current,
        state_version: ev.state_version,
        server_now_ms: ev.server_now_ms,
        active: ev.active,
      };
      this.update({ snapshot: patched, clockOffsetMs, status: "online", autoReconnecting: false });
      void this.notifications.syncActiveTimer(ev.active, clockOffsetMs, patched);
      void this.syncWakeLock(patched);
    }
    void this.refreshSnapshot().catch(() => {});
  }

  private handleStreamState(
    source: InpaceEventStream,
    streamState: StreamConnectionState,
    err?: string,
  ): void {
    // Ignore late callbacks from previously stopped SSE instances.
    if (this.stream !== source) {
      return;
    }
    if (streamState === "connected") {
      this.clearReconnectTimer();
      this.reconnectDelayMs = this.initialReconnectMs;
      const shouldResync =
        this.wasDisconnected ||
        !this.state.snapshot ||
        Date.now() - this.lastSnapshotAtMs > 5_000;
      this.wasDisconnected = false;
      this.update({ streamState, status: "online", autoReconnecting: false, lastError: null });
      if (shouldResync) {
        void this.refreshSnapshot().catch(() => {});
        void this.refreshCalendarStatus().catch(() => {});
      }
    } else if (streamState === "unauthorized") {
      this.wantConnected = false;
      this.clearReconnectTimer();
      this.update({
        streamState,
        status: "unauthorized",
        autoReconnecting: false,
        lastError: err ?? "鉴权失效",
      });
    } else if (streamState === "connecting") {
      this.update({
        streamState,
        status: this.state.snapshot ? (this.wasDisconnected ? "connecting" : this.state.status) : "connecting",
        autoReconnecting: this.wasDisconnected,
      });
    } else {
      this.wasDisconnected = true;
      this.update({
        streamState,
        status: this.wantConnected ? "offline" : "idle",
        autoReconnecting: this.wantConnected,
        lastError: err ?? "连接已断开",
      });
    }
  }

  private recordError(err: unknown): void {
    if (err instanceof UnauthorizedError) {
      this.wantConnected = false;
      this.clearReconnectTimer();
      this.update({ status: "unauthorized", autoReconnecting: false, lastError: err.message });
    } else if (err instanceof OfflineError) {
      this.update({
        status: "offline",
        autoReconnecting: this.wantConnected,
        lastError: err.message,
      });
    } else if (err instanceof ConflictError) {
      this.update({ lastConflictMessage: err.message, lastError: err.message });
    } else if (err instanceof Error) {
      this.update({ lastError: err.message });
    } else {
      this.update({ lastError: String(err) });
    }
  }

  private async syncWakeLock(snapshot: SnapshotResponse): Promise<void> {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) {
      return;
    }
    const target = snapshot.active.interval.target;
    const keepOn =
      target.kind === "goal" &&
      Boolean(snapshot.goals.find((g) => g.goal.id === target.goal_id)?.goal.keep_screen_on);

    if (keepOn && !this.wakeLock) {
      try {
        this.wakeLock = await navigator.wakeLock.request("screen");
        this.wakeLock.addEventListener("release", () => {
          this.wakeLock = null;
        });
      } catch {
        // Ignore WakeLock errors when tab is hidden or unsupported.
      }
    } else if (!keepOn && this.wakeLock) {
      await this.releaseWakeLock();
    }
  }

  private async releaseWakeLock(): Promise<void> {
    if (this.wakeLock) {
      try {
        await this.wakeLock.release();
      } catch {
        // Ignore release errors.
      }
      this.wakeLock = null;
    }
  }
}
