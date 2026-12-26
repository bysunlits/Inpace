use crate::{
    db,
    error::Result,
    store::{checklists, goals, intervals, notes, repeatings, settings, shortcuts, tasks},
};
use inpace_core::{
    api::{
        ActiveIntervalView, BuiltinContainersView, SnapshotResponse, StatsResponse,
        TargetStatsEntry, TimelineResponse,
    },
    model::{TaskPlacement, TaskQueue, TaskSource, TaskStatus},
    rules, time, timer,
};
use rusqlite::Connection;

/// Builds the full authoritative live snapshot for thin clients.
pub fn build_snapshot(conn: &Connection, now_ms: i64) -> Result<SnapshotResponse> {
    let state_version = db::read_state_version(conn)?;
    let cfg = settings::load_settings(conn)?;
    let tz = time::parse_timezone(&cfg.timezone)?;
    let logical_day = time::logical_date(now_ms, &tz, cfg.day_start_offset_seconds)?;
    let (day_start_ms, day_end_ms) =
        time::logical_day_bounds(logical_day, &tz, cfg.day_start_offset_seconds)?;

    let active_interval = intervals::get_active(conn)?;
    let projected = timer::project_timer(
        active_interval.time_ms,
        now_ms,
        &active_interval.timer_state,
    );
    let active = ActiveIntervalView {
        interval: active_interval,
        projected,
    };

    let day_spans = intervals::spans_in_range(conn, day_start_ms, day_end_ms, now_ms)?;
    let day_usage = rules::aggregate_usage(&day_spans, day_start_ms, day_end_ms);
    let lifetime_tasks = intervals::task_lifetime_tracked_secs(conn, now_ms)?;

    let day_key = logical_day.to_string();
    let small_tasks_secs_today = (day_usage.small_tasks.duration_ms.max(0) / 1000) as u64;
    let small_tasks_manual_override = goals::get_builtin_override(conn, "small_tasks", &day_key)?;
    let small_tasks_completed = small_tasks_manual_override
        .unwrap_or_else(|| cfg.small_tasks_daily_goal_secs.is_some_and(|t| small_tasks_secs_today >= t));

    let builtin = BuiltinContainersView {
        free_time_secs_today: (day_usage.free_time.duration_ms.max(0) / 1000) as u64,
        small_tasks_secs_today,
        break_secs_today: (day_usage.break_time.duration_ms.max(0) / 1000) as u64,
        small_tasks_target_secs: cfg.small_tasks_daily_goal_secs,
        small_tasks_manual_override,
        small_tasks_completed,
    };

    let goal_views = goals::list_views(conn, now_ms)?;
    let all_tasks = tasks::list_all(conn)?;
    let mut home_tasks = Vec::new();
    let mut small_tasks = Vec::new();
    let mut other_tasks = Vec::new();

    for task in all_tasks {
        let view = tasks::build_task_view(conn, task, &day_usage.tasks, &lifetime_tasks);
        let is_active_today = if view.task.status != TaskStatus::Open {
            false
        } else {
            match view.task.source {
                TaskSource::Calendar { .. } => {
                    // Calendar tasks scheduled strictly in the future (e.g. next week) stay in `other_tasks`
                    // so Today's Home/SmallTasks stay focused while Calendar & All Tasks display every future date.
                    let scheduled = task_scheduled_date(&view.task, &tz);
                    scheduled.is_none_or(|d| d <= logical_day)
                }
                TaskSource::Local => matches!(view.task.queue, TaskQueue::Today),
            }
        };
        if is_active_today {
            match view.placement {
                TaskPlacement::Home => home_tasks.push(view),
                TaskPlacement::SmallTasks => small_tasks.push(view),
            }
        } else {
            other_tasks.push(view);
        }
    }

    Ok(SnapshotResponse {
        state_version,
        server_now_ms: now_ms,
        logical_date: day_key,
        day_start_ms,
        day_end_ms,
        active,
        builtin,
        goals: goal_views,
        home_tasks,
        small_tasks,
        other_tasks,
        calendar_markers: tasks::list_calendar_markers(conn)?,
        checklists: checklists::list_all_views(conn)?,
        repeatings: repeatings::list_all(conn)?,
        shortcuts: shortcuts::list_all(conn)?,
        note_folders: notes::list_folders(conn)?,
        notes: notes::list_notes(conn, None)?,
        settings: cfg,
    })
}

fn task_scheduled_date(
    task: &inpace_core::model::Task,
    tz: &jiff::tz::TimeZone,
) -> Option<jiff::civil::Date> {
    if let Some(start_ms) = task.start_at_ms
        && let Ok(d) = time::civil_date(start_ms, tz)
    {
        return Some(d);
    }
    if let Some(due_ms) = task.due_at_ms
        && let Ok(d) = time::civil_date(due_ms, tz)
    {
        return Some(d);
    }
    if let Some(due_date) = &task.due_date
        && let Ok(d) = time::parse_date(due_date)
    {
        return Some(d);
    }
    None
}

pub fn build_timeline(
    conn: &Connection,
    from_ms: Option<i64>,
    to_ms: Option<i64>,
    all: bool,
    now_ms: i64,
) -> Result<TimelineResponse> {
    let state_version = db::read_state_version(conn)?;
    let (from, to) = resolve_range(conn, from_ms, to_ms, all, now_ms)?;
    let spans = intervals::spans_in_range(conn, from, to, now_ms)?;
    Ok(TimelineResponse {
        state_version,
        server_now_ms: now_ms,
        from_ms: from,
        to_ms: to,
        spans,
    })
}

pub fn build_stats(
    conn: &Connection,
    from_ms: Option<i64>,
    to_ms: Option<i64>,
    all: bool,
    now_ms: i64,
) -> Result<StatsResponse> {
    use inpace_core::{api::NoteStatsEntry, model::IntervalTarget};
    use std::collections::HashMap;

    let state_version = db::read_state_version(conn)?;
    let (from, to) = resolve_range(conn, from_ms, to_ms, all, now_ms)?;
    let spans = intervals::spans_in_range(conn, from, to, now_ms)?;
    let usage = rules::aggregate_usage(&spans, from, to);

    // Aggregate per-note breakdown for each target (useful for Work sub-tasks & SmallTasks errands).
    let mut note_acc: HashMap<(String, Option<String>), HashMap<String, (i64, u32)>> = HashMap::new();
    for sp in &spans {
        let trimmed = sp.interval.note.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = match &sp.interval.target {
            IntervalTarget::Goal { goal_id } => ("goal".to_owned(), Some(goal_id.0.clone())),
            IntervalTarget::Task { task_id } => ("task".to_owned(), Some(task_id.0.clone())),
            IntervalTarget::SmallTasks => ("small_tasks".to_owned(), None),
            IntervalTarget::FreeTime => ("free_time".to_owned(), None),
            IntervalTarget::Break { .. } => ("break".to_owned(), None),
        };
        let entry = note_acc
            .entry(key)
            .or_default()
            .entry(trimmed.to_owned())
            .or_insert((0, 0));
        entry.0 = entry.0.saturating_add(sp.duration_ms);
        entry.1 = entry.1.saturating_add(1);
    }

    let collect_notes =
        |kind: &str, id: Option<&str>, map: &HashMap<(String, Option<String>), HashMap<String, (i64, u32)>>| -> Vec<NoteStatsEntry> {
            let Some(by_note) = map.get(&(kind.to_owned(), id.map(str::to_owned))) else {
                return Vec::new();
            };
            let mut list: Vec<NoteStatsEntry> = by_note
                .iter()
                .map(|(note, (dur_ms, count))| NoteStatsEntry {
                    note: note.clone(),
                    duration_secs: ((*dur_ms).max(0) / 1000) as u64,
                    count: *count,
                })
                .collect();
            list.sort_by(|a, b| b.duration_secs.cmp(&a.duration_secs).then_with(|| a.note.cmp(&b.note)));
            list.truncate(30);
            list
        };

    let mut entries = Vec::new();
    let mut total_tracked_secs = 0u64;

    for (goal_id, u) in usage.goals {
        let secs = (u.duration_ms.max(0) / 1000) as u64;
        total_tracked_secs = total_tracked_secs.saturating_add(secs);
        let notes = collect_notes("goal", Some(&goal_id.0), &note_acc);
        entries.push(TargetStatsEntry {
            target_kind: "goal".to_owned(),
            target_id: Some(goal_id.0),
            duration_secs: secs,
            launch_count: u.launch_count,
            notes,
        });
    }
    for (task_id, u) in usage.tasks {
        let secs = (u.duration_ms.max(0) / 1000) as u64;
        total_tracked_secs = total_tracked_secs.saturating_add(secs);
        let notes = collect_notes("task", Some(&task_id.0), &note_acc);
        entries.push(TargetStatsEntry {
            target_kind: "task".to_owned(),
            target_id: Some(task_id.0),
            duration_secs: secs,
            launch_count: u.launch_count,
            notes,
        });
    }
    if usage.small_tasks.duration_ms > 0 || usage.small_tasks.launch_count > 0 {
        let secs = (usage.small_tasks.duration_ms.max(0) / 1000) as u64;
        total_tracked_secs = total_tracked_secs.saturating_add(secs);
        let notes = collect_notes("small_tasks", None, &note_acc);
        entries.push(TargetStatsEntry {
            target_kind: "small_tasks".to_owned(),
            target_id: None,
            duration_secs: secs,
            launch_count: usage.small_tasks.launch_count,
            notes,
        });
    }
    if usage.free_time.duration_ms > 0 || usage.free_time.launch_count > 0 {
        let secs = (usage.free_time.duration_ms.max(0) / 1000) as u64;
        total_tracked_secs = total_tracked_secs.saturating_add(secs);
        let notes = collect_notes("free_time", None, &note_acc);
        entries.push(TargetStatsEntry {
            target_kind: "free_time".to_owned(),
            target_id: None,
            duration_secs: secs,
            launch_count: usage.free_time.launch_count,
            notes,
        });
    }
    if usage.break_time.duration_ms > 0 || usage.break_time.launch_count > 0 {
        let secs = (usage.break_time.duration_ms.max(0) / 1000) as u64;
        total_tracked_secs = total_tracked_secs.saturating_add(secs);
        let notes = collect_notes("break", None, &note_acc);
        entries.push(TargetStatsEntry {
            target_kind: "break".to_owned(),
            target_id: None,
            duration_secs: secs,
            launch_count: usage.break_time.launch_count,
            notes,
        });
    }

    entries.sort_by(|a, b| {
        b.duration_secs
            .cmp(&a.duration_secs)
            .then_with(|| a.target_kind.cmp(&b.target_kind))
            .then_with(|| a.target_id.cmp(&b.target_id))
    });

    Ok(StatsResponse {
        state_version,
        server_now_ms: now_ms,
        from_ms: from,
        to_ms: to,
        total_tracked_secs,
        entries,
    })
}

fn resolve_range(
    conn: &Connection,
    from_ms: Option<i64>,
    to_ms: Option<i64>,
    all: bool,
    now_ms: i64,
) -> Result<(i64, i64)> {
    if all {
        if from_ms.is_some() || to_ms.is_some() {
            return Err(crate::error::Error::invalid(
                "all=true cannot be combined with from_ms or to_ms",
            ));
        }
        let earliest = intervals::earliest_time_ms(conn)?;
        let from = earliest.unwrap_or_else(|| now_ms.saturating_sub(1));
        let to = now_ms.max(from.saturating_add(1));
        return Ok((from, to));
    }

    match (from_ms, to_ms) {
        (Some(from), Some(to)) => {
            if to <= from {
                return Err(crate::error::Error::invalid("to_ms must be > from_ms"));
            }
            Ok((from, to))
        }
        (None, None) => {
            let cfg = settings::load_settings(conn)?;
            let tz = time::parse_timezone(&cfg.timezone)?;
            let logical_day = time::logical_date(now_ms, &tz, cfg.day_start_offset_seconds)?;
            Ok(time::logical_day_bounds(
                logical_day,
                &tz,
                cfg.day_start_offset_seconds,
            )?)
        }
        _ => Err(crate::error::Error::invalid(
            "from_ms and to_ms must be supplied together",
        )),
    }
}
