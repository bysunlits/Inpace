import type {
  BreakRequest,
  CalendarSyncStatus,
  Checklist,
  ChecklistItem,
  ChecklistView,
  CreateChecklistItemRequest,
  CreateChecklistRequest,
  CreateGoalRequest,
  CreateNoteFolderRequest,
  CreateNoteRequest,
  CreateRepeatingRequest,
  CreateShortcutRequest,
  CreateTaskRequest,
  DeleteResponse,
  Goal,
  GoalView,
  HealthResponse,
  Interval,
  ItemEnvelope,
  ListEnvelope,
  Note,
  NoteFolder,
  PatchSettingsRequest,
  Repeating,
  ResumeRequest,
  RolloverOutcome,
  Settings,
  Shortcut,
  SnapshotResponse,
  StarterTemplateResponse,
  StatsResponse,
  SwitchRequest,
  SwitchResponse,
  TaskMutationResponse,
  TaskView,
  TimelineResponse,
  UpdateChecklistItemRequest,
  UpdateChecklistRequest,
  UpdateGoalRequest,
  UpdateNoteFolderRequest,
  UpdateNoteRequest,
  UpdateRepeatingRequest,
  UpdateShortcutRequest,
  UpdateTaskRequest,
} from "../types/inpace";

export class OfflineError extends Error {
  readonly code = "offline";
  constructor(message = "当前离线，无法连接服务器保存更改。") {
    super(message);
    this.name = "OfflineError";
  }
}

export class UnauthorizedError extends Error {
  readonly code = "unauthorized";
  constructor(message = "鉴权失效 (401)，请检查访问令牌。") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ConflictError extends Error {
  readonly code: string;
  readonly currentVersion?: number;
  readonly latestTask?: TaskView;

  constructor(
    message: string,
    opts: { code?: string; currentVersion?: number; latestTask?: TaskView } = {},
  ) {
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
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20_000);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: this.buildHeaders(body !== undefined),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: "include",
        signal: controller.signal,
      });
    } catch (err) {
      const reason =
        err instanceof Error && err.name === "AbortError"
          ? "请求超时"
          : err instanceof Error
            ? err.message
            : String(err);
      throw new OfflineError(`网络请求失败 (${method} ${path}): ${reason}`);
    } finally {
      clearTimeout(timeoutId);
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

  // --- Health & Core Snapshot ---

  getHealth(): Promise<HealthResponse> {
    return this.request("GET", "/healthz");
  }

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

  updateInterval(
    intervalId: string,
    req: { note?: string; time_ms?: number },
  ): Promise<ItemEnvelope<Interval>> {
    return this.request("PATCH", `/v1/intervals/${encodeURIComponent(intervalId)}`, req);
  }

  getTimeline(fromMs?: number, toMs?: number): Promise<TimelineResponse> {
    const q = fromMs !== undefined && toMs !== undefined ? `?from_ms=${fromMs}&to_ms=${toMs}` : "";
    return this.request("GET", `/v1/timeline${q}`);
  }

  getTimelineAll(): Promise<TimelineResponse> {
    return this.request("GET", "/v1/timeline?all=true");
  }

  getStats(fromMs?: number, toMs?: number): Promise<StatsResponse> {
    const q = fromMs !== undefined && toMs !== undefined ? `?from_ms=${fromMs}&to_ms=${toMs}` : "";
    return this.request("GET", `/v1/stats${q}`);
  }

  getStatsAll(): Promise<StatsResponse> {
    return this.request("GET", "/v1/stats?all=true");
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

  adjustGoalCounter(
    goalId: string,
    req: { delta?: number; value?: number },
  ): Promise<ItemEnvelope<GoalView>> {
    return this.request("POST", `/v1/goals/${encodeURIComponent(goalId)}/counter`, req);
  }

  overrideSmallTasks(completed: boolean | null): Promise<ItemEnvelope<boolean | null>> {
    return this.request("POST", "/v1/builtin/small-tasks/override", { completed });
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

  createChecklist(req: CreateChecklistRequest): Promise<ItemEnvelope<Checklist>> {
    return this.request("POST", "/v1/checklists", req);
  }

  updateChecklist(checklistId: string, req: UpdateChecklistRequest): Promise<ItemEnvelope<Checklist>> {
    return this.request("PATCH", `/v1/checklists/${encodeURIComponent(checklistId)}`, req);
  }

  deleteChecklist(checklistId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/checklists/${encodeURIComponent(checklistId)}`);
  }

  createChecklistItem(
    checklistId: string,
    req: CreateChecklistItemRequest,
  ): Promise<ItemEnvelope<ChecklistItem>> {
    return this.request("POST", `/v1/checklists/${encodeURIComponent(checklistId)}/items`, req);
  }

  updateChecklistItem(
    itemId: string,
    req: UpdateChecklistItemRequest,
  ): Promise<ItemEnvelope<ChecklistItem>> {
    return this.request("PATCH", `/v1/checklist-items/${encodeURIComponent(itemId)}`, req);
  }

  deleteChecklistItem(itemId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/checklist-items/${encodeURIComponent(itemId)}`);
  }

  // --- Repeatings ---

  listRepeatings(): Promise<ListEnvelope<Repeating>> {
    return this.request("GET", "/v1/repeatings");
  }

  createRepeating(req: CreateRepeatingRequest): Promise<ItemEnvelope<Repeating>> {
    return this.request("POST", "/v1/repeatings", req);
  }

  updateRepeating(repeatingId: string, req: UpdateRepeatingRequest): Promise<ItemEnvelope<Repeating>> {
    return this.request("PATCH", `/v1/repeatings/${encodeURIComponent(repeatingId)}`, req);
  }

  deleteRepeating(repeatingId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/repeatings/${encodeURIComponent(repeatingId)}`);
  }

  // --- Shortcuts ---

  listShortcuts(): Promise<ListEnvelope<Shortcut>> {
    return this.request("GET", "/v1/shortcuts");
  }

  createShortcut(req: CreateShortcutRequest): Promise<ItemEnvelope<Shortcut>> {
    return this.request("POST", "/v1/shortcuts", req);
  }

  updateShortcut(shortcutId: string, req: UpdateShortcutRequest): Promise<ItemEnvelope<Shortcut>> {
    return this.request("PATCH", `/v1/shortcuts/${encodeURIComponent(shortcutId)}`, req);
  }

  deleteShortcut(shortcutId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/shortcuts/${encodeURIComponent(shortcutId)}`);
  }

  // --- Notes & Folders ---

  listNoteFolders(): Promise<ListEnvelope<NoteFolder>> {
    return this.request("GET", "/v1/note-folders");
  }

  createNoteFolder(req: CreateNoteFolderRequest): Promise<ItemEnvelope<NoteFolder>> {
    return this.request("POST", "/v1/note-folders", req);
  }

  updateNoteFolder(
    folderId: string,
    req: UpdateNoteFolderRequest,
  ): Promise<ItemEnvelope<NoteFolder>> {
    return this.request("PATCH", `/v1/note-folders/${encodeURIComponent(folderId)}`, req);
  }

  deleteNoteFolder(folderId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/note-folders/${encodeURIComponent(folderId)}`);
  }

  listNotes(): Promise<ListEnvelope<Note>> {
    return this.request("GET", "/v1/notes");
  }

  createNote(req: CreateNoteRequest): Promise<ItemEnvelope<Note>> {
    return this.request("POST", "/v1/notes", req);
  }

  updateNote(noteId: string, req: UpdateNoteRequest): Promise<ItemEnvelope<Note>> {
    return this.request("PATCH", `/v1/notes/${encodeURIComponent(noteId)}`, req);
  }

  deleteNote(noteId: string): Promise<DeleteResponse> {
    return this.request("DELETE", `/v1/notes/${encodeURIComponent(noteId)}`);
  }

  // --- Settings & Maintenance ---

  getSettings(): Promise<ItemEnvelope<Settings>> {
    return this.request("GET", "/v1/settings");
  }

  patchSettings(req: PatchSettingsRequest): Promise<ItemEnvelope<Settings>> {
    return this.request("PATCH", "/v1/settings", req);
  }

  triggerRollover(): Promise<RolloverOutcome> {
    return this.request("POST", "/v1/admin/rollover", {});
  }

  applyStarterTemplate(): Promise<StarterTemplateResponse> {
    return this.request("POST", "/v1/admin/starter-template", {});
  }

  downloadBackup(): Promise<Record<string, unknown>> {
    return this.request("GET", "/v1/admin/backup");
  }
}
