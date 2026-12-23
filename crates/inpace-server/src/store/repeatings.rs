use crate::{
    error::{Error, Result},
    store::{shortcuts, tasks},
};
use inpace_core::{
    api::{CreateRepeatingRequest, UpdateRepeatingRequest},
    ids::{RepeatingId, ShortcutId, TaskId},
    model::{Repeating, RepeatingRule, Task, TaskQueue, TaskSource, TaskStatus},
    rules,
};
use jiff::civil::Date;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};

fn row_to_repeating(row: &Row<'_>) -> rusqlite::Result<Repeating> {
    let rule_json: String = row.get("rule_json")?;
    let rule: RepeatingRule = serde_json::from_str(&rule_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Repeating {
        id: RepeatingId(row.get("id")?),
        title: row.get("title")?,
        notes: row.get("notes")?,
        is_important: row.get::<_, i64>("is_important")? != 0,
        rule,
        shortcut_id: row
            .get::<_, Option<String>>("shortcut_id")?
            .map(ShortcutId),
        enabled: row.get::<_, i64>("enabled")? != 0,
        last_materialized_date: row.get("last_materialized_date")?,
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

pub fn get(conn: &Connection, id: &RepeatingId) -> Result<Repeating> {
    conn.prepare_cached("SELECT * FROM repeatings WHERE id = ?1")?
        .query_row([id.as_str()], row_to_repeating)
        .optional()?
        .ok_or(Error::NotFound("repeating"))
}

pub fn list_all(conn: &Connection) -> Result<Vec<Repeating>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM repeatings ORDER BY enabled DESC, created_at_ms ASC, id ASC",
    )?;
    let rows = stmt.query_map([], row_to_repeating)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn create(
    tx: &Transaction<'_>,
    req: &CreateRepeatingRequest,
    now_ms: i64,
) -> Result<Repeating> {
    let title = req.title.trim();
    if title.is_empty() {
        return Err(Error::invalid("repeating title must not be empty"));
    }
    rules::validate_repeating_rule(&req.rule)?;
    if let Some(sid) = &req.shortcut_id {
        shortcuts::get(tx, sid)?;
    }
    let repeating = Repeating {
        id: RepeatingId::new(),
        title: title.to_owned(),
        notes: req.notes.clone(),
        is_important: req.is_important,
        rule: req.rule.clone(),
        shortcut_id: req.shortcut_id.clone(),
        enabled: req.enabled,
        last_materialized_date: None,
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    tx.execute(
        "INSERT INTO repeatings (
            id, title, notes, is_important, rule_json, shortcut_id, enabled,
            last_materialized_date, created_at_ms, updated_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            repeating.id.as_str(),
            repeating.title,
            repeating.notes,
            i64::from(repeating.is_important),
            serde_json::to_string(&repeating.rule)?,
            repeating.shortcut_id.as_ref().map(ShortcutId::as_str),
            i64::from(repeating.enabled),
            repeating.last_materialized_date,
            repeating.created_at_ms,
            repeating.updated_at_ms,
        ],
    )?;
    Ok(repeating)
}

pub fn update(
    tx: &Transaction<'_>,
    id: &RepeatingId,
    req: &UpdateRepeatingRequest,
    now_ms: i64,
) -> Result<Repeating> {
    let mut repeating = get(tx, id)?;
    if let Some(title) = &req.title {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(Error::invalid("repeating title must not be empty"));
        }
        repeating.title = trimmed.to_owned();
    }
    if let Some(notes) = &req.notes {
        repeating.notes = notes.clone();
    }
    if let Some(is_important) = req.is_important {
        repeating.is_important = is_important;
    }
    if let Some(rule) = &req.rule {
        rules::validate_repeating_rule(rule)?;
        repeating.rule = rule.clone();
    }
    if let Some(shortcut_id) = &req.shortcut_id {
        if let Some(sid) = shortcut_id {
            shortcuts::get(tx, sid)?;
        }
        repeating.shortcut_id = shortcut_id.clone();
    }
    if let Some(enabled) = req.enabled {
        repeating.enabled = enabled;
    }
    repeating.updated_at_ms = now_ms;
    tx.execute(
        "UPDATE repeatings SET
            title = ?2, notes = ?3, is_important = ?4, rule_json = ?5,
            shortcut_id = ?6, enabled = ?7, updated_at_ms = ?8
         WHERE id = ?1",
        params![
            repeating.id.as_str(),
            repeating.title,
            repeating.notes,
            i64::from(repeating.is_important),
            serde_json::to_string(&repeating.rule)?,
            repeating.shortcut_id.as_ref().map(ShortcutId::as_str),
            i64::from(repeating.enabled),
            repeating.updated_at_ms,
        ],
    )?;
    Ok(repeating)
}

pub fn delete(tx: &Transaction<'_>, id: &RepeatingId) -> Result<bool> {
    let n = tx.execute("DELETE FROM repeatings WHERE id = ?1", [id.as_str()])?;
    Ok(n > 0)
}

/// Materializes all enabled `Repeating` definitions matching `date` into `TaskQueue::Today`
/// (idempotent via `(repeating_id, occurrence_date)` unique index).
/// Important repeatings become Home tasks; non-important ones route automatically to `SmallTasks`.
pub fn materialize_for_date(tx: &Transaction<'_>, date: Date, now_ms: i64) -> Result<usize> {
    let date_str = date.to_string();
    let all = list_all(tx)?;
    let mut created = 0usize;
    for repeating in all {
        if !repeating.enabled {
            continue;
        }
        if repeating.last_materialized_date.as_deref() == Some(date_str.as_str()) {
            continue;
        }
        if !rules::repeating_matches_date(&repeating.rule, date)? {
            continue;
        }
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE repeating_id = ?1 AND occurrence_date = ?2)",
            params![repeating.id.as_str(), date_str],
            |row| row.get(0),
        )?;
        if !exists {
            let task = Task {
                id: TaskId::new(),
                title: repeating.title.clone(),
                notes: repeating.notes.clone(),
                source: TaskSource::Local,
                is_important: repeating.is_important,
                importance_override: None,
                start_at_ms: None,
                end_at_ms: None,
                due_date: Some(date_str.clone()),
                due_at_ms: None,
                all_day: false,
                queue: TaskQueue::Today,
                status: TaskStatus::Open,
                paused_snapshot: None,
                shortcut_id: repeating.shortcut_id.clone(),
                repeating_id: Some(repeating.id.clone()),
                occurrence_date: Some(date_str.clone()),
                completed_at_ms: None,
                created_at_ms: now_ms,
                updated_at_ms: now_ms,
            };
            tasks::insert_task(tx, &task)?;
            created += 1;
        }
        tx.execute(
            "UPDATE repeatings SET last_materialized_date = ?2, updated_at_ms = ?3 WHERE id = ?1",
            params![repeating.id.as_str(), date_str, now_ms],
        )?;
    }
    Ok(created)
}
