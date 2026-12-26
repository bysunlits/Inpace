// Domain & API DTO types mirroring `crates/inpace-core`.

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export type TimerState =
  | { kind: "timer"; duration_secs: number }
  | { kind: "overdue"; overdue_secs: number }
  | { kind: "stopwatch"; start_secs: number };

export type ProjectedTimer =
  | { phase: "countdown"; remaining_secs: number; duration_secs: number; elapsed_secs: number }
  | { phase: "overdue"; overdue_secs: number; elapsed_secs: number }
  | { phase: "stopwatch"; display_secs: number; elapsed_secs: number };

export type PausedTarget =
  | { kind: "goal"; goal_id: string }
  | { kind: "task"; task_id: string }
  | { kind: "small_tasks" }
  | { kind: "free_time" };

export interface PausedSnapshot {
  target: PausedTarget;
  timer_state: TimerState;
  paused_at_ms: number;
  original_interval_id: string;
}

export type IntervalTarget =
  | { kind: "goal"; goal_id: string }
  | { kind: "task"; task_id: string }
  | { kind: "small_tasks" }
  | { kind: "free_time" }
  | { kind: "break"; paused: PausedSnapshot };

export interface Interval {
  id: string;
  time_ms: number;
  target: IntervalTarget;
  timer_state: TimerState;
  note: string;
  updated_by: string;
}

export interface ActiveIntervalView {
  interval: Interval;
  projected: ProjectedTimer;
}

export interface IntervalSpan {
  interval: Interval;
  start_ms: number;
  end_ms: number;
  duration_ms: number;
}

export type GoalType =
  | { kind: "timer"; seconds: number }
  | { kind: "counter"; count: number; manual?: boolean }
  | { kind: "checklist" };

export type TimerType =
  | { kind: "fixed_timer"; seconds: number }
  | { kind: "rest_of_goal" }
  | { kind: "timer_picker" }
  | { kind: "stopwatch_zero" }
  | { kind: "stopwatch_daily" }
  | { kind: "daytime"; seconds_of_day: number };

export type Period =
  | { kind: "days_of_week"; days: Weekday[] }
  | { kind: "weekly" };

export interface Goal {
  id: string;
  parent_id: string | null;
  name: string;
  symbol: string;
  color: string;
  home_sort: number;
  hidden: boolean;
  goal_type: GoalType | null;
  timer_type: TimerType;
  period: Period;
  pomodoro_secs: number | null;
  timer_hints: number[];
  keep_screen_on: boolean;
  checklist_id: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface GoalProgress {
  goal_id: string;
  period_key: string;
  active_today: boolean;
  direct_secs: number;
  total_secs: number;
  launch_count: number;
  counter_value?: number;
  target_secs: number | null;
  target_count: number | null;
  checklist_checked: number | null;
  checklist_total: number | null;
  manual_override: boolean | null;
  completed: boolean;
}

export interface GoalView {
  goal: Goal;
  progress: GoalProgress;
}

export type CalendarItemKind = "event" | "todo";

export type TaskSource =
  | { kind: "local" }
  | {
      kind: "calendar";
      provider: string;
      item_kind: CalendarItemKind;
      remote_id: string;
      remote_version: number;
      remote_priority?: number | null;
      remote_category?: string | null;
      remote_list_slug?: string | null;
    };

export type TaskQueue =
  | { kind: "today" }
  | { kind: "tomorrow" }
  | { kind: "someday" }
  | { kind: "folder"; name: string };

export type TaskStatus = "open" | "completed" | "dismissed";
export type TaskPlacement = "home" | "small_tasks";

export interface Task {
  id: string;
  title: string;
  notes: string;
  source: TaskSource;
  is_important: boolean;
  importance_override: boolean | null;
  start_at_ms: number | null;
  end_at_ms: number | null;
  due_date: string | null;
  due_at_ms: number | null;
  all_day: boolean;
  queue: TaskQueue;
  status: TaskStatus;
  paused_snapshot: PausedSnapshot | null;
  shortcut_id: string | null;
  repeating_id: string | null;
  occurrence_date: string | null;
  completed_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface TaskView {
  task: Task;
  placement: TaskPlacement;
  tracked_secs_today: number;
  tracked_secs_total: number;
}

export interface CalendarMarker {
  id: string;
  provider: string;
  remote_id: string;
  title: string;
  start_at_ms: number | null;
  end_at_ms: number | null;
  start_date: string | null;
  end_date: string | null;
  all_day: boolean;
  category: string;
  updated_at_ms: number;
}

export interface Checklist {
  id: string;
  name: string;
  symbol: string;
  reset_at_day_start: boolean;
  on_home: boolean;
  sort_order: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ChecklistItem {
  id: string;
  checklist_id: string;
  title: string;
  checked: boolean;
  sort_order: number;
  sub_checklist_id: string | null;
  shortcut_id: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ChecklistView {
  checklist: Checklist;
  items: ChecklistItem[];
}

export interface MonthDay {
  month: number;
  day: number;
}

export type RepeatingRule =
  | { kind: "every_n_days"; interval_days: number; anchor_date: string }
  | { kind: "days_of_week"; days: Weekday[] }
  | { kind: "days_of_month"; days: number[]; last_day?: boolean }
  | { kind: "days_of_year"; dates: MonthDay[] };

export interface Repeating {
  id: string;
  title: string;
  notes: string;
  is_important: boolean;
  rule: RepeatingRule;
  shortcut_id: string | null;
  enabled: boolean;
  last_materialized_date: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface Shortcut {
  id: string;
  name: string;
  uri: string;
  symbol: string;
  color: string;
  on_home: boolean;
  sort_order: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface NoteFolder {
  id: string;
  name: string;
  symbol: string;
  on_home: boolean;
  sort_order: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface Note {
  id: string;
  folder_id: string | null;
  title: string;
  content: string;
  pinned: boolean;
  sort_order: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export type DefaultTaskTimer =
  | { kind: "stopwatch" }
  | { kind: "fixed_timer"; seconds: number };

export interface Settings {
  day_start_offset_seconds: number;
  timezone: string;
  default_task_timer: DefaultTaskTimer;
  default_small_tasks_timer: DefaultTaskTimer;
  default_break_secs: number;
  calendar_importance_threshold: number;
  zen_mode: boolean;
  small_tasks_daily_goal_secs?: number | null;
  free_time_checklist_id?: string | null;
  default_quick_task_queue?: TaskQueue;
  hide_inactive_goals?: boolean;
}

export interface BuiltinContainersView {
  free_time_secs_today: number;
  small_tasks_secs_today: number;
  break_secs_today: number;
  small_tasks_target_secs?: number | null;
  small_tasks_manual_override?: boolean | null;
  small_tasks_completed?: boolean;
}

export interface SnapshotResponse {
  state_version: number;
  server_now_ms: number;
  logical_date: string;
  day_start_ms: number;
  day_end_ms: number;
  active: ActiveIntervalView;
  builtin: BuiltinContainersView;
  goals: GoalView[];
  home_tasks: TaskView[];
  small_tasks: TaskView[];
  other_tasks: TaskView[];
  calendar_markers: CalendarMarker[];
  checklists: ChecklistView[];
  repeatings: Repeating[];
  shortcuts: Shortcut[];
  note_folders: NoteFolder[];
  notes: Note[];
  settings: Settings;
}

export interface StreamEvent {
  state_version: number;
  server_now_ms: number;
  reason: string;
  active: ActiveIntervalView;
}

export type SwitchTarget =
  | { kind: "goal"; goal_id: string }
  | { kind: "task"; task_id: string }
  | { kind: "small_tasks" }
  | { kind: "free_time" };

export interface SwitchRequest {
  target: SwitchTarget;
  duration_secs?: number;
  timer_state?: TimerState;
  note?: string;
  resume_paused?: boolean;
  expected_state_version?: number;
}

export interface BreakRequest {
  duration_secs?: number;
  note?: string;
  expected_state_version?: number;
}

export interface ResumeRequest {
  note?: string;
  expected_state_version?: number;
}

export interface SwitchResponse {
  state_version: number;
  server_now_ms: number;
  active: ActiveIntervalView;
}

export interface TaskMutationResponse {
  state_version: number;
  server_now_ms: number;
  task: TaskView;
}

export interface ItemEnvelope<T> {
  state_version: number;
  server_now_ms: number;
  item: T;
}

export interface ListEnvelope<T> {
  state_version: number;
  server_now_ms: number;
  items: T[];
}

export interface DeleteResponse {
  state_version: number;
  server_now_ms: number;
  deleted: boolean;
}

export interface TimelineResponse {
  state_version: number;
  server_now_ms: number;
  from_ms: number;
  to_ms: number;
  spans: IntervalSpan[];
}

export interface NoteStatsEntry {
  note: string;
  duration_secs: number;
  count: number;
}

export interface TargetStatsEntry {
  target_kind: string;
  target_id: string | null;
  duration_secs: number;
  launch_count: number;
  notes?: NoteStatsEntry[];
}

export interface StatsResponse {
  state_version: number;
  server_now_ms: number;
  from_ms: number;
  to_ms: number;
  total_tracked_secs: number;
  entries: TargetStatsEntry[];
}

export interface StarterTemplateResponse {
  state_version: number;
  server_now_ms: number;
  goals_created: number;
  checklists_created: number;
}

export interface CalendarSyncStatus {
  enabled: boolean;
  provider: string;
  cursor_ms: number;
  connected: boolean;
  last_sync_ms: number | null;
  last_error: string | null;
}

export interface CreateGoalRequest {
  name: string;
  parent_id?: string | null;
  symbol?: string;
  color?: string;
  home_sort?: number;
  hidden?: boolean;
  goal_type?: GoalType | null;
  timer_type?: TimerType;
  period?: Period;
  pomodoro_secs?: number | null;
  timer_hints?: number[];
  keep_screen_on?: boolean;
  checklist_id?: string | null;
}

export interface UpdateGoalRequest {
  name?: string;
  parent_id?: string | null;
  symbol?: string;
  color?: string;
  home_sort?: number;
  hidden?: boolean;
  goal_type?: GoalType | null;
  timer_type?: TimerType;
  period?: Period;
  pomodoro_secs?: number | null;
  timer_hints?: number[];
  keep_screen_on?: boolean;
  checklist_id?: string | null;
}

export interface CreateTaskRequest {
  title: string;
  notes?: string;
  is_important?: boolean;
  start_at_ms?: number | null;
  end_at_ms?: number | null;
  due_date?: string | null;
  due_at_ms?: number | null;
  all_day?: boolean;
  queue?: TaskQueue;
  shortcut_id?: string | null;
}

export interface UpdateTaskRequest {
  title?: string;
  notes?: string;
  is_important?: boolean;
  clear_importance_override?: boolean;
  start_at_ms?: number | null;
  end_at_ms?: number | null;
  due_date?: string | null;
  due_at_ms?: number | null;
  all_day?: boolean;
  queue?: TaskQueue;
  shortcut_id?: string | null;
}

export interface PatchSettingsRequest {
  day_start_offset_seconds?: number;
  timezone?: string;
  default_task_timer?: DefaultTaskTimer;
  default_small_tasks_timer?: DefaultTaskTimer;
  default_break_secs?: number;
  calendar_importance_threshold?: number;
  zen_mode?: boolean;
  small_tasks_daily_goal_secs?: number | null;
  free_time_checklist_id?: string | null;
  default_quick_task_queue?: TaskQueue;
  hide_inactive_goals?: boolean;
}

export interface CreateChecklistRequest {
  name: string;
  symbol?: string;
  reset_at_day_start?: boolean;
  on_home?: boolean;
  sort_order?: number;
}

export interface UpdateChecklistRequest {
  name?: string;
  symbol?: string;
  reset_at_day_start?: boolean;
  on_home?: boolean;
  sort_order?: number;
}

export interface CreateChecklistItemRequest {
  title: string;
  checked?: boolean;
  sort_order?: number;
  sub_checklist_id?: string | null;
  shortcut_id?: string | null;
}

export interface UpdateChecklistItemRequest {
  title?: string;
  checked?: boolean;
  sort_order?: number;
  sub_checklist_id?: string | null;
  shortcut_id?: string | null;
}

export interface CreateRepeatingRequest {
  title: string;
  notes?: string;
  is_important?: boolean;
  rule: RepeatingRule;
  shortcut_id?: string | null;
  enabled?: boolean;
}

export interface UpdateRepeatingRequest {
  title?: string;
  notes?: string;
  is_important?: boolean;
  rule?: RepeatingRule;
  shortcut_id?: string | null;
  enabled?: boolean;
}

export interface CreateShortcutRequest {
  name: string;
  uri: string;
  symbol?: string;
  color?: string;
  on_home?: boolean;
  sort_order?: number;
}

export interface UpdateShortcutRequest {
  name?: string;
  uri?: string;
  symbol?: string;
  color?: string;
  on_home?: boolean;
  sort_order?: number;
}

export interface CreateNoteFolderRequest {
  name: string;
  symbol?: string;
  on_home?: boolean;
  sort_order?: number;
}

export interface UpdateNoteFolderRequest {
  name?: string;
  symbol?: string;
  on_home?: boolean;
  sort_order?: number;
}

export interface CreateNoteRequest {
  folder_id?: string | null;
  title: string;
  content?: string;
  pinned?: boolean;
  sort_order?: number;
}

export interface UpdateNoteRequest {
  folder_id?: string | null;
  title?: string;
  content?: string;
  pinned?: boolean;
  sort_order?: number;
}

export interface RolloverOutcome {
  rolled_over: boolean;
  logical_date: string;
  checklists_reset: number;
  tasks_promoted: number;
  repeatings_materialized: number;
}

export interface HealthResponse {
  status: string;
  server_now_ms?: number;
  state_version?: number;
  calendar?: CalendarSyncStatus;
  calendar_enabled?: boolean;
}
