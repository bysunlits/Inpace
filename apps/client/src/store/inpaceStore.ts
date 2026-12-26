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
import {
  loadCachedSnapshot,
  optimisticAdjustGoalCounter,
  optimisticCompleteTask,
  optimisticCreateTask,
  optimisticDeleteTask,
  optimisticDismissTask,
  optimisticOverrideGoal,
  optimisticOverrideSmallTasks,
  optimisticPatchSettings,
  optimisticReopenTask,
  optimisticResumeBreak,
  optimisticStartBreak,
  optimisticSwitchInterval,
  optimisticToggleChecklistItem,
  optimisticUpdateInterval,
  optimisticUpdateTask,
  saveCachedSnapshot,
} from "./optimistic";

export type StoreConnectionStatus = "idle" | "connecting" | "online" | "offline" | "unauthorized";
export type ConnectionBannerMode = "hidden" | "offline" | "unauthorized";

export interface InpaceStoreState {
  status: StoreConnectionStatus;
  /** Quiet UI banner state: hidden during normal resume & brief SSE reconnects (< offlineGraceMs). */
  bannerMode: ConnectionBannerMode;
  streamState: StreamConnectionState;
  autoReconnecting: boolean;
  snapshot: SnapshotResponse | null;
  calendarStatus: CalendarSyncStatus | null;
  clockOffsetMs: number;
  pendingWrites: number;
  lastError: string | null;
  lastConflictMessage: string | null;
}

export type StoreListener = (state: InpaceStoreState) => void;

/**
 * Authoritative thin-client state store with zero-latency optimistic UI and silent background sync:
 * - Server remains the single source of truth; writes never queue offline and roll back on failure.
 * - High-frequency taps update the UI in 0ms optimistically, deduplicate accidental double-taps,
 *   and coalesce background snapshot reconciliation once writes settle.
 * - Displays read-only cached snapshot immediately on launch (stale-while-revalidate).
 * - Silently heals SSE/network transitions with an offline grace period so foreground resume
 *   never flashes distracting "reconnecting" banners.
 */
export class InpaceStore {
  readonly api: InpaceApiClient;
  private readonly notifications: NotificationBridge;
  private readonly fetchImpl?: typeof fetch;
  private readonly heartbeatTimeoutMs?: number;
  private readonly initialReconnectMs: number;
  private readonly offlineGraceMs: number;
  private readonly useDisplayCache: boolean;

  private stream: InpaceEventStream | null = null;
  private listeners = new Set<StoreListener>();
  private refreshInFlight: Promise<SnapshotResponse> | null = null;
  private wakeLock: WakeLockSentinel | null = null;

  private serverSnapshot: SnapshotResponse | null = null;
  private pendingWrites = 0;
  private inflightActions = new Map<string, Promise<unknown>>();
  private serialQueues = new Map<string, Promise<unknown>>();
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private offlineGraceTimer: ReturnType<typeof setTimeout> | null = null;

  private wantConnected = false;
  private wasDisconnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs: number;
  private lastSnapshotAtMs = 0;
  private lastResumeAtMs = 0;

  private state: InpaceStoreState = {
    status: "idle",
    bannerMode: "hidden",
    streamState: "disconnected",
    autoReconnecting: false,
    snapshot: null,
    calendarStatus: null,
    clockOffsetMs: 0,
    pendingWrites: 0,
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
      offlineGraceMs?: number;
      useDisplayCache?: boolean;
    } = {},
  ) {
    this.api = api;
    this.notifications = options.notifications ?? new NoopNotificationBridge();
    this.fetchImpl = options.fetchImpl;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs;
    this.initialReconnectMs = options.initialReconnectMs ?? 1500;
    this.offlineGraceMs = options.offlineGraceMs ?? 4500;
    this.useDisplayCache = options.useDisplayCache ?? typeof window !== "undefined";
    this.reconnectDelayMs = this.initialReconnectMs;

    if (this.useDisplayCache) {
      const cached = loadCachedSnapshot(this.api.getBaseUrl());
      if (cached) {
        this.serverSnapshot = cached;
        this.state = { ...this.state, snapshot: cached };
      }
    }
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

  private clearOfflineGraceTimer(): void {
    if (this.offlineGraceTimer !== null) {
      clearTimeout(this.offlineGraceTimer);
      this.offlineGraceTimer = null;
    }
  }

  private armOfflineGraceTimer(): void {
    if (this.state.bannerMode === "offline" || this.state.bannerMode === "unauthorized") {
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.clearOfflineGraceTimer();
      this.update({ bannerMode: "offline" });
      return;
    }
    if (this.offlineGraceTimer !== null) {
      return;
    }
    this.offlineGraceTimer = setTimeout(() => {
      this.offlineGraceTimer = null;
      if (this.wantConnected && this.state.status === "offline") {
        this.update({ bannerMode: "offline" });
      }
    }, this.offlineGraceMs);
  }

  private markHealthyOnline(): void {
    this.clearOfflineGraceTimer();
    this.wasDisconnected = false;
    if (
      this.state.status !== "online" ||
      this.state.bannerMode !== "hidden" ||
      this.state.autoReconnecting
    ) {
      this.update({
        status: "online",
        bannerMode: "hidden",
        autoReconnecting: false,
        lastError: null,
      });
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
    this.clearOfflineGraceTimer();
    this.wantConnected = true;
    this.wasDisconnected = false;
    this.reconnectDelayMs = this.initialReconnectMs;

    // Hydrate cached snapshot immediately for the configured server so UI opens in 0ms.
    let cached = this.state.snapshot;
    if (this.useDisplayCache) {
      const fromCache = loadCachedSnapshot(this.api.getBaseUrl());
      if (fromCache) {
        this.serverSnapshot = fromCache;
        cached = fromCache;
      } else if (cached && this.serverSnapshot === null) {
        cached = null;
      }
    }

    // Keep banner completely silent during initial handshake.
    this.update({
      status: cached ? "online" : "connecting",
      bannerMode: "hidden",
      autoReconnecting: false,
      snapshot: cached,
      lastError: null,
    });

    try {
      const snapshot = await this.refreshSnapshot();
      this.startStream(snapshot.state_version);
      void this.refreshCalendarStatus().catch(() => {});
      return snapshot;
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        this.wantConnected = false;
        this.clearReconnectTimer();
        this.clearOfflineGraceTimer();
        this.update({
          status: "unauthorized",
          bannerMode: "unauthorized",
          autoReconnecting: false,
        });
      } else if (this.wantConnected) {
        this.wasDisconnected = true;
        this.update({ status: "offline", autoReconnecting: true });
        this.armOfflineGraceTimer();
        this.scheduleBackgroundReconnect();
      }
      throw err;
    }
  }

  disconnect(): void {
    this.wantConnected = false;
    this.wasDisconnected = false;
    this.stopTransportOnly();
    this.clearOfflineGraceTimer();
    this.clearReconcileTimer();
    void this.releaseWakeLock();
    this.update({
      status: "idle",
      bannerMode: "hidden",
      streamState: "disconnected",
      autoReconnecting: false,
    });
  }

  /**
   * Silently reconciles connection & snapshot when returning to foreground or regaining network.
   * Never flashes a "reconnecting" banner during normal foreground resume.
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
      // Silently reconnect in background without flashing a warning banner.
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

  private clearReconcileTimer(): void {
    if (this.reconcileTimer !== null) {
      clearTimeout(this.reconcileTimer);
      this.reconcileTimer = null;
    }
  }

  private scheduleReconcile(delayMs = 120): void {
    if (this.reconcileTimer !== null) {
      clearTimeout(this.reconcileTimer);
    }
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null;
      if (this.pendingWrites === 0) {
        void this.refreshSnapshot().catch(() => {});
      }
    }, delayMs);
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
      this.update({ status: "offline", bannerMode: "offline", autoReconnecting: true });
      this.scheduleBackgroundReconnect();
      return;
    }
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
        this.clearOfflineGraceTimer();
        this.update({
          status: "unauthorized",
          bannerMode: "unauthorized",
          autoReconnecting: false,
        });
      } else if (this.wantConnected) {
        this.armOfflineGraceTimer();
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
        this.serverSnapshot = snapshot;
        this.lastConfirmedIntervalId = snapshot.active.interval.id;
        if (this.useDisplayCache) {
          saveCachedSnapshot(this.api.getBaseUrl(), snapshot);
        }
        this.stream?.updateLastVersion(snapshot.state_version);
        this.clearOfflineGraceTimer();
        this.wasDisconnected = false;

        // While optimistic writes are still in flight, keep the user's optimistic UI intact;
        // once they finish, our coalesced reconcile will converge cleanly to serverSnapshot.
        const nextDisplay = this.pendingWrites > 0 && this.state.snapshot ? this.state.snapshot : snapshot;
        this.update({
          status: "online",
          bannerMode: "hidden",
          autoReconnecting: false,
          snapshot: nextDisplay,
          clockOffsetMs,
          lastError: null,
        });
        if (this.pendingWrites === 0) {
          await this.notifications.syncActiveTimer(snapshot.active, clockOffsetMs, snapshot);
          void this.syncWakeLock(snapshot);
        }
        return snapshot;
      } catch (err) {
        this.recordError(err, false);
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

  // --- Authoritative Write Actions with 0ms Optimistic UI & Silent Reconcile ---

  private lastConfirmedIntervalId: string | null = null;

  private runOptimisticWrite<T>(opts: {
    dedupeKey?: string;
    serialKey?: string;
    optimistic?: (snap: SnapshotResponse, serverNowMs: number) => SnapshotResponse;
    run: () => Promise<T>;
    onSuccess?: (result: T) => void;
    reconcileImmediately?: boolean;
  }): Promise<T> {
    if (opts.dedupeKey) {
      const existing = this.inflightActions.get(opts.dedupeKey);
      if (existing) {
        return existing as Promise<T>;
      }
    }

    const prevSerial = opts.serialKey ? this.serialQueues.get(opts.serialKey) : undefined;

    // Apply optimistic state synchronously (0ms) so UI responds instantly before network I/O.
    this.pendingWrites += 1;
    const nowMs = estimateServerNowMs(this.state.clockOffsetMs);
    if (opts.optimistic && this.state.snapshot) {
      const nextSnap = opts.optimistic(this.state.snapshot, nowMs);
      this.update({
        snapshot: nextSnap,
        pendingWrites: this.pendingWrites,
        lastError: null,
        lastConflictMessage: null,
      });
      if (this.useDisplayCache) {
        saveCachedSnapshot(this.api.getBaseUrl(), nextSnap);
      }
    } else {
      this.update({
        pendingWrites: this.pendingWrites,
        lastError: null,
        lastConflictMessage: null,
      });
    }

    let work!: Promise<T>;
    work = (async () => {
      if (prevSerial) {
        await prevSerial.catch(() => {});
      }
      try {
        const result = await opts.run();
        this.markHealthyOnline();
        opts.onSuccess?.(result);
        this.pendingWrites = Math.max(0, this.pendingWrites - 1);
        this.update({ pendingWrites: this.pendingWrites });

        if (this.pendingWrites === 0) {
          if (opts.reconcileImmediately) {
            await this.refreshSnapshot();
          } else {
            this.scheduleReconcile(120);
          }
        }
        return result;
      } catch (err) {
        this.pendingWrites = Math.max(0, this.pendingWrites - 1);
        this.recordError(err, true);
        // Roll back optimistic overlay immediately to last authoritative server snapshot.
        if (this.pendingWrites === 0 && this.serverSnapshot) {
          this.update({
            snapshot: this.serverSnapshot,
            pendingWrites: 0,
          });
          if (this.useDisplayCache) {
            saveCachedSnapshot(this.api.getBaseUrl(), this.serverSnapshot);
          }
        } else {
          this.update({ pendingWrites: this.pendingWrites });
        }

        if (err instanceof ConflictError) {
          void this.refreshSnapshot().catch(() => {});
        } else if (err instanceof OfflineError && this.wantConnected) {
          this.wasDisconnected = true;
          if (!this.stream) {
            this.scheduleBackgroundReconnect();
          } else if (this.state.streamState !== "connected" || this.stream.isStale(15_000)) {
            this.stream.reconnectNow();
          }
        } else if (!(err instanceof OfflineError) && !(err instanceof UnauthorizedError)) {
          this.scheduleReconcile(0);
        }
        throw err;
      } finally {
        if (opts.dedupeKey && this.inflightActions.get(opts.dedupeKey) === work) {
          this.inflightActions.delete(opts.dedupeKey);
        }
        if (opts.serialKey && this.serialQueues.get(opts.serialKey) === work) {
          this.serialQueues.delete(opts.serialKey);
        }
      }
    })();

    if (opts.dedupeKey) {
      this.inflightActions.set(opts.dedupeKey, work);
    }
    if (opts.serialKey) {
      this.serialQueues.set(opts.serialKey, work);
    }
    return work;
  }

  private applyConfirmedActive(resp: {
    state_version: number;
    server_now_ms: number;
    active: SnapshotResponse["active"];
  }): void {
    this.lastConfirmedIntervalId = resp.active.interval.id;
    this.stream?.updateLastVersion(resp.state_version);
    const clockOffsetMs = computeClockOffsetMs(resp.server_now_ms);
    // Avoid flickering back to an older active interval if another optimistic write is already queued.
    if (this.pendingWrites <= 1 && this.state.snapshot) {
      const merged: SnapshotResponse = {
        ...this.state.snapshot,
        state_version: resp.state_version,
        server_now_ms: resp.server_now_ms,
        active: resp.active,
      };
      this.update({ snapshot: merged, clockOffsetMs });
      void this.notifications.syncActiveTimer(resp.active, clockOffsetMs, merged);
      void this.syncWakeLock(merged);
    } else {
      this.update({ clockOffsetMs });
    }
  }

  async switchInterval(req: SwitchRequest): Promise<SnapshotResponse> {
    const dedupeKey =
      req.target.kind === "goal"
        ? `switch:goal:${req.target.goal_id}`
        : req.target.kind === "task"
          ? `switch:task:${req.target.task_id}`
          : `switch:${req.target.kind}`;
    await this.runOptimisticWrite({
      dedupeKey,
      serialKey: "interval",
      optimistic: (snap, nowMs) => optimisticSwitchInterval(snap, req, nowMs),
      run: () => this.api.switchInterval(req),
      onSuccess: (resp) => this.applyConfirmedActive(resp),
    });
    return this.state.snapshot!;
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
    await this.runOptimisticWrite({
      dedupeKey: "interval:break",
      serialKey: "interval",
      optimistic: (snap, nowMs) => optimisticStartBreak(snap, req, nowMs),
      run: () => this.api.startBreak(req),
      onSuccess: (resp) => this.applyConfirmedActive(resp),
    });
    return this.state.snapshot!;
  }

  async resumeBreak(req: ResumeRequest = {}): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: "interval:resume",
      serialKey: "interval",
      optimistic: (snap, nowMs) => optimisticResumeBreak(snap, nowMs),
      run: () => this.api.resumeBreak(req),
      onSuccess: (resp) => this.applyConfirmedActive(resp),
    });
    return this.state.snapshot!;
  }

  async updateIntervalNote(intervalId: string, note: string): Promise<SnapshotResponse> {
    return this.updateInterval(intervalId, { note });
  }

  async updateInterval(
    intervalId: string,
    req: { note?: string; time_ms?: number },
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      serialKey: "interval",
      optimistic: (snap, nowMs) => optimisticUpdateInterval(snap, intervalId, req, nowMs),
      run: async () => {
        let resolvedId = intervalId;
        if (resolvedId.startsWith("opt-")) {
          resolvedId =
            this.lastConfirmedIntervalId ??
            this.state.snapshot?.active.interval.id ??
            (await this.api.getSnapshot()).active.interval.id;
        }
        return this.api.updateInterval(resolvedId, req);
      },
    });
    return this.state.snapshot!;
  }

  // --- Goals ---

  async createGoal(req: CreateGoalRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.createGoal(req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async updateGoal(goalId: string, req: UpdateGoalRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.updateGoal(goalId, req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async deleteGoal(goalId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `goal:delete:${goalId}`,
      optimistic: (snap) => ({
        ...snap,
        goals: snap.goals.filter((g) => g.goal.id !== goalId),
      }),
      run: () => this.api.deleteGoal(goalId),
    });
    return this.state.snapshot!;
  }

  async overrideGoal(goalId: string, completed: boolean | null): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `goal:override:${goalId}:${String(completed)}`,
      serialKey: `goal:${goalId}`,
      optimistic: (snap) => optimisticOverrideGoal(snap, goalId, completed),
      run: () => this.api.overrideGoal(goalId, completed),
    });
    return this.state.snapshot!;
  }

  async adjustGoalCounter(
    goalId: string,
    req: { delta?: number; value?: number },
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      serialKey: `goal:${goalId}`,
      optimistic: (snap) => optimisticAdjustGoalCounter(snap, goalId, req),
      run: () => this.api.adjustGoalCounter(goalId, req),
    });
    return this.state.snapshot!;
  }

  async overrideSmallTasks(completed: boolean | null): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `small_tasks:override:${String(completed)}`,
      serialKey: "small_tasks",
      optimistic: (snap) => optimisticOverrideSmallTasks(snap, completed),
      run: () => this.api.overrideSmallTasks(completed),
    });
    return this.state.snapshot!;
  }

  // --- Tasks ---

  async createTask(req: CreateTaskRequest): Promise<TaskMutationResponse> {
    return this.runOptimisticWrite({
      optimistic: (snap, nowMs) => optimisticCreateTask(snap, req, nowMs),
      run: () => this.api.createTask(req),
    });
  }

  async updateTask(taskId: string, req: UpdateTaskRequest): Promise<TaskMutationResponse> {
    return this.runOptimisticWrite({
      serialKey: `task:${taskId}`,
      optimistic: (snap, nowMs) => optimisticUpdateTask(snap, taskId, req, nowMs),
      run: () => this.api.updateTask(taskId, req),
    });
  }

  async deleteTask(taskId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `task:delete:${taskId}`,
      serialKey: `task:${taskId}`,
      optimistic: (snap) => optimisticDeleteTask(snap, taskId),
      run: () => this.api.deleteTask(taskId),
    });
    return this.state.snapshot!;
  }

  async completeTask(
    taskId: string,
    switchToFreeTimeIfActive = false,
  ): Promise<TaskMutationResponse> {
    return this.runOptimisticWrite({
      dedupeKey: `task:complete:${taskId}`,
      serialKey: `task:${taskId}`,
      optimistic: (snap, nowMs) =>
        optimisticCompleteTask(snap, taskId, switchToFreeTimeIfActive, nowMs),
      run: () => this.api.completeTask(taskId, switchToFreeTimeIfActive),
    });
  }

  async reopenTask(taskId: string): Promise<TaskMutationResponse> {
    return this.runOptimisticWrite({
      dedupeKey: `task:reopen:${taskId}`,
      serialKey: `task:${taskId}`,
      optimistic: (snap, nowMs) => optimisticReopenTask(snap, taskId, nowMs),
      run: () => this.api.reopenTask(taskId),
    });
  }

  async dismissTask(
    taskId: string,
    switchToFreeTimeIfActive = false,
  ): Promise<TaskMutationResponse> {
    return this.runOptimisticWrite({
      dedupeKey: `task:dismiss:${taskId}`,
      serialKey: `task:${taskId}`,
      optimistic: (snap, nowMs) =>
        optimisticDismissTask(snap, taskId, switchToFreeTimeIfActive, nowMs),
      run: () => this.api.dismissTask(taskId, switchToFreeTimeIfActive),
    });
  }

  // --- Checklists ---

  async createChecklist(req: CreateChecklistRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.createChecklist(req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async updateChecklist(
    checklistId: string,
    req: UpdateChecklistRequest,
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.updateChecklist(checklistId, req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async deleteChecklist(checklistId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `checklist:delete:${checklistId}`,
      optimistic: (snap) => ({
        ...snap,
        checklists: snap.checklists.filter((c) => c.checklist.id !== checklistId),
      }),
      run: () => this.api.deleteChecklist(checklistId),
    });
    return this.state.snapshot!;
  }

  async createChecklistItem(
    checklistId: string,
    req: CreateChecklistItemRequest,
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.createChecklistItem(checklistId, req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async updateChecklistItem(
    itemId: string,
    req: UpdateChecklistItemRequest,
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey:
        req.checked !== undefined ? `clitem:check:${itemId}:${req.checked ? "1" : "0"}` : undefined,
      serialKey: `clitem:${itemId}`,
      optimistic:
        req.checked !== undefined
          ? (snap) => optimisticToggleChecklistItem(snap, itemId, req.checked!)
          : undefined,
      run: () => this.api.updateChecklistItem(itemId, req),
      reconcileImmediately: req.checked === undefined,
    });
    return this.state.snapshot!;
  }

  async deleteChecklistItem(itemId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `clitem:delete:${itemId}`,
      optimistic: (snap) => ({
        ...snap,
        checklists: snap.checklists.map((cv) => ({
          ...cv,
          items: cv.items.filter((i) => i.id !== itemId),
        })),
      }),
      run: () => this.api.deleteChecklistItem(itemId),
    });
    return this.state.snapshot!;
  }

  async toggleChecklistItem(itemId: string, checked: boolean): Promise<SnapshotResponse> {
    return this.updateChecklistItem(itemId, { checked });
  }

  // --- Repeatings ---

  async createRepeating(req: CreateRepeatingRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.createRepeating(req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async updateRepeating(
    repeatingId: string,
    req: UpdateRepeatingRequest,
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.updateRepeating(repeatingId, req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async deleteRepeating(repeatingId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `rep:delete:${repeatingId}`,
      optimistic: (snap) => ({
        ...snap,
        repeatings: snap.repeatings.filter((r) => r.id !== repeatingId),
      }),
      run: () => this.api.deleteRepeating(repeatingId),
    });
    return this.state.snapshot!;
  }

  // --- Shortcuts ---

  async createShortcut(req: CreateShortcutRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.createShortcut(req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async updateShortcut(
    shortcutId: string,
    req: UpdateShortcutRequest,
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.updateShortcut(shortcutId, req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async deleteShortcut(shortcutId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `sc:delete:${shortcutId}`,
      optimistic: (snap) => ({
        ...snap,
        shortcuts: snap.shortcuts.filter((s) => s.id !== shortcutId),
      }),
      run: () => this.api.deleteShortcut(shortcutId),
    });
    return this.state.snapshot!;
  }

  // --- Notes & Folders ---

  async createNoteFolder(req: CreateNoteFolderRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.createNoteFolder(req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async updateNoteFolder(
    folderId: string,
    req: UpdateNoteFolderRequest,
  ): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.updateNoteFolder(folderId, req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async deleteNoteFolder(folderId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `nf:delete:${folderId}`,
      optimistic: (snap) => ({
        ...snap,
        note_folders: snap.note_folders.filter((f) => f.id !== folderId),
      }),
      run: () => this.api.deleteNoteFolder(folderId),
    });
    return this.state.snapshot!;
  }

  async createNote(req: CreateNoteRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.createNote(req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async updateNote(noteId: string, req: UpdateNoteRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      run: () => this.api.updateNote(noteId, req),
      reconcileImmediately: true,
    });
    return this.state.snapshot!;
  }

  async deleteNote(noteId: string): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      dedupeKey: `note:delete:${noteId}`,
      optimistic: (snap) => ({
        ...snap,
        notes: snap.notes.filter((n) => n.id !== noteId),
      }),
      run: () => this.api.deleteNote(noteId),
    });
    return this.state.snapshot!;
  }

  // --- Settings, Calendar & Maintenance ---

  async patchSettings(req: PatchSettingsRequest): Promise<SnapshotResponse> {
    await this.runOptimisticWrite({
      optimistic: (snap) => optimisticPatchSettings(snap, req),
      run: () => this.api.patchSettings(req),
    });
    return this.state.snapshot!;
  }

  async syncCalendarNow(): Promise<{ changed: boolean; status: CalendarSyncStatus }> {
    return this.runOptimisticWrite({
      dedupeKey: "calendar:sync",
      run: async () => {
        const res = await this.api.syncCalendarNow();
        this.update({ calendarStatus: res.status });
        return res;
      },
      reconcileImmediately: true,
    });
  }

  async triggerRollover(): Promise<RolloverOutcome> {
    return this.runOptimisticWrite({
      dedupeKey: "admin:rollover",
      run: () => this.api.triggerRollover(),
      reconcileImmediately: true,
    });
  }

  async applyStarterTemplate(): Promise<StarterTemplateResponse> {
    return this.runOptimisticWrite({
      dedupeKey: "admin:starter-template",
      run: () => this.api.applyStarterTemplate(),
      reconcileImmediately: true,
    });
  }

  private handleStreamEvent(ev: StreamEvent): void {
    const clockOffsetMs = computeClockOffsetMs(ev.server_now_ms);
    const current = this.serverSnapshot ?? this.state.snapshot;
    if (current && ev.state_version <= current.state_version) {
      this.update({ clockOffsetMs });
      return;
    }
    // If local optimistic writes are currently in flight, let the write completion trigger one clean reconcile.
    if (this.pendingWrites > 0) {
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
      this.serverSnapshot = patched;
      this.clearOfflineGraceTimer();
      this.update({
        snapshot: patched,
        clockOffsetMs,
        status: "online",
        bannerMode: "hidden",
        autoReconnecting: false,
      });
      void this.notifications.syncActiveTimer(ev.active, clockOffsetMs, patched);
      void this.syncWakeLock(patched);
    }
    this.scheduleReconcile(80);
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
      this.clearOfflineGraceTimer();
      this.reconnectDelayMs = this.initialReconnectMs;
      const shouldResync =
        this.wasDisconnected ||
        !this.serverSnapshot ||
        Date.now() - this.lastSnapshotAtMs > 5_000;
      this.wasDisconnected = false;
      this.update({
        streamState,
        status: "online",
        bannerMode: "hidden",
        autoReconnecting: false,
        lastError: null,
      });
      if (shouldResync && this.pendingWrites === 0) {
        void this.refreshSnapshot().catch(() => {});
        void this.refreshCalendarStatus().catch(() => {});
      }
    } else if (streamState === "unauthorized") {
      this.wantConnected = false;
      this.clearReconnectTimer();
      this.clearOfflineGraceTimer();
      this.update({
        streamState,
        status: "unauthorized",
        bannerMode: "unauthorized",
        autoReconnecting: false,
        lastError: err ?? "鉴权失效",
      });
    } else if (streamState === "connecting") {
      // Stay completely silent during brief SSE reconnect attempts.
      this.update({
        streamState,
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
      if (this.wantConnected) {
        this.armOfflineGraceTimer();
      }
    }
  }

  private recordError(err: unknown, isUserWrite: boolean): void {
    if (err instanceof UnauthorizedError) {
      this.wantConnected = false;
      this.clearReconnectTimer();
      this.clearOfflineGraceTimer();
      this.update({
        status: "unauthorized",
        bannerMode: "unauthorized",
        autoReconnecting: false,
        lastError: err.message,
      });
    } else if (err instanceof OfflineError) {
      this.update({
        status: "offline",
        bannerMode: isUserWrite ? "offline" : this.state.bannerMode,
        autoReconnecting: this.wantConnected,
        lastError: err.message,
      });
      if (!isUserWrite && this.wantConnected) {
        this.armOfflineGraceTimer();
      }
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
    const activeTarget = snapshot.active.interval.target;
    const shouldKeepAwake =
      activeTarget.kind === "goal" &&
      Boolean(snapshot.goals.find((g) => g.goal.id === activeTarget.goal_id)?.goal.keep_screen_on);

    if (shouldKeepAwake) {
      if (!this.wakeLock) {
        try {
          this.wakeLock = await navigator.wakeLock.request("screen");
          this.wakeLock.addEventListener("release", () => {
            this.wakeLock = null;
          });
        } catch {
          // WakeLock may fail when tab is hidden or unsupported in WebView.
        }
      }
    } else {
      await this.releaseWakeLock();
    }
  }

  private async releaseWakeLock(): Promise<void> {
    if (this.wakeLock) {
      try {
        await this.wakeLock.release();
      } catch {
        // Ignore release failures.
      } finally {
        this.wakeLock = null;
      }
    }
  }
}
