use crate::{
    db,
    error::{Error, Result},
    store::{goals, settings, tasks},
};
use inpace_core::{
    api::{
        ActiveIntervalView, BreakRequest, ResumeRequest, SwitchRequest, SwitchTarget,
        UpdateIntervalNoteRequest,
    },
    ids::{IntervalId, TaskId},
    model::{Interval, IntervalTarget, PausedSnapshot, PausedTarget, Period, TimerState},
    rules::{self, IntervalSpan},
    time, timer,
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use std::collections::HashMap;

fn target_columns(target: &IntervalTarget) -> (&'static str, Option<&str>) {
    match target {
        IntervalTarget::Goal { goal_id } => ("goal", Some(goal_id.as_str())),
        IntervalTarget::Task { task_id } => ("task", Some(task_id.as_str())),
        IntervalTarget::SmallTasks => ("small_tasks", None),
        IntervalTarget::FreeTime => ("free_time", None),
        IntervalTarget::Break { .. } => ("break", None),
    }
}

fn row_to_interval(row: &Row<'_>) -> rusqlite::Result<Interval> {
    let target_json: String = row.get("target_json")?;
    let timer_state_json: String = row.get("timer_state_json")?;
    let target: IntervalTarget = serde_json::from_str(&target_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let timer_state: TimerState = serde_json::from_str(&timer_state_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Interval {
        id: IntervalId(row.get("id")?),
        time_ms: row.get("time_ms")?,
        target,
        timer_state,
        note: row.get("note")?,
        updated_by: row.get("updated_by")?,
    })
}

pub fn get_active(conn: &Connection) -> Result<Interval> {
    conn.prepare_cached("SELECT * FROM intervals ORDER BY time_ms DESC LIMIT 1")?
        .query_row([], row_to_interval)
        .optional()?
        .ok_or_else(|| Error::Internal(anyhow::anyhow!("global timeflow is unexpectedly empty")))
}

pub fn get_by_id(conn: &Connection, id: &IntervalId) -> Result<Interval> {
    conn.prepare_cached("SELECT * FROM intervals WHERE id = ?1")?
        .query_row([id.as_str()], row_to_interval)
        .optional()?
        .ok_or(Error::NotFound("interval"))
}

pub fn list_all(conn: &Connection) -> Result<Vec<Interval>> {
    let mut stmt = conn.prepare_cached("SELECT * FROM intervals ORDER BY time_ms ASC")?;
    let rows = stmt.query_map([], row_to_interval)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn earliest_time_ms(conn: &Connection) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached("SELECT MIN(time_ms) FROM intervals")?
        .query_row([], |row| row.get::<_, Option<i64>>(0))?)
}

/// Fetches all cutpoints needed to slice `[from_ms, to_ms)`:
/// the latest cutpoint strictly before `from_ms` (if any) plus all cutpoints in `[from_ms, to_ms)`.
pub fn list_for_range(conn: &Connection, from_ms: i64, to_ms: i64) -> Result<Vec<Interval>> {
    let prior = conn
        .prepare_cached(
            "SELECT * FROM intervals WHERE time_ms < ?1 ORDER BY time_ms DESC LIMIT 1",
        )?
        .query_row([from_ms], row_to_interval)
        .optional()?;

    let mut stmt = conn.prepare_cached(
        "SELECT * FROM intervals WHERE time_ms >= ?1 AND time_ms < ?2 ORDER BY time_ms ASC",
    )?;
    let rows = stmt.query_map(params![from_ms, to_ms], row_to_interval)?;

    let mut out = Vec::new();
    if let Some(p) = prior {
        out.push(p);
    }
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn spans_in_range(
    conn: &Connection,
    from_ms: i64,
    to_ms: i64,
    now_ms: i64,
) -> Result<Vec<IntervalSpan>> {
    let intervals = list_for_range(conn, from_ms, to_ms)?;
    Ok(rules::slice_intervals_in_range(&intervals, from_ms, to_ms, now_ms))
}

/// Derives total lifetime tracked seconds for every `Task` from the continuous interval stream
/// using SQLite window function `LEAD(time_ms)` (never storing `end_time`).
pub fn task_lifetime_tracked_secs(conn: &Connection, now_ms: i64) -> Result<HashMap<TaskId, u64>> {
    let mut stmt = conn.prepare_cached(
        "WITH spans AS (
             SELECT target_kind, target_id, time_ms,
                    COALESCE(LEAD(time_ms) OVER (ORDER BY time_ms ASC), ?1) AS end_ms
             FROM intervals
         )
         SELECT target_id, SUM(CASE WHEN end_ms > time_ms THEN end_ms - time_ms ELSE 0 END) AS total_ms
         FROM spans
         WHERE target_kind = 'task' AND target_id IS NOT NULL
         GROUP BY target_id",
    )?;
    let rows = stmt.query_map([now_ms], |row| {
        let id: String = row.get(0)?;
        let total_ms: i64 = row.get(1)?;
        Ok((TaskId(id), (total_ms.max(0) / 1000) as u64))
    })?;
    let mut out = HashMap::new();
    for row in rows {
        let (id, secs) = row?;
        out.insert(id, secs);
    }
    Ok(out)
}

pub fn insert_cutpoint(
    tx: &Transaction<'_>,
    now_ms: i64,
    target: IntervalTarget,
    timer_state: TimerState,
    note: String,
    updated_by: &str,
) -> Result<Interval> {
    let active = get_active(tx)?;
    // Strictly monotonic cutpoint timestamps preserve unambiguous derived end times.
    let cut_ms = now_ms.max(active.time_ms + 1);
    let interval = Interval {
        id: IntervalId::new(),
        time_ms: cut_ms,
        target,
        timer_state,
        note,
        updated_by: updated_by.to_owned(),
    };
    let (target_kind, target_id) = target_columns(&interval.target);
    tx.execute(
        "INSERT INTO intervals (id, time_ms, target_kind, target_id, target_json, timer_state_json, note, updated_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            interval.id.as_str(),
            interval.time_ms,
            target_kind,
            target_id,
            serde_json::to_string(&interval.target)?,
            serde_json::to_string(&interval.timer_state)?,
            interval.note,
            interval.updated_by,
        ],
    )?;
    Ok(interval)
}

pub fn switch(
    tx: &Transaction<'_>,
    req: &SwitchRequest,
    now_ms: i64,
    actor: &str,
) -> Result<ActiveIntervalView> {
    db::check_expected_state_version(tx, req.expected_state_version)?;
    let cfg = settings::load_settings(tx)?;
    let tz = time::parse_timezone(&cfg.timezone)?;
    let logical_day = time::logical_date(now_ms, &tz, cfg.day_start_offset_seconds)?;
    let (day_start, day_end) =
        time::logical_day_bounds(logical_day, &tz, cfg.day_start_offset_seconds)?;

    let (target, timer_state) = match &req.target {
        SwitchTarget::Goal { goal_id } => {
            let goal = goals::get(tx, goal_id)?;
            let all_goals = goals::list_all(tx)?;
            let subtrees = rules::goal_subtrees(&all_goals);
            let subtree = subtrees
                .get(goal_id)
                .cloned()
                .unwrap_or_else(|| vec![goal_id.clone()]);

            let day_spans = spans_in_range(tx, day_start, day_end, now_ms)?;
            let day_usage = rules::aggregate_usage(&day_spans, day_start, day_end);
            let today_secs = subtree_duration_secs(&subtree, &day_usage.goals);

            let period_secs = match goal.period {
                Period::DaysOfWeek { .. } => today_secs,
                Period::Weekly => {
                    let (_, week_start, week_end) =
                        time::logical_week_bounds(logical_day, &tz, cfg.day_start_offset_seconds)?;
                    let week_spans = spans_in_range(tx, week_start, week_end, now_ms)?;
                    let week_usage = rules::aggregate_usage(&week_spans, week_start, week_end);
                    subtree_duration_secs(&subtree, &week_usage.goals)
                }
            };

            let ts = timer::resolve_goal_timer(
                &goal,
                period_secs,
                today_secs,
                now_ms,
                logical_day,
                &tz,
                &cfg,
                req.duration_secs,
                req.timer_state.clone(),
            )?;
            (
                IntervalTarget::Goal {
                    goal_id: goal_id.clone(),
                },
                ts,
            )
        }
        SwitchTarget::Task { task_id } => {
            let task = tasks::get(tx, task_id)?;
            if task.status != inpace_core::model::TaskStatus::Open {
                return Err(Error::conflict(format!(
                    "cannot start a {:?} task",
                    task.status
                )));
            }
            let ts = timer::resolve_task_timer(
                &task,
                now_ms,
                &cfg,
                req.duration_secs,
                req.timer_state.clone(),
                req.resume_paused,
            );
            if task.paused_snapshot.is_some() {
                tasks::set_paused_snapshot(tx, task_id, None, now_ms)?;
            }
            (
                IntervalTarget::Task {
                    task_id: task_id.clone(),
                },
                ts,
            )
        }
        SwitchTarget::SmallTasks => {
            let ts = timer::resolve_small_tasks_timer(
                &cfg,
                req.duration_secs,
                req.timer_state.clone(),
            );
            (IntervalTarget::SmallTasks, ts)
        }
        SwitchTarget::FreeTime => {
            let ts = timer::resolve_free_time_timer(req.duration_secs, req.timer_state.clone());
            (IntervalTarget::FreeTime, ts)
        }
    };

    let interval = insert_cutpoint(
        tx,
        now_ms,
        target,
        timer_state,
        req.note.clone().unwrap_or_default(),
        actor,
    )?;
    let projected = timer::project_timer(interval.time_ms, now_ms, &interval.timer_state);
    Ok(ActiveIntervalView {
        interval,
        projected,
    })
}

pub fn start_break(
    tx: &Transaction<'_>,
    req: &BreakRequest,
    now_ms: i64,
    actor: &str,
) -> Result<ActiveIntervalView> {
    db::check_expected_state_version(tx, req.expected_state_version)?;
    let active = get_active(tx)?;
    let Some(paused_target) = active.target.as_paused_target() else {
        return Err(Error::conflict("already in a break interval"));
    };

    let cfg = settings::load_settings(tx)?;
    let cut_ms = now_ms.max(active.time_ms + 1);
    let frozen_timer = timer::snapshot_timer_at_pause(active.time_ms, cut_ms, &active.timer_state);

    let goal_pomodoro = match &paused_target {
        PausedTarget::Goal { goal_id } => goals::load(tx, goal_id)?.and_then(|g| g.pomodoro_secs),
        _ => None,
    };
    let break_secs = timer::resolve_break_duration(goal_pomodoro, &cfg, req.duration_secs);
    let snapshot = PausedSnapshot {
        target: paused_target.clone(),
        timer_state: frozen_timer,
        paused_at_ms: cut_ms,
        original_interval_id: active.id.clone(),
    };

    if let PausedTarget::Task { task_id } = &paused_target {
        tasks::set_paused_snapshot(tx, task_id, Some(&snapshot), cut_ms)?;
    }

    let interval = insert_cutpoint(
        tx,
        cut_ms,
        IntervalTarget::Break { paused: snapshot },
        TimerState::Timer {
            duration_secs: break_secs,
        },
        req.note.clone().unwrap_or_default(),
        actor,
    )?;
    let projected = timer::project_timer(interval.time_ms, now_ms, &interval.timer_state);
    Ok(ActiveIntervalView {
        interval,
        projected,
    })
}

pub fn resume_from_break(
    tx: &Transaction<'_>,
    req: &ResumeRequest,
    now_ms: i64,
    actor: &str,
) -> Result<ActiveIntervalView> {
    db::check_expected_state_version(tx, req.expected_state_version)?;
    let active = get_active(tx)?;
    let IntervalTarget::Break { paused } = active.target else {
        return Err(Error::conflict("current interval is not a break"));
    };

    if let PausedTarget::Task { task_id } = &paused.target {
        // Clear paused snapshot on the task if it still exists.
        if tasks::load(tx, task_id)?.is_some() {
            tasks::set_paused_snapshot(tx, task_id, None, now_ms)?;
        }
    }

    let resumed_target = IntervalTarget::from_paused_target(paused.target);
    let interval = insert_cutpoint(
        tx,
        now_ms,
        resumed_target,
        paused.timer_state,
        req.note.clone().unwrap_or_default(),
        actor,
    )?;
    let projected = timer::project_timer(interval.time_ms, now_ms, &interval.timer_state);
    Ok(ActiveIntervalView {
        interval,
        projected,
    })
}

pub fn update_note(
    tx: &Transaction<'_>,
    id: &IntervalId,
    req: &UpdateIntervalNoteRequest,
    now_ms: i64,
    actor: &str,
) -> Result<Interval> {
    let mut interval = get_by_id(tx, id)?;
    if let Some(note) = &req.note {
        interval.note = note.clone();
    }
    if let Some(new_ms) = req.time_ms
        && new_ms != interval.time_ms
    {
        if new_ms > now_ms {
            return Err(Error::invalid("开始时间不能晚于当前时刻"));
        }
        let prev_ms: Option<i64> = tx
            .prepare_cached("SELECT MAX(time_ms) FROM intervals WHERE time_ms < ?1")?
            .query_row([interval.time_ms], |row| row.get(0))?;
        if let Some(prev) = prev_ms
            && new_ms <= prev
        {
            return Err(Error::conflict("开始时间必须晚于上一段活动的开始时刻"));
        }
        let next_ms: Option<i64> = tx
            .prepare_cached("SELECT MIN(time_ms) FROM intervals WHERE time_ms > ?1")?
            .query_row([interval.time_ms], |row| row.get(0))?;
        if let Some(next) = next_ms
            && new_ms >= next
        {
            return Err(Error::conflict("开始时间必须早于下一段活动的开始时刻"));
        }
        interval.time_ms = new_ms;
    }
    interval.updated_by = actor.to_owned();
    tx.execute(
        "UPDATE intervals SET time_ms = ?1, note = ?2, updated_by = ?3 WHERE id = ?4",
        params![
            interval.time_ms,
            interval.note,
            interval.updated_by,
            interval.id.as_str()
        ],
    )?;
    Ok(interval)
}

fn subtree_duration_secs(
    subtree: &[inpace_core::ids::GoalId],
    usage: &HashMap<inpace_core::ids::GoalId, rules::TargetUsage>,
) -> u64 {
    let total_ms: i64 = subtree
        .iter()
        .filter_map(|id| usage.get(id))
        .map(|u| u.duration_ms)
        .sum();
    (total_ms.max(0) / 1000) as u64
}
