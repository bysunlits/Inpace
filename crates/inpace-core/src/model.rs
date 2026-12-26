use crate::{
    ids::{
        CalendarMarkerId, ChecklistId, ChecklistItemId, GoalId, IntervalId, NoteFolderId, NoteId,
        RepeatingId, ShortcutId, TaskId,
    },
    time::Weekday,
};
use serde::{Deserialize, Serialize};

/// Active or paused target that can be resumed after a Break.
/// Cannot nest `Break` inside `Break`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PausedTarget {
    Goal { goal_id: GoalId },
    Task { task_id: TaskId },
    SmallTasks,
    FreeTime,
}

/// Runtime timer state stored on an interval cutpoint (or inside a PausedSnapshot).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TimerState {
    Timer { duration_secs: u64 },
    Overdue { overdue_secs: u64 },
    Stopwatch { start_secs: u64 },
}

/// Snapshot of an interrupted target & timer progress when entering `Break`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PausedSnapshot {
    pub target: PausedTarget,
    pub timer_state: TimerState,
    pub paused_at_ms: i64,
    pub original_interval_id: IntervalId,
}

/// The target of a global 24/7 timeflow cutpoint.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum IntervalTarget {
    Goal { goal_id: GoalId },
    Task { task_id: TaskId },
    SmallTasks,
    FreeTime,
    Break { paused: PausedSnapshot },
}

impl IntervalTarget {
    pub fn as_paused_target(&self) -> Option<PausedTarget> {
        match self {
            Self::Goal { goal_id } => Some(PausedTarget::Goal {
                goal_id: goal_id.clone(),
            }),
            Self::Task { task_id } => Some(PausedTarget::Task {
                task_id: task_id.clone(),
            }),
            Self::SmallTasks => Some(PausedTarget::SmallTasks),
            Self::FreeTime => Some(PausedTarget::FreeTime),
            Self::Break { .. } => None,
        }
    }

    pub fn from_paused_target(target: PausedTarget) -> Self {
        match target {
            PausedTarget::Goal { goal_id } => Self::Goal { goal_id },
            PausedTarget::Task { task_id } => Self::Task { task_id },
            PausedTarget::SmallTasks => Self::SmallTasks,
            PausedTarget::FreeTime => Self::FreeTime,
        }
    }
}

/// A single cutpoint in the global 24/7 continuous timeflow.
/// End time is NEVER stored; it is derived from the next cutpoint's `time_ms`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Interval {
    pub id: IntervalId,
    pub time_ms: i64,
    pub target: IntervalTarget,
    pub timer_state: TimerState,
    pub note: String,
    pub updated_by: String,
}

/// Goal completion criteria (nullable on `Goal`; `None` means always shown completed).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GoalType {
    Timer {
        seconds: u64,
    },
    Counter {
        count: u32,
        /// When `true`, progress comes from explicit `+1/-1` counter increments (e.g. "read 5 chapters")
        /// rather than interval launch count. When `false`, starting the goal counts automatically (plus any manual delta).
        #[serde(default)]
        manual: bool,
    },
    Checklist,
}

/// Default timer strategy when starting a `Goal`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TimerType {
    FixedTimer { seconds: u64 },
    RestOfGoal,
    TimerPicker,
    StopwatchZero,
    StopwatchDaily,
    Daytime { seconds_of_day: u32 },
}

/// Recurrence cadence for a `Goal`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Period {
    DaysOfWeek { days: Vec<Weekday> },
    Weekly,
}

impl Default for Period {
    fn default() -> Self {
        Self::DaysOfWeek {
            days: Weekday::ALL.to_vec(),
        }
    }
}

/// Recurring periodic activity/goal.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Goal {
    pub id: GoalId,
    pub parent_id: Option<GoalId>,
    pub name: String,
    pub symbol: String,
    pub color: String,
    pub home_sort: i32,
    pub hidden: bool,
    pub goal_type: Option<GoalType>,
    pub timer_type: TimerType,
    pub period: Period,
    pub pomodoro_secs: Option<u64>,
    pub timer_hints: Vec<u64>,
    pub keep_screen_on: bool,
    pub checklist_id: Option<ChecklistId>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Calendar item subtype synced from an external calendar backend (`aumn-cal`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CalendarItemKind {
    Event,
    Todo,
}

/// Provenance of a `Task`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TaskSource {
    Local,
    Calendar {
        provider: String,
        item_kind: CalendarItemKind,
        remote_id: String,
        remote_version: i64,
        #[serde(default)]
        remote_priority: Option<u8>,
        #[serde(default)]
        remote_category: Option<String>,
        #[serde(default)]
        remote_list_slug: Option<String>,
    },
}

/// Local queue for non-calendar tasks.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TaskQueue {
    #[default]
    Today,
    Tomorrow,
    Someday,
    Folder { name: String },
}

/// Lifecycle state of a `Task`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Open,
    Completed,
    Dismissed,
}

/// Automatic placement rule driven by `Task::is_important`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskPlacement {
    /// Appears directly as a Home button; tracks time independently as `IntervalTarget::Task(id)`.
    Home,
    /// Grouped into built-in `SmallTasks` container; time is tracked under `IntervalTarget::SmallTasks`.
    SmallTasks,
}

/// Concrete one-off or calendar-synced task, peer to `Goal` with independent tracking.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Task {
    pub id: TaskId,
    pub title: String,
    pub notes: String,
    pub source: TaskSource,
    pub is_important: bool,
    /// When `Some`, pins/unpins importance manually so calendar sync won't override it.
    pub importance_override: Option<bool>,
    pub start_at_ms: Option<i64>,
    pub end_at_ms: Option<i64>,
    pub due_date: Option<String>,
    pub due_at_ms: Option<i64>,
    pub all_day: bool,
    pub queue: TaskQueue,
    pub status: TaskStatus,
    pub paused_snapshot: Option<PausedSnapshot>,
    pub shortcut_id: Option<ShortcutId>,
    pub repeating_id: Option<RepeatingId>,
    pub occurrence_date: Option<String>,
    pub completed_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

impl Task {
    pub fn placement(&self) -> TaskPlacement {
        if self.is_important {
            TaskPlacement::Home
        } else {
            TaskPlacement::SmallTasks
        }
    }
}

/// Read-only calendar marker (e.g., public holidays mirrored from `google_readonly`).
/// Displayed for awareness only; never becomes an executable `Task`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CalendarMarker {
    pub id: CalendarMarkerId,
    pub provider: String,
    pub remote_id: String,
    pub title: String,
    pub start_at_ms: Option<i64>,
    pub end_at_ms: Option<i64>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub all_day: bool,
    pub category: String,
    pub updated_at_ms: i64,
}

/// Standalone checklist that can optionally reset at logical day start or be pinned on Home.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checklist {
    pub id: ChecklistId,
    pub name: String,
    pub symbol: String,
    pub reset_at_day_start: bool,
    pub on_home: bool,
    pub sort_order: i32,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Item within a checklist, supporting nested sub-checklists and attached shortcuts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecklistItem {
    pub id: ChecklistItemId,
    pub checklist_id: ChecklistId,
    pub title: String,
    pub checked: bool,
    pub sort_order: i32,
    pub sub_checklist_id: Option<ChecklistId>,
    pub shortcut_id: Option<ShortcutId>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MonthDay {
    pub month: u8,
    pub day: u8,
}

/// Local repeating task rule.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RepeatingRule {
    EveryNDays {
        interval_days: u32,
        anchor_date: String,
    },
    DaysOfWeek {
        days: Vec<Weekday>,
    },
    DaysOfMonth {
        days: Vec<u8>,
        /// When `true`, also matches the last calendar day of every month (28/29/30/31).
        #[serde(default)]
        last_day: bool,
    },
    DaysOfYear {
        dates: Vec<MonthDay>,
    },
}

/// Local repeating task definition materialized into `TODAY` when due.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repeating {
    pub id: RepeatingId,
    pub title: String,
    pub notes: String,
    pub is_important: bool,
    pub rule: RepeatingRule,
    pub shortcut_id: Option<ShortcutId>,
    pub enabled: bool,
    pub last_materialized_date: Option<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// External app / URI shortcut, shown on Home or attached to a ChecklistItem / Task.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shortcut {
    pub id: ShortcutId,
    pub name: String,
    pub uri: String,
    pub symbol: String,
    pub color: String,
    pub on_home: bool,
    pub sort_order: i32,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Lightweight note folder, optionally pinned to Home.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteFolder {
    pub id: NoteFolderId,
    pub name: String,
    pub symbol: String,
    pub on_home: bool,
    pub sort_order: i32,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Lightweight note inside an optional folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Note {
    pub id: NoteId,
    pub folder_id: Option<NoteFolderId>,
    pub title: String,
    pub content: String,
    pub pinned: bool,
    pub sort_order: i32,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// Default timer strategy for tasks without an `end_at_ms` (or for `SmallTasks`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DefaultTaskTimer {
    #[default]
    Stopwatch,
    FixedTimer { seconds: u64 },
}

fn default_quick_task_queue() -> TaskQueue {
    TaskQueue::Tomorrow
}

/// Global settings stored in the `kv` table.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    pub day_start_offset_seconds: i64,
    pub timezone: String,
    pub default_task_timer: DefaultTaskTimer,
    pub default_small_tasks_timer: DefaultTaskTimer,
    pub default_break_secs: u64,
    /// Minimum `aumn-cal` priority (`0..=3`, where `2` is normal and `3` is high) treated as important.
    pub calendar_importance_threshold: u8,
    pub zen_mode: bool,
    /// Optional daily goal target (seconds) for the built-in `SmallTasks` container (e.g. 1800s = 30m).
    #[serde(default)]
    pub small_tasks_daily_goal_secs: Option<u64>,
    /// Optional checklist displayed inline on Home whenever `FreeTime` is active.
    #[serde(default)]
    pub free_time_checklist_id: Option<ChecklistId>,
    /// Default queue for the quick brain-dump capture bar (`Tomorrow` by default, timeto.me style).
    #[serde(default = "default_quick_task_queue")]
    pub default_quick_task_queue: TaskQueue,
    /// When `true`, folds goals whose `DaysOfWeek` schedule does not include today.
    #[serde(default)]
    pub hide_inactive_goals: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            day_start_offset_seconds: 0,
            timezone: "UTC".to_owned(),
            default_task_timer: DefaultTaskTimer::Stopwatch,
            default_small_tasks_timer: DefaultTaskTimer::Stopwatch,
            default_break_secs: 300,
            calendar_importance_threshold: 3,
            zen_mode: false,
            small_tasks_daily_goal_secs: None,
            free_time_checklist_id: None,
            default_quick_task_queue: default_quick_task_queue(),
            hide_inactive_goals: false,
        }
    }
}
