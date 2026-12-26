use crate::{
    ids::{
        ChecklistId, ChecklistItemId, GoalId, IntervalId, NoteFolderId, NoteId, RepeatingId,
        ShortcutId, TaskId,
    },
    model::{
        CalendarMarker, Checklist, ChecklistItem, DefaultTaskTimer, Goal, GoalType, Interval,
        Note, NoteFolder, Period, Repeating, RepeatingRule, Settings, Shortcut, Task,
        TaskPlacement, TaskQueue, TaskStatus, TimerState, TimerType,
    },
    rules::{GoalProgress, IntervalSpan},
    timer::ProjectedTimer,
};
use serde::{Deserialize, Serialize};

/// Target selector accepted by `POST /v1/intervals/switch`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SwitchTarget {
    Goal { goal_id: GoalId },
    Task { task_id: TaskId },
    SmallTasks,
    FreeTime,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SwitchRequest {
    pub target: SwitchTarget,
    #[serde(default)]
    pub duration_secs: Option<u64>,
    #[serde(default)]
    pub timer_state: Option<TimerState>,
    #[serde(default)]
    pub note: Option<String>,
    /// When switching to a Task that has a `paused_snapshot`, default `true` restores it.
    #[serde(default = "default_true")]
    pub resume_paused: bool,
    /// Optional optimistic concurrency check against server `state_version`.
    #[serde(default)]
    pub expected_state_version: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BreakRequest {
    #[serde(default)]
    pub duration_secs: Option<u64>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub expected_state_version: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ResumeRequest {
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub expected_state_version: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateIntervalNoteRequest {
    #[serde(default)]
    pub note: Option<String>,
    /// Optional adjusted start timestamp (`time_ms`). Must stay strictly between adjacent cutpoints and `<= now_ms`.
    #[serde(default)]
    pub time_ms: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ActiveIntervalView {
    pub interval: Interval,
    pub projected: ProjectedTimer,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SwitchResponse {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub active: ActiveIntervalView,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GoalView {
    pub goal: Goal,
    pub progress: GoalProgress,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TaskView {
    pub task: Task,
    pub placement: TaskPlacement,
    pub tracked_secs_today: u64,
    pub tracked_secs_total: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChecklistView {
    pub checklist: Checklist,
    pub items: Vec<ChecklistItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BuiltinContainersView {
    pub free_time_secs_today: u64,
    pub small_tasks_secs_today: u64,
    pub break_secs_today: u64,
    #[serde(default)]
    pub small_tasks_target_secs: Option<u64>,
    #[serde(default)]
    pub small_tasks_manual_override: Option<bool>,
    #[serde(default)]
    pub small_tasks_completed: bool,
}

/// Full live state returned by `GET /v1/snapshot`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SnapshotResponse {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub logical_date: String,
    pub day_start_ms: i64,
    pub day_end_ms: i64,
    pub active: ActiveIntervalView,
    pub builtin: BuiltinContainersView,
    pub goals: Vec<GoalView>,
    pub home_tasks: Vec<TaskView>,
    pub small_tasks: Vec<TaskView>,
    pub other_tasks: Vec<TaskView>,
    pub calendar_markers: Vec<CalendarMarker>,
    pub checklists: Vec<ChecklistView>,
    pub repeatings: Vec<Repeating>,
    pub shortcuts: Vec<Shortcut>,
    pub note_folders: Vec<NoteFolder>,
    pub notes: Vec<Note>,
    pub settings: Settings,
}

/// Event emitted over `GET /v1/stream` (SSE).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StreamEvent {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub reason: String,
    pub active: ActiveIntervalView,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateGoalRequest {
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<GoalId>,
    #[serde(default)]
    pub symbol: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub home_sort: i32,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub goal_type: Option<GoalType>,
    #[serde(default = "default_timer_type")]
    pub timer_type: TimerType,
    #[serde(default)]
    pub period: Period,
    #[serde(default)]
    pub pomodoro_secs: Option<u64>,
    #[serde(default)]
    pub timer_hints: Vec<u64>,
    #[serde(default)]
    pub keep_screen_on: bool,
    #[serde(default)]
    pub checklist_id: Option<ChecklistId>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateGoalRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub parent_id: Option<Option<GoalId>>,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub home_sort: Option<i32>,
    #[serde(default)]
    pub hidden: Option<bool>,
    #[serde(default)]
    pub goal_type: Option<Option<GoalType>>,
    #[serde(default)]
    pub timer_type: Option<TimerType>,
    #[serde(default)]
    pub period: Option<Period>,
    #[serde(default)]
    pub pomodoro_secs: Option<Option<u64>>,
    #[serde(default)]
    pub timer_hints: Option<Vec<u64>>,
    #[serde(default)]
    pub keep_screen_on: Option<bool>,
    #[serde(default)]
    pub checklist_id: Option<Option<ChecklistId>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GoalOverrideRequest {
    /// `Some(true)` forces completed, `Some(false)` forces incomplete, `None` clears manual override.
    pub completed: Option<bool>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct GoalCounterRequest {
    /// Incremental adjustment (e.g. `+1` or `-1`) applied to the goal's active period counter.
    #[serde(default)]
    pub delta: Option<i32>,
    /// Optional explicit target counter value (`>= 0`) overriding the current period counter.
    #[serde(default)]
    pub value: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateTaskRequest {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub is_important: bool,
    #[serde(default)]
    pub start_at_ms: Option<i64>,
    #[serde(default)]
    pub end_at_ms: Option<i64>,
    #[serde(default)]
    pub due_date: Option<String>,
    #[serde(default)]
    pub due_at_ms: Option<i64>,
    #[serde(default)]
    pub all_day: bool,
    #[serde(default)]
    pub queue: TaskQueue,
    #[serde(default)]
    pub shortcut_id: Option<ShortcutId>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateTaskRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    /// Explicitly pins or unpins importance (also recorded as `importance_override` on calendar tasks).
    #[serde(default)]
    pub is_important: Option<bool>,
    /// Clears manual `importance_override` on calendar tasks so remote priority governs again.
    #[serde(default)]
    pub clear_importance_override: bool,
    #[serde(default)]
    pub start_at_ms: Option<Option<i64>>,
    #[serde(default)]
    pub end_at_ms: Option<Option<i64>>,
    #[serde(default)]
    pub due_date: Option<Option<String>>,
    #[serde(default)]
    pub due_at_ms: Option<Option<i64>>,
    #[serde(default)]
    pub all_day: Option<bool>,
    #[serde(default)]
    pub queue: Option<TaskQueue>,
    #[serde(default)]
    pub shortcut_id: Option<Option<ShortcutId>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TaskActionRequest {
    /// Optional: if this task is currently running, also switch the global stream to `FreeTime`.
    #[serde(default)]
    pub switch_to_free_time_if_active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TaskMutationResponse {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub task: TaskView,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateChecklistRequest {
    pub name: String,
    #[serde(default)]
    pub symbol: String,
    #[serde(default)]
    pub reset_at_day_start: bool,
    #[serde(default)]
    pub on_home: bool,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateChecklistRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub reset_at_day_start: Option<bool>,
    #[serde(default)]
    pub on_home: Option<bool>,
    #[serde(default)]
    pub sort_order: Option<i32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateChecklistItemRequest {
    pub title: String,
    #[serde(default)]
    pub checked: bool,
    #[serde(default)]
    pub sort_order: i32,
    #[serde(default)]
    pub sub_checklist_id: Option<ChecklistId>,
    #[serde(default)]
    pub shortcut_id: Option<ShortcutId>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateChecklistItemRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub checked: Option<bool>,
    #[serde(default)]
    pub sort_order: Option<i32>,
    #[serde(default)]
    pub sub_checklist_id: Option<Option<ChecklistId>>,
    #[serde(default)]
    pub shortcut_id: Option<Option<ShortcutId>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateRepeatingRequest {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub is_important: bool,
    pub rule: RepeatingRule,
    #[serde(default)]
    pub shortcut_id: Option<ShortcutId>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateRepeatingRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub is_important: Option<bool>,
    #[serde(default)]
    pub rule: Option<RepeatingRule>,
    #[serde(default)]
    pub shortcut_id: Option<Option<ShortcutId>>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateShortcutRequest {
    pub name: String,
    pub uri: String,
    #[serde(default)]
    pub symbol: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub on_home: bool,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateShortcutRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub uri: Option<String>,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub on_home: Option<bool>,
    #[serde(default)]
    pub sort_order: Option<i32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateNoteFolderRequest {
    pub name: String,
    #[serde(default)]
    pub symbol: String,
    #[serde(default)]
    pub on_home: bool,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateNoteFolderRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub on_home: Option<bool>,
    #[serde(default)]
    pub sort_order: Option<i32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreateNoteRequest {
    #[serde(default)]
    pub folder_id: Option<NoteFolderId>,
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct UpdateNoteRequest {
    #[serde(default)]
    pub folder_id: Option<Option<NoteFolderId>>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub sort_order: Option<i32>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PatchSettingsRequest {
    #[serde(default)]
    pub day_start_offset_seconds: Option<i64>,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub default_task_timer: Option<DefaultTaskTimer>,
    #[serde(default)]
    pub default_small_tasks_timer: Option<DefaultTaskTimer>,
    #[serde(default)]
    pub default_break_secs: Option<u64>,
    #[serde(default)]
    pub calendar_importance_threshold: Option<u8>,
    #[serde(default)]
    pub zen_mode: Option<bool>,
    #[serde(default)]
    pub small_tasks_daily_goal_secs: Option<Option<u64>>,
    #[serde(default)]
    pub free_time_checklist_id: Option<Option<ChecklistId>>,
    #[serde(default)]
    pub default_quick_task_queue: Option<TaskQueue>,
    #[serde(default)]
    pub hide_inactive_goals: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TimelineResponse {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub from_ms: i64,
    pub to_ms: i64,
    pub spans: Vec<IntervalSpan>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NoteStatsEntry {
    pub note: String,
    pub duration_secs: u64,
    pub count: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TargetStatsEntry {
    pub target_kind: String,
    pub target_id: Option<String>,
    pub duration_secs: u64,
    pub launch_count: u32,
    #[serde(default)]
    pub notes: Vec<NoteStatsEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StatsResponse {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub from_ms: i64,
    pub to_ms: i64,
    pub total_tracked_secs: u64,
    pub entries: Vec<TargetStatsEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StarterTemplateResponse {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub goals_created: u32,
    pub checklists_created: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LoginRequest {
    pub token: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SessionResponse {
    pub authenticated: bool,
    pub auth_enabled: bool,
    pub actor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CalendarSyncStatus {
    pub enabled: bool,
    pub provider: String,
    pub cursor_ms: i64,
    pub connected: bool,
    pub last_sync_ms: Option<i64>,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EntityIdResponse<T> {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub id: T,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ItemEnvelope<T> {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub item: T,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ListEnvelope<T> {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub items: Vec<T>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeleteResponse {
    pub state_version: i64,
    pub server_now_ms: i64,
    pub deleted: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TaskFilterQuery {
    #[serde(default)]
    pub status: Option<TaskStatus>,
    #[serde(default)]
    pub placement: Option<TaskPlacement>,
}

#[allow(dead_code)]
type _EnsureIdsExported = (
    IntervalId,
    ChecklistItemId,
    RepeatingId,
    NoteId,
);

fn default_true() -> bool {
    true
}

fn default_timer_type() -> TimerType {
    TimerType::StopwatchZero
}
