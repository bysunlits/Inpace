import type {
  BreakRequest,
  CalendarSyncStatus,
  Checklist,
  ChecklistItem,
  ChecklistView,
  CreateGoalRequest,
  CreateTaskRequest,
  DeleteResponse,
  Goal,
  GoalView,
  Interval,
  ItemEnvelope,
  ListEnvelope,
  Note,
  NoteFolder,
  PatchSettingsRequest,
  Repeating,
  ResumeRequest,
  Settings,
  Shortcut,
  SnapshotResponse,
  StatsResponse,
  SwitchRequest,
  SwitchResponse,
  TaskMutationResponse,
  TaskView,
  TimelineResponse,
  UpdateGoalRequest,
  UpdateTaskRequest,
} from "../types/inpace";

export class OfflineError extends Error {
  readonly code = "offline";
  constructor(message = "Server is unreachable; Inpace requires an online connection for mutations.") {
    super(message);
    this.name = "OfflineError";
  }
}

export class UnauthorizedError extends Error {
  readonly code = "unauthorized";
  constructor(message = "Invalid or missing Inpace credentials.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ConflictError extends Error {
  readonly code: string;
  readonly currentVersion?: number;
  readonly latestTask?: TaskView;

  constructor(message: string, opts: { code?: string; currentVersion?: number; latestTask?: TaskView } = {}) {
    super(message);
    this.name = "ConflictError";
    this.code = opts.code ?? "conflict";
    this.currentVersion = opts.currentVersion;
    this.latestTask = opts.latestTask;
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  token?: string | null;
  fetchImpl?: typeof fetch;
  /** Optional online check hook (defaults to `navigator.onLine` when available). */
  isOnline?: () => boolean;
}

interface ErrorBody {
  error?: {
    code?: string;
    message?: string;
    current_version?: number;
    latest_task?: TaskView;
  };
}

/**
 * Strict online-only HTTP client for `inpace-server`.
 * Never buffers writes offline and never performs client-side conflict merges.
 */
export class InpaceApiClient {
  private baseUrl: string;
  private token: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly isOnline: () => boolean;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.isOnline =
      options.isOnline ??
      (() => (typeof navigator !== "undefined" && "onLine" in navigator ? navigator.onLine : true));
  }

  setConfig(baseUrl: string, token: string | null): void {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getToken(): string | null {
    return this.token;
  }

  private buildHeaders(hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (hasBody) {
      headers["Content-Type"] = "application/json";
    }
    if (this.token) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }
    return headers;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.isOnline()) {
      throw new OfflineError();
    }

    const url = `${this.baseUrl}${path}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: this.buildHeaders(body !== undefined),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: "include",
      });
    } catch (err) {
      throw new OfflineError(
        `Network request failed (${method} ${path}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (response.ok) {
      return (await response.json()) as T;
    }

    let parsed: ErrorBody | null = null;
    try {
      parsed = (await response.json()) as ErrorBody;
    } catch {
      parsed = null;
    }

    const code = parsed?.error?.code ?? "http_error";
    const message = parsed?.error?.message ?? `HTTP ${response.status}`;

    if (response.status === 401) {
      throw new UnauthorizedError(message);
    }
    if (response.status === 409) {
      throw new ConflictError(message, {
        code,
        currentVersion: parsed?.error?.current_version,
        latestTask: parsed?.error?.latest_task,
      });
    }
    if (response.status === 503) {
      throw new OfflineError(message);
    }
    throw new ApiError(response.status, code, message);
  }

  // --- Core Snapshot & Timeflow ---

  getSnapshot(): Promise<SnapshotResponse> {
    return this.request("GET", "/v1/snapshot");
  }

  getActiveInterval(): Promise<SwitchResponse> {
    return this.request("GET", "/v1/intervals/active");
  }

  switchInterval(req: SwitchRequest): Promise<SwitchResponse> {
    return this.request("POST", "/v1/intervals/switch", req);
  }

  startBreak(req: BreakRequest = {}): Promise<SwitchResponse> {
    return this.request("POST", "/v1/intervals/break", req);
  }

  resumeBreak(req: ResumeRequest = {}): Promise<SwitchResponse> {
    return this.request("POST", "/v1/intervals/resume", req);
  }

  updateIntervalNote(intervalId: string, note: string): Promise<ItemEnvelope<Interval>> {
    return this.request("PATCH", `/v1/intervals/${encodeURIComponent(intervalId)}`, { note });
  }

  getTimeline(fromMs?: number, toMs?: number): Promise<TimelineResponse> {
    const q = fromMs !== undefined && toMs !== undefined ? `?from_ms=${fromMs}&to_ms=${toMs}` : "";
    return this.request("GET", `/v1/timeline${q}`);
  }

  getStats(fromMs?: number, toMs?: number): Promise<StatsResponse> {
    const q = fromMs !== undefined && toMs !== undefined ? `?from_ms=${fromMs}&to_ms=${toMs}` : "";
    return this.request("GET", `/v1/stats${q}`);
  }

  // --- Goals ---

  listGoals(): Promise<ListEnvelope<GoalView>> {
    return this.request("GET", "/v1/goals");
  }

  createGoal(req: CreateGoalRequest): Promise<ItemEnvelope<Goal>> {
    return this.request("POST", "/v1/goals", req);
  }

  updateGoal(goalId: string, req: UpdateGoalRequest): Promise<ItemEnvelope<Goal>> {
    return this.request("PATCH", `/v1/goals/${encodeURIComponent(goalId)}`, req);
  }

  deleteGoal(goalId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/goals/${encodeURIComponent(goalId)}`);
  }

  overrideGoal(goalId: string, completed: boolean | null): Promise<ItemEnvelope<GoalView>> {
    return this.request("POST", `/v1/goals/${encodeURIComponent(goalId)}/override`, { completed });
  }

  // --- Tasks ---

  listTasks(): Promise<ListEnvelope<TaskView>> {
    return this.request("GET", "/v1/tasks");
  }

  createTask(req: CreateTaskRequest): Promise<TaskMutationResponse> {
    return this.request("POST", "/v1/tasks", req);
  }

  updateTask(taskId: string, req: UpdateTaskRequest): Promise<TaskMutationResponse> {
    return this.request("PATCH", `/v1/tasks/${encodeURIComponent(taskId)}`, req);
  }

  deleteTask(taskId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/tasks/${encodeURIComponent(taskId)}`);
  }

  completeTask(taskId: string, switchToFreeTimeIfActive = false): Promise<TaskMutationResponse> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/complete`, {
      switch_to_free_time_if_active: switchToFreeTimeIfActive,
    });
  }

  reopenTask(taskId: string): Promise<TaskMutationResponse> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/reopen`, {});
  }

  dismissTask(taskId: string, switchToFreeTimeIfActive = false): Promise<TaskMutationResponse> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/dismiss`, {
      switch_to_free_time_if_active: switchToFreeTimeIfActive,
    });
  }

  // --- Calendar ---

  getCalendarStatus(): Promise<CalendarSyncStatus> {
    return this.request("GET", "/v1/calendar/status");
  }

  syncCalendarNow(): Promise<{ changed: boolean; status: CalendarSyncStatus }> {
    return this.request("POST", "/v1/calendar/sync", {});
  }

  // --- Checklists ---

  listChecklists(): Promise<ListEnvelope<ChecklistView>> {
    return this.request("GET", "/v1/checklists");
  }

  createChecklist(req: {
    name: string;
    symbol?: string;
    reset_at_day_start?: boolean;
    on_home?: boolean;
    sort_order?: number;
  }): Promise<ItemEnvelope<Checklist>> {
    return this.request("POST", "/v1/checklists", req);
  }

  createChecklistItem(
    checklistId: string,
    req: {
      title: string;
      checked?: boolean;
      sort_order?: number;
      sub_checklist_id?: string | null;
      shortcut_id?: string | null;
    },
  ): Promise<ItemEnvelope<ChecklistItem>> {
    return this.request("POST", `/v1/checklists/${encodeURIComponent(checklistId)}/items`, req);
  }

  updateChecklistItem(
    itemId: string,
    req: {
      title?: string;
      checked?: boolean;
      sort_order?: number;
      sub_checklist_id?: string | null;
      shortcut_id?: string | null;
    },
  ): Promise<ItemEnvelope<ChecklistItem>> {
    return this.request("PATCH", `/v1/checklist-items/${encodeURIComponent(itemId)}`, req);
  }

  // --- Repeatings, Shortcuts, Notes, Settings ---

  listRepeatings(): Promise<ListEnvelope<Repeating>> {
    return this.request("GET", "/v1/repeatings");
  }

  listShortcuts(): Promise<ListEnvelope<Shortcut>> {
    return this.request("GET", "/v1/shortcuts");
  }

  listNoteFolders(): Promise<ListEnvelope<NoteFolder>> {
    return this.request("GET", "/v1/note-folders");
  }

  listNotes(): Promise<ListEnvelope<Note>> {
    return this.request("GET", "/v1/notes");
  }

  getSettings(): Promise<ItemEnvelope<Settings>> {
    return this.request("GET", "/v1/settings");
  }

  patchSettings(req: PatchSettingsRequest): Promise<ItemEnvelope<Settings>> {
    return this.request("PATCH", "/v1/settings", req);
  }
}
