use crate::{
    error::{Error, Result},
    store::{checklists, intervals, settings},
};
use inpace_core::{
    api::{CreateGoalRequest, GoalOverrideRequest, GoalView, UpdateGoalRequest},
    ids::{ChecklistId, GoalId},
    model::{Goal, GoalType, Period, TimerType},
    rules, time,
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use std::collections::HashMap;

fn row_to_goal(row: &Row<'_>) -> rusqlite::Result<Goal> {
    let goal_type_json: Option<String> = row.get("goal_type_json")?;
    let timer_type_json: String = row.get("timer_type_json")?;
    let period_json: String = row.get("period_json")?;
    let timer_hints_json: String = row.get("timer_hints_json")?;

    let goal_type: Option<GoalType> = goal_type_json
        .map(|s| serde_json::from_str(&s))
        .transpose()
        .map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?;
    let timer_type: TimerType = serde_json::from_str(&timer_type_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let period: Period = serde_json::from_str(&period_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let timer_hints: Vec<u64> = serde_json::from_str(&timer_hints_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;

    Ok(Goal {
        id: GoalId(row.get("id")?),
        parent_id: row.get::<_, Option<String>>("parent_id")?.map(GoalId),
        name: row.get("name")?,
        symbol: row.get("symbol")?,
        color: row.get("color")?,
        home_sort: row.get("home_sort")?,
        hidden: row.get::<_, i64>("hidden")? != 0,
        goal_type,
        timer_type,
        period,
        pomodoro_secs: row
            .get::<_, Option<i64>>("pomodoro_secs")?
            .map(|v| v.max(0) as u64),
        timer_hints,
        keep_screen_on: row.get::<_, i64>("keep_screen_on")? != 0,
        checklist_id: row
            .get::<_, Option<String>>("checklist_id")?
            .map(ChecklistId),
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

pub fn load(conn: &Connection, id: &GoalId) -> Result<Option<Goal>> {
    Ok(conn
        .prepare_cached("SELECT * FROM goals WHERE id = ?1")?
        .query_row([id.as_str()], row_to_goal)
        .optional()?)
}

pub fn get(conn: &Connection, id: &GoalId) -> Result<Goal> {
    load(conn, id)?.ok_or(Error::NotFound("goal"))
}

pub fn list_all(conn: &Connection) -> Result<Vec<Goal>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM goals ORDER BY hidden ASC, home_sort ASC, created_at_ms ASC, id ASC",
    )?;
    let rows = stmt.query_map([], row_to_goal)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn validate_goal(
    conn: &Connection,
    goal: &Goal,
) -> Result<()> {
    if goal.name.trim().is_empty() {
        return Err(Error::invalid("goal name must not be empty"));
    }
    rules::validate_timer_type(&goal.timer_type)?;
    if let Some(GoalType::Timer { seconds }) = goal.goal_type
        && seconds == 0
    {
        return Err(Error::invalid("timer goal seconds must be > 0"));
    }
    if let Some(GoalType::Counter { count }) = goal.goal_type
        && count == 0
    {
        return Err(Error::invalid("counter goal count must be > 0"));
    }
    if let Period::DaysOfWeek { days } = &goal.period
        && days.is_empty()
    {
        return Err(Error::invalid("days_of_week period must include at least one day"));
    }
    if let Some(secs) = goal.pomodoro_secs
        && secs == 0
    {
        return Err(Error::invalid("pomodoro_secs must be > 0"));
    }
    if let Some(cid) = &goal.checklist_id {
        checklists::get(conn, cid)?;
    }
    if let Some(pid) = &goal.parent_id {
        get(conn, pid)?;
        let all = list_all(conn)?;
        let parent_map: HashMap<GoalId, Option<GoalId>> =
            all.into_iter().map(|g| (g.id, g.parent_id)).collect();
        if rules::would_create_goal_cycle(&goal.id, pid, &parent_map) {
            return Err(Error::invalid("goal parent_id would create a cycle"));
        }
    }
    Ok(())
}

pub fn create(tx: &Transaction<'_>, req: &CreateGoalRequest, now_ms: i64) -> Result<Goal> {
    let goal = Goal {
        id: GoalId::new(),
        parent_id: req.parent_id.clone(),
        name: req.name.trim().to_owned(),
        symbol: req.symbol.clone(),
        color: req.color.clone(),
        home_sort: req.home_sort,
        hidden: req.hidden,
        goal_type: req.goal_type.clone(),
        timer_type: req.timer_type.clone(),
        period: req.period.clone(),
        pomodoro_secs: req.pomodoro_secs,
        timer_hints: req.timer_hints.clone(),
        keep_screen_on: req.keep_screen_on,
        checklist_id: req.checklist_id.clone(),
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    validate_goal(tx, &goal)?;
    tx.execute(
        "INSERT INTO goals (
            id, parent_id, name, symbol, color, home_sort, hidden,
            goal_type_json, timer_type_json, period_json, pomodoro_secs,
            timer_hints_json, keep_screen_on, checklist_id, created_at_ms, updated_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            goal.id.as_str(),
            goal.parent_id.as_ref().map(GoalId::as_str),
            goal.name,
            goal.symbol,
            goal.color,
            goal.home_sort,
            i64::from(goal.hidden),
            goal.goal_type
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            serde_json::to_string(&goal.timer_type)?,
            serde_json::to_string(&goal.period)?,
            goal.pomodoro_secs.map(|v| v as i64),
            serde_json::to_string(&goal.timer_hints)?,
            i64::from(goal.keep_screen_on),
            goal.checklist_id.as_ref().map(ChecklistId::as_str),
            goal.created_at_ms,
            goal.updated_at_ms,
        ],
    )?;
    Ok(goal)
}

pub fn update(
    tx: &Transaction<'_>,
    id: &GoalId,
    req: &UpdateGoalRequest,
    now_ms: i64,
) -> Result<Goal> {
    let mut goal = get(tx, id)?;
    if let Some(name) = &req.name {
        goal.name = name.trim().to_owned();
    }
    if let Some(parent_id) = &req.parent_id {
        goal.parent_id = parent_id.clone();
    }
    if let Some(symbol) = &req.symbol {
        goal.symbol = symbol.clone();
    }
    if let Some(color) = &req.color {
        goal.color = color.clone();
    }
    if let Some(home_sort) = req.home_sort {
        goal.home_sort = home_sort;
    }
    if let Some(hidden) = req.hidden {
        goal.hidden = hidden;
    }
    if let Some(goal_type) = &req.goal_type {
        goal.goal_type = goal_type.clone();
    }
    if let Some(timer_type) = &req.timer_type {
        goal.timer_type = timer_type.clone();
    }
    if let Some(period) = &req.period {
        goal.period = period.clone();
    }
    if let Some(pomodoro_secs) = req.pomodoro_secs {
        goal.pomodoro_secs = pomodoro_secs;
    }
    if let Some(timer_hints) = &req.timer_hints {
        goal.timer_hints = timer_hints.clone();
    }
    if let Some(keep_screen_on) = req.keep_screen_on {
        goal.keep_screen_on = keep_screen_on;
    }
    if let Some(checklist_id) = &req.checklist_id {
        goal.checklist_id = checklist_id.clone();
    }
    goal.updated_at_ms = now_ms;
    validate_goal(tx, &goal)?;

    tx.execute(
        "UPDATE goals SET
            parent_id = ?2, name = ?3, symbol = ?4, color = ?5, home_sort = ?6,
            hidden = ?7, goal_type_json = ?8, timer_type_json = ?9, period_json = ?10,
            pomodoro_secs = ?11, timer_hints_json = ?12, keep_screen_on = ?13,
            checklist_id = ?14, updated_at_ms = ?15
         WHERE id = ?1",
        params![
            goal.id.as_str(),
            goal.parent_id.as_ref().map(GoalId::as_str),
            goal.name,
            goal.symbol,
            goal.color,
            goal.home_sort,
            i64::from(goal.hidden),
            goal.goal_type
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            serde_json::to_string(&goal.timer_type)?,
            serde_json::to_string(&goal.period)?,
            goal.pomodoro_secs.map(|v| v as i64),
            serde_json::to_string(&goal.timer_hints)?,
            i64::from(goal.keep_screen_on),
            goal.checklist_id.as_ref().map(ChecklistId::as_str),
            goal.updated_at_ms,
        ],
    )?;
    Ok(goal)
}

pub fn delete(tx: &Transaction<'_>, id: &GoalId) -> Result<bool> {
    let n = tx.execute("DELETE FROM goals WHERE id = ?1", [id.as_str()])?;
    Ok(n > 0)
}

pub fn set_manual_override(
    tx: &Transaction<'_>,
    id: &GoalId,
    req: &GoalOverrideRequest,
    now_ms: i64,
) -> Result<GoalView> {
    let goal = get(tx, id)?;
    let cfg = settings::load_settings(tx)?;
    let tz = time::parse_timezone(&cfg.timezone)?;
    let logical_day = time::logical_date(now_ms, &tz, cfg.day_start_offset_seconds)?;
    let period_key = match goal.period {
        Period::DaysOfWeek { .. } => logical_day.to_string(),
        Period::Weekly => time::logical_week_bounds(logical_day, &tz, cfg.day_start_offset_seconds)?.0,
    };

    match req.completed {
        Some(completed) => {
            tx.execute(
                "INSERT INTO goal_manual_overrides (goal_id, period_key, completed, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(goal_id, period_key) DO UPDATE SET completed = excluded.completed, updated_at_ms = excluded.updated_at_ms",
                params![goal.id.as_str(), period_key, i64::from(completed), now_ms],
            )?;
        }
        None => {
            tx.execute(
                "DELETE FROM goal_manual_overrides WHERE goal_id = ?1 AND period_key = ?2",
                params![goal.id.as_str(), period_key],
            )?;
        }
    }

    let views = list_views(tx, now_ms)?;
    views
        .into_iter()
        .find(|v| v.goal.id == *id)
        .ok_or(Error::NotFound("goal"))
}

pub fn list_overrides(
    conn: &Connection,
    day_key: &str,
    week_key: &str,
) -> Result<HashMap<(GoalId, String), bool>> {
    let mut stmt = conn.prepare_cached(
        "SELECT goal_id, period_key, completed FROM goal_manual_overrides WHERE period_key IN (?1, ?2)",
    )?;
    let rows = stmt.query_map(params![day_key, week_key], |row| {
        let gid: String = row.get(0)?;
        let pk: String = row.get(1)?;
        let completed: i64 = row.get(2)?;
        Ok(((GoalId(gid), pk), completed != 0))
    })?;
    let mut out = HashMap::new();
    for row in rows {
        let (k, v) = row?;
        out.insert(k, v);
    }
    Ok(out)
}

pub fn list_views(conn: &Connection, now_ms: i64) -> Result<Vec<GoalView>> {
    let cfg = settings::load_settings(conn)?;
    let tz = time::parse_timezone(&cfg.timezone)?;
    let logical_day = time::logical_date(now_ms, &tz, cfg.day_start_offset_seconds)?;
    let day_key = logical_day.to_string();
    let (day_start, day_end) =
        time::logical_day_bounds(logical_day, &tz, cfg.day_start_offset_seconds)?;
    let (week_key, week_start, week_end) =
        time::logical_week_bounds(logical_day, &tz, cfg.day_start_offset_seconds)?;

    let goals = list_all(conn)?;
    let subtrees = rules::goal_subtrees(&goals);
    let overrides = list_overrides(conn, &day_key, &week_key)?;
    let checklists_map = checklists::items_grouped_by_checklist(conn)?;

    let day_spans = intervals::spans_in_range(conn, day_start, day_end, now_ms)?;
    let day_usage = rules::aggregate_usage(&day_spans, day_start, day_end);

    let has_weekly = goals.iter().any(|g| matches!(g.period, Period::Weekly));
    let week_usage = if has_weekly {
        let week_spans = intervals::spans_in_range(conn, week_start, week_end, now_ms)?;
        Some(rules::aggregate_usage(&week_spans, week_start, week_end))
    } else {
        None
    };

    let mut views = Vec::with_capacity(goals.len());
    for goal in goals {
        let (period_key, usage_map) = match goal.period {
            Period::DaysOfWeek { .. } => (day_key.clone(), &day_usage.goals),
            Period::Weekly => (
                week_key.clone(),
                &week_usage.as_ref().expect("week_usage computed").goals,
            ),
        };
        let subtree = subtrees
            .get(&goal.id)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let items = goal
            .checklist_id
            .as_ref()
            .and_then(|cid| checklists_map.get(cid))
            .map(Vec::as_slice);
        let manual_override = overrides.get(&(goal.id.clone(), period_key.clone())).copied();
        let progress = rules::evaluate_goal_progress(
            &goal,
            logical_day,
            period_key,
            subtree,
            usage_map,
            items,
            manual_override,
        );
        views.push(GoalView { goal, progress });
    }
    Ok(views)
}
