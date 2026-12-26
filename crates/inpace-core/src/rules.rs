use crate::{
    ids::{ChecklistId, GoalId, TaskId},
    model::{
        ChecklistItem, Goal, GoalType, Interval, IntervalTarget, Period, RepeatingRule, TimerType,
    },
    time::{self, SECONDS_PER_DAY, TimeError, Weekday},
};
use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ValidationError {
    #[error("{0}")]
    Invalid(String),
    #[error(transparent)]
    Time(#[from] TimeError),
}

/// Derived interval slice with explicit `[start_ms, end_ms)` clamped to a query window.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntervalSpan {
    pub interval: Interval,
    pub start_ms: i64,
    pub end_ms: i64,
    pub duration_ms: i64,
}

/// Slices a chronologically sorted list of cutpoints (which should include the latest
/// cutpoint strictly before `from_ms`, if one exists) against `[from_ms, to_ms)`,
/// capping the open tail at `now_ms`.
pub fn slice_intervals_in_range(
    sorted_intervals: &[Interval],
    from_ms: i64,
    to_ms: i64,
    now_ms: i64,
) -> Vec<IntervalSpan> {
    if to_ms <= from_ms || sorted_intervals.is_empty() {
        return Vec::new();
    }
    let effective_to = to_ms.min(now_ms.max(from_ms));
    let mut out = Vec::new();
    for (idx, interval) in sorted_intervals.iter().enumerate() {
        let raw_start = interval.time_ms;
        let raw_end = sorted_intervals
            .get(idx + 1)
            .map(|next| next.time_ms)
            .unwrap_or(now_ms);
        let clamped_start = raw_start.max(from_ms);
        let clamped_end = raw_end.min(effective_to);
        let started_in_window = raw_start >= from_ms && raw_start < to_ms;
        if clamped_end > clamped_start {
            out.push(IntervalSpan {
                interval: interval.clone(),
                start_ms: clamped_start,
                end_ms: clamped_end,
                duration_ms: clamped_end - clamped_start,
            });
        } else if started_in_window && idx + 1 == sorted_intervals.len() && raw_start <= now_ms {
            // Preserve a freshly started active cutpoint with 0ms elapsed so counter goals
            // and timeline views reflect it immediately.
            out.push(IntervalSpan {
                interval: interval.clone(),
                start_ms: clamped_start,
                end_ms: clamped_start,
                duration_ms: 0,
            });
        }
    }
    out
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TargetUsage {
    pub duration_ms: i64,
    pub launch_count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RangeUsageSummary {
    pub goals: HashMap<GoalId, TargetUsage>,
    pub tasks: HashMap<TaskId, TargetUsage>,
    pub small_tasks: TargetUsage,
    pub free_time: TargetUsage,
    pub break_time: TargetUsage,
}

/// Aggregates duration and launch counts across targets for spans inside `[from_ms, to_ms)`.
/// A cutpoint contributes to `launch_count` when its own `interval.time_ms` falls within `[from_ms, to_ms)`.
pub fn aggregate_usage(spans: &[IntervalSpan], from_ms: i64, to_ms: i64) -> RangeUsageSummary {
    let mut summary = RangeUsageSummary::default();
    for span in spans {
        let launched = span.interval.time_ms >= from_ms && span.interval.time_ms < to_ms;
        let bump = |entry: &mut TargetUsage| {
            entry.duration_ms = entry.duration_ms.saturating_add(span.duration_ms);
            if launched {
                entry.launch_count = entry.launch_count.saturating_add(1);
            }
        };
        match &span.interval.target {
            IntervalTarget::Goal { goal_id } => {
                bump(summary.goals.entry(goal_id.clone()).or_default());
            }
            IntervalTarget::Task { task_id } => {
                bump(summary.tasks.entry(task_id.clone()).or_default());
            }
            IntervalTarget::SmallTasks => bump(&mut summary.small_tasks),
            IntervalTarget::FreeTime => bump(&mut summary.free_time),
            IntervalTarget::Break { .. } => bump(&mut summary.break_time),
        }
    }
    summary
}

/// Computed progress and completion state for a `Goal` in its active period.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GoalProgress {
    pub goal_id: GoalId,
    pub period_key: String,
    pub active_today: bool,
    pub direct_secs: u64,
    pub total_secs: u64,
    pub launch_count: u32,
    /// Effective counter value for `GoalType::Counter` (manual increments or `launch_count + delta`).
    #[serde(default)]
    pub counter_value: u32,
    pub target_secs: Option<u64>,
    pub target_count: Option<u32>,
    pub checklist_checked: Option<u32>,
    pub checklist_total: Option<u32>,
    pub manual_override: Option<bool>,
    pub completed: bool,
}

/// Builds a map from each goal to `[self, ...descendants]` safely (cycle-guarded).
pub fn goal_subtrees(goals: &[Goal]) -> HashMap<GoalId, Vec<GoalId>> {
    let mut children: HashMap<&GoalId, Vec<&GoalId>> = HashMap::new();
    for g in goals {
        if let Some(pid) = &g.parent_id {
            children.entry(pid).or_default().push(&g.id);
        }
    }
    let mut result = HashMap::with_capacity(goals.len());
    for g in goals {
        let mut visited = HashSet::new();
        let mut stack = vec![&g.id];
        let mut subtree = Vec::new();
        while let Some(cur) = stack.pop() {
            if visited.insert(cur) {
                subtree.push(cur.clone());
                if let Some(kids) = children.get(cur) {
                    for kid in kids {
                        stack.push(kid);
                    }
                }
            }
        }
        result.insert(g.id.clone(), subtree);
    }
    result
}

/// Evaluates whether `goal` is completed in its current period, factoring in:
/// - manual override (`Some(true/false)`)
/// - `GoalType::None` (always completed)
/// - `GoalType::Timer { seconds }` (accumulated period seconds across subtree >= seconds)
/// - `GoalType::Counter { count, manual }` (when `manual=true`, uses `counter_delta.max(0)`; otherwise `launch_count + counter_delta`)
/// - `GoalType::Checklist` (linked checklist has >= 1 item and all items checked)
#[allow(clippy::too_many_arguments)]
pub fn evaluate_goal_progress(
    goal: &Goal,
    logical_day: Date,
    period_key: String,
    subtree_ids: &[GoalId],
    usage_by_goal: &HashMap<GoalId, TargetUsage>,
    checklist_items: Option<&[ChecklistItem]>,
    manual_override: Option<bool>,
    counter_delta: i32,
) -> GoalProgress {
    let active_today = match &goal.period {
        Period::DaysOfWeek { days } => days.contains(&Weekday::from_jiff(logical_day.weekday())),
        Period::Weekly => true,
    };

    let direct_usage = usage_by_goal.get(&goal.id).cloned().unwrap_or_default();
    let mut total_ms: i64 = 0;
    let mut total_launches: u32 = 0;
    for id in subtree_ids {
        if let Some(u) = usage_by_goal.get(id) {
            total_ms = total_ms.saturating_add(u.duration_ms);
            total_launches = total_launches.saturating_add(u.launch_count);
        }
    }
    let direct_secs = (direct_usage.duration_ms.max(0) / 1000) as u64;
    let total_secs = (total_ms.max(0) / 1000) as u64;

    let mut target_secs = None;
    let mut target_count = None;
    let mut checklist_checked = None;
    let mut checklist_total = None;
    let mut counter_value = total_launches;

    let computed_completed = match &goal.goal_type {
        None => true,
        Some(GoalType::Timer { seconds }) => {
            target_secs = Some(*seconds);
            total_secs >= *seconds
        }
        Some(GoalType::Counter { count, manual }) => {
            target_count = Some(*count);
            counter_value = if *manual {
                counter_delta.max(0) as u32
            } else {
                (i64::from(total_launches) + i64::from(counter_delta)).max(0) as u32
            };
            counter_value >= *count
        }
        Some(GoalType::Checklist) => {
            let items = checklist_items.unwrap_or(&[]);
            let total = items.len() as u32;
            let checked = items.iter().filter(|i| i.checked).count() as u32;
            checklist_checked = Some(checked);
            checklist_total = Some(total);
            total > 0 && checked == total
        }
    };

    let completed = manual_override.unwrap_or(computed_completed);

    GoalProgress {
        goal_id: goal.id.clone(),
        period_key,
        active_today,
        direct_secs,
        total_secs,
        launch_count: total_launches,
        counter_value,
        target_secs,
        target_count,
        checklist_checked,
        checklist_total,
        manual_override,
        completed,
    }
}

/// Computes effective `is_important` for a calendar-synced task.
/// Manual override in Inpace always wins over remote priority threshold.
pub fn derive_calendar_task_importance(
    remote_priority: Option<u8>,
    threshold: u8,
    importance_override: Option<bool>,
) -> bool {
    if let Some(pinned) = importance_override {
        return pinned;
    }
    remote_priority.unwrap_or(0) >= threshold
}

/// Checks whether a `RepeatingRule` matches `logical_date`.
pub fn repeating_matches_date(rule: &RepeatingRule, date: Date) -> Result<bool, TimeError> {
    match rule {
        RepeatingRule::EveryNDays {
            interval_days,
            anchor_date,
        } => {
            if *interval_days == 0 {
                return Ok(false);
            }
            let anchor = time::parse_date(anchor_date)?;
            if date < anchor {
                return Ok(false);
            }
            let diff_days = anchor.until(date).map_err(|e| TimeError::Calculation(e.to_string()))?.get_days();
            Ok((diff_days as u32).is_multiple_of(*interval_days))
        }
        RepeatingRule::DaysOfWeek { days } => {
            Ok(days.contains(&Weekday::from_jiff(date.weekday())))
        }
        RepeatingRule::DaysOfMonth { days, last_day } => {
            Ok(days.contains(&(date.day() as u8)) || (*last_day && date.day() == date.days_in_month()))
        }
        RepeatingRule::DaysOfYear { dates } => {
            let month = date.month() as u8;
            let day = date.day() as u8;
            Ok(dates.iter().any(|md| md.month == month && md.day == day))
        }
    }
}

/// Validates a `TimerType` configuration.
pub fn validate_timer_type(timer_type: &TimerType) -> Result<(), ValidationError> {
    match *timer_type {
        TimerType::FixedTimer { seconds: 0 } => Err(ValidationError::Invalid(
            "fixed_timer seconds must be greater than 0".into(),
        )),
        TimerType::Daytime { seconds_of_day } if i64::from(seconds_of_day) >= SECONDS_PER_DAY => {
            Err(ValidationError::Time(TimeError::InvalidSecondsOfDay(
                seconds_of_day,
            )))
        }
        _ => Ok(()),
    }
}

/// Validates a `RepeatingRule`.
pub fn validate_repeating_rule(rule: &RepeatingRule) -> Result<(), ValidationError> {
    match rule {
        RepeatingRule::EveryNDays {
            interval_days,
            anchor_date,
        } => {
            if *interval_days == 0 {
                return Err(ValidationError::Invalid(
                    "every_n_days interval_days must be >= 1".into(),
                ));
            }
            time::parse_date(anchor_date)?;
        }
        RepeatingRule::DaysOfWeek { days } => {
            if days.is_empty() {
                return Err(ValidationError::Invalid(
                    "days_of_week must contain at least one weekday".into(),
                ));
            }
        }
        RepeatingRule::DaysOfMonth { days, last_day } => {
            if (days.is_empty() && !*last_day) || days.iter().any(|&d| !(1..=31).contains(&d)) {
                return Err(ValidationError::Invalid(
                    "days_of_month must contain valid day numbers 1..=31 or last_day=true".into(),
                ));
            }
        }
        RepeatingRule::DaysOfYear { dates } => {
            if dates.is_empty()
                || dates
                    .iter()
                    .any(|md| !(1..=12).contains(&md.month) || !(1..=31).contains(&md.day))
            {
                return Err(ValidationError::Invalid(
                    "days_of_year must contain valid month (1..=12) and day (1..=31)".into(),
                ));
            }
        }
    }
    Ok(())
}

/// Detects whether setting `goal_id`'s parent to `new_parent_id` would introduce a cycle.
pub fn would_create_goal_cycle(
    goal_id: &GoalId,
    new_parent_id: &GoalId,
    parent_map: &HashMap<GoalId, Option<GoalId>>,
) -> bool {
    if goal_id == new_parent_id {
        return true;
    }
    let mut cur = Some(new_parent_id.clone());
    let mut visited = HashSet::new();
    while let Some(id) = cur {
        if &id == goal_id {
            return true;
        }
        if !visited.insert(id.clone()) {
            return true;
        }
        cur = parent_map.get(&id).cloned().flatten();
    }
    false
}

/// Detects whether linking `checklist_id` -> `sub_checklist_id` introduces a nested checklist cycle.
pub fn would_create_checklist_cycle(
    checklist_id: &ChecklistId,
    sub_checklist_id: &ChecklistId,
    edges: &HashMap<ChecklistId, Vec<ChecklistId>>,
) -> bool {
    if checklist_id == sub_checklist_id {
        return true;
    }
    let mut stack = vec![sub_checklist_id.clone()];
    let mut visited = HashSet::new();
    while let Some(cur) = stack.pop() {
        if &cur == checklist_id {
            return true;
        }
        if visited.insert(cur.clone())
            && let Some(nexts) = edges.get(&cur)
        {
            stack.extend(nexts.iter().cloned());
        }
    }
    false
}
