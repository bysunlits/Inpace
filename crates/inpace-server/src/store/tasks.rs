use crate::{
    error::{Error, Result},
    store::{intervals, settings, shortcuts},
};
use inpace_core::{
    api::{CreateTaskRequest, TaskView, UpdateTaskRequest},
    ids::{CalendarMarkerId, RepeatingId, ShortcutId, TaskId},
    model::{
        CalendarItemKind, CalendarMarker, PausedSnapshot, Task, TaskQueue, TaskSource, TaskStatus,
    },
    rules, time,
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use std::collections::HashMap;

fn status_to_str(status: TaskStatus) -> &'static str {
    match status {
        TaskStatus::Open => "open",
        TaskStatus::Completed => "completed",
        TaskStatus::Dismissed => "dismissed",
    }
}

fn str_to_status(s: &str) -> rusqlite::Result<TaskStatus> {
    match s {
        "open" => Ok(TaskStatus::Open),
        "completed" => Ok(TaskStatus::Completed),
        "dismissed" => Ok(TaskStatus::Dismissed),
        other => Err(rusqlite::Error::FromSqlConversionFailure(
            0,
            rusqlite::types::Type::Text,
            format!("invalid task status: {other}").into(),
        )),
    }
}

fn item_kind_to_str(kind: CalendarItemKind) -> &'static str {
    match kind {
        CalendarItemKind::Event => "event",
        CalendarItemKind::Todo => "todo",
    }
}

fn source_columns(
    source: &TaskSource,
) -> (&'static str, Option<&str>, Option<&str>, Option<&str>, Option<i64>) {
    match source {
        TaskSource::Local => ("local", None, None, None, None),
        TaskSource::Calendar {
            provider,
            item_kind,
            remote_id,
            remote_version,
            ..
        } => (
            "calendar",
            Some(provider.as_str()),
            Some(item_kind_to_str(*item_kind)),
            Some(remote_id.as_str()),
            Some(*remote_version),
        ),
    }
}

fn row_to_task(row: &Row<'_>) -> rusqlite::Result<Task> {
    let source_json: String = row.get("source_json")?;
    let queue_json: String = row.get("queue_json")?;
    let status_str: String = row.get("status")?;
    let paused_json: Option<String> = row.get("paused_snapshot_json")?;

    let source: TaskSource = serde_json::from_str(&source_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let queue: TaskQueue = serde_json::from_str(&queue_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    let paused_snapshot: Option<PausedSnapshot> = paused_json
        .map(|s| serde_json::from_str(&s))
        .transpose()
        .map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?;

    Ok(Task {
        id: TaskId(row.get("id")?),
        title: row.get("title")?,
        notes: row.get("notes")?,
        source,
        is_important: row.get::<_, i64>("is_important")? != 0,
        importance_override: row
            .get::<_, Option<i64>>("importance_override")?
            .map(|v| v != 0),
        start_at_ms: row.get("start_at_ms")?,
        end_at_ms: row.get("end_at_ms")?,
        due_date: row.get("due_date")?,
        due_at_ms: row.get("due_at_ms")?,
        all_day: row.get::<_, i64>("all_day")? != 0,
        queue,
        status: str_to_status(&status_str)?,
        paused_snapshot,
        shortcut_id: row
            .get::<_, Option<String>>("shortcut_id")?
            .map(ShortcutId),
        repeating_id: row
            .get::<_, Option<String>>("repeating_id")?
            .map(RepeatingId),
        occurrence_date: row.get("occurrence_date")?,
        completed_at_ms: row.get("completed_at_ms")?,
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

fn row_to_marker(row: &Row<'_>) -> rusqlite::Result<CalendarMarker> {
    Ok(CalendarMarker {
        id: CalendarMarkerId(row.get("id")?),
        provider: row.get("provider")?,
        remote_id: row.get("remote_id")?,
        title: row.get("title")?,
        start_at_ms: row.get("start_at_ms")?,
        end_at_ms: row.get("end_at_ms")?,
        start_date: row.get("start_date")?,
        end_date: row.get("end_date")?,
        all_day: row.get::<_, i64>("all_day")? != 0,
        category: row.get("category")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

pub fn load(conn: &Connection, id: &TaskId) -> Result<Option<Task>> {
    Ok(conn
        .prepare_cached("SELECT * FROM tasks WHERE id = ?1")?
        .query_row([id.as_str()], row_to_task)
        .optional()?)
}

pub fn get(conn: &Connection, id: &TaskId) -> Result<Task> {
    load(conn, id)?.ok_or(Error::NotFound("task"))
}

pub fn find_by_remote(
    conn: &Connection,
    provider: &str,
    item_kind: CalendarItemKind,
    remote_id: &str,
) -> Result<Option<Task>> {
    Ok(conn
        .prepare_cached(
            "SELECT * FROM tasks
             WHERE source_provider = ?1 AND source_item_kind = ?2 AND remote_id = ?3",
        )?
        .query_row(params![provider, item_kind_to_str(item_kind), remote_id], row_to_task)
        .optional()?)
}

pub fn list_all(conn: &Connection) -> Result<Vec<Task>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM tasks
         ORDER BY
            CASE status WHEN 'open' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END,
            is_important DESC,
            COALESCE(start_at_ms, due_at_ms, 9223372036854775807) ASC,
            created_at_ms ASC,
            id ASC",
    )?;
    let rows = stmt.query_map([], row_to_task)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn validate_task(conn: &Connection, task: &Task) -> Result<()> {
    if task.title.trim().is_empty() {
        return Err(Error::invalid("task title must not be empty"));
    }
    if let Some(due_date) = &task.due_date {
        time::parse_date(due_date)?;
    }
    if let (Some(start), Some(end)) = (task.start_at_ms, task.end_at_ms)
        && end < start
    {
        return Err(Error::invalid("task end_at_ms must be >= start_at_ms"));
    }
    if let TaskQueue::Folder { name } = &task.queue
        && name.trim().is_empty()
    {
        return Err(Error::invalid("task folder queue name must not be empty"));
    }
    if let Some(sid) = &task.shortcut_id {
        shortcuts::get(conn, sid)?;
    }
    Ok(())
}

pub fn insert_task(tx: &Transaction<'_>, task: &Task) -> Result<()> {
    validate_task(tx, task)?;
    let (source_kind, source_provider, source_item_kind, remote_id, remote_version) =
        source_columns(&task.source);
    tx.execute(
        "INSERT INTO tasks (
            id, title, notes, source_kind, source_provider, source_item_kind,
            remote_id, remote_version, source_json, is_important, importance_override,
            start_at_ms, end_at_ms, due_date, due_at_ms, all_day, queue_json, status,
            paused_snapshot_json, shortcut_id, repeating_id, occurrence_date,
            completed_at_ms, created_at_ms, updated_at_ms
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
            ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25
         )",
        params![
            task.id.as_str(),
            task.title,
            task.notes,
            source_kind,
            source_provider,
            source_item_kind,
            remote_id,
            remote_version,
            serde_json::to_string(&task.source)?,
            i64::from(task.is_important),
            task.importance_override.map(i64::from),
            task.start_at_ms,
            task.end_at_ms,
            task.due_date,
            task.due_at_ms,
            i64::from(task.all_day),
            serde_json::to_string(&task.queue)?,
            status_to_str(task.status),
            task.paused_snapshot
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            task.shortcut_id.as_ref().map(ShortcutId::as_str),
            task.repeating_id.as_ref().map(RepeatingId::as_str),
            task.occurrence_date,
            task.completed_at_ms,
            task.created_at_ms,
            task.updated_at_ms,
        ],
    )?;
    Ok(())
}

pub fn save_task(tx: &Transaction<'_>, task: &Task) -> Result<()> {
    validate_task(tx, task)?;
    let (source_kind, source_provider, source_item_kind, remote_id, remote_version) =
        source_columns(&task.source);
    tx.execute(
        "UPDATE tasks SET
            title = ?2, notes = ?3, source_kind = ?4, source_provider = ?5,
            source_item_kind = ?6, remote_id = ?7, remote_version = ?8, source_json = ?9,
            is_important = ?10, importance_override = ?11, start_at_ms = ?12,
            end_at_ms = ?13, due_date = ?14, due_at_ms = ?15, all_day = ?16,
            queue_json = ?17, status = ?18, paused_snapshot_json = ?19,
            shortcut_id = ?20, repeating_id = ?21, occurrence_date = ?22,
            completed_at_ms = ?23, updated_at_ms = ?24
         WHERE id = ?1",
        params![
            task.id.as_str(),
            task.title,
            task.notes,
            source_kind,
            source_provider,
            source_item_kind,
            remote_id,
            remote_version,
            serde_json::to_string(&task.source)?,
            i64::from(task.is_important),
            task.importance_override.map(i64::from),
            task.start_at_ms,
            task.end_at_ms,
            task.due_date,
            task.due_at_ms,
            i64::from(task.all_day),
            serde_json::to_string(&task.queue)?,
            status_to_str(task.status),
            task.paused_snapshot
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            task.shortcut_id.as_ref().map(ShortcutId::as_str),
            task.repeating_id.as_ref().map(RepeatingId::as_str),
            task.occurrence_date,
            task.completed_at_ms,
            task.updated_at_ms,
        ],
    )?;
    Ok(())
}

pub fn create_local(tx: &Transaction<'_>, req: &CreateTaskRequest, now_ms: i64) -> Result<Task> {
    let task = Task {
        id: TaskId::new(),
        title: req.title.trim().to_owned(),
        notes: req.notes.clone(),
        source: TaskSource::Local,
        is_important: req.is_important,
        importance_override: None,
        start_at_ms: req.start_at_ms,
        end_at_ms: req.end_at_ms,
        due_date: req.due_date.clone(),
        due_at_ms: req.due_at_ms,
        all_day: req.all_day,
        queue: req.queue.clone(),
        status: TaskStatus::Open,
        paused_snapshot: None,
        shortcut_id: req.shortcut_id.clone(),
        repeating_id: None,
        occurrence_date: None,
        completed_at_ms: None,
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    insert_task(tx, &task)?;
    Ok(task)
}

pub fn update(
    tx: &Transaction<'_>,
    id: &TaskId,
    req: &UpdateTaskRequest,
    now_ms: i64,
) -> Result<Task> {
    let mut task = get(tx, id)?;
    if let Some(title) = &req.title {
        task.title = title.trim().to_owned();
    }
    if let Some(notes) = &req.notes {
        task.notes = notes.clone();
    }
    if req.clear_importance_override {
        task.importance_override = None;
        if let TaskSource::Calendar { remote_priority, .. } = &task.source {
            let cfg = settings::load_settings(tx)?;
            task.is_important = rules::derive_calendar_task_importance(
                *remote_priority,
                cfg.calendar_importance_threshold,
                None,
            );
        }
    } else if let Some(is_important) = req.is_important {
        task.is_important = is_important;
        if matches!(task.source, TaskSource::Calendar { .. }) {
            task.importance_override = Some(is_important);
        }
    }
    if let Some(v) = req.start_at_ms {
        task.start_at_ms = v;
    }
    if let Some(v) = req.end_at_ms {
        task.end_at_ms = v;
    }
    if let Some(v) = &req.due_date {
        task.due_date = v.clone();
    }
    if let Some(v) = req.due_at_ms {
        task.due_at_ms = v;
    }
    if let Some(v) = req.all_day {
        task.all_day = v;
    }
    if let Some(q) = &req.queue {
        task.queue = q.clone();
    }
    if let Some(s) = &req.shortcut_id {
        task.shortcut_id = s.clone();
    }
    task.updated_at_ms = now_ms;
    save_task(tx, &task)?;
    Ok(task)
}

pub fn set_paused_snapshot(
    tx: &Transaction<'_>,
    id: &TaskId,
    snapshot: Option<&PausedSnapshot>,
    now_ms: i64,
) -> Result<()> {
    let json = snapshot.map(serde_json::to_string).transpose()?;
    tx.execute(
        "UPDATE tasks SET paused_snapshot_json = ?1, updated_at_ms = ?2 WHERE id = ?3",
        params![json, now_ms, id.as_str()],
    )?;
    Ok(())
}

pub fn set_status(
    tx: &Transaction<'_>,
    id: &TaskId,
    status: TaskStatus,
    completed_at_ms: Option<i64>,
    updated_remote_version: Option<i64>,
    now_ms: i64,
) -> Result<Task> {
    let mut task = get(tx, id)?;
    task.status = status;
    task.completed_at_ms = completed_at_ms;
    if status != TaskStatus::Open {
        task.paused_snapshot = None;
    }
    if let Some(ver) = updated_remote_version
        && let TaskSource::Calendar {
            ref mut remote_version,
            ..
        } = task.source
    {
        *remote_version = ver;
    }
    task.updated_at_ms = now_ms;
    save_task(tx, &task)?;
    Ok(task)
}

pub fn delete(tx: &Transaction<'_>, id: &TaskId) -> Result<bool> {
    let n = tx.execute("DELETE FROM tasks WHERE id = ?1", [id.as_str()])?;
    Ok(n > 0)
}

/// Promotes all open local `TOMORROW` tasks into `TODAY` at logical day rollover.
pub fn promote_tomorrow_to_today(tx: &Transaction<'_>, now_ms: i64) -> Result<usize> {
    let tomorrow = serde_json::to_string(&TaskQueue::Tomorrow)?;
    let today = serde_json::to_string(&TaskQueue::Today)?;
    let count = tx.execute(
        "UPDATE tasks SET queue_json = ?1, updated_at_ms = ?2
         WHERE source_kind = 'local' AND status = 'open' AND queue_json = ?3",
        params![today, now_ms, tomorrow],
    )?;
    Ok(count)
}

/// Recomputes `is_important` for calendar tasks without manual `importance_override`
/// whenever `calendar_importance_threshold` changes.
pub fn recompute_calendar_importance(
    tx: &Transaction<'_>,
    threshold: u8,
    now_ms: i64,
) -> Result<usize> {
    let all = list_all(tx)?;
    let mut changed = 0usize;
    for mut task in all {
        if task.importance_override.is_some() {
            continue;
        }
        if let TaskSource::Calendar { remote_priority, .. } = task.source {
            let important =
                rules::derive_calendar_task_importance(remote_priority, threshold, None);
            if task.is_important != important {
                task.is_important = important;
                task.updated_at_ms = now_ms;
                save_task(tx, &task)?;
                changed += 1;
            }
        }
    }
    Ok(changed)
}

/// Input structure used by calendar sync adapters to upsert mirrored executable tasks.
#[derive(Clone, Debug)]
pub struct UpsertCalendarTask {
    pub provider: String,
    pub item_kind: CalendarItemKind,
    pub remote_id: String,
    pub remote_version: i64,
    pub remote_priority: Option<u8>,
    pub remote_category: Option<String>,
    pub remote_list_slug: Option<String>,
    pub title: String,
    pub notes: String,
    pub start_at_ms: Option<i64>,
    pub end_at_ms: Option<i64>,
    pub due_date: Option<String>,
    pub due_at_ms: Option<i64>,
    pub all_day: bool,
    pub status: TaskStatus,
    pub completed_at_ms: Option<i64>,
}

/// Upserts a calendar-synced task while honoring any manual `importance_override`
/// and preserving local `Completed` status on `Event` items across unchanged versions.
pub fn upsert_calendar_task(
    tx: &Transaction<'_>,
    input: UpsertCalendarTask,
    importance_threshold: u8,
    now_ms: i64,
) -> Result<(bool, Task)> {
    let existing = find_by_remote(tx, &input.provider, input.item_kind, &input.remote_id)?;
    let source = TaskSource::Calendar {
        provider: input.provider.clone(),
        item_kind: input.item_kind,
        remote_id: input.remote_id.clone(),
        remote_version: input.remote_version,
        remote_priority: input.remote_priority,
        remote_category: input.remote_category.clone(),
        remote_list_slug: input.remote_list_slug.clone(),
    };

    if let Some(old) = existing {
        let mut updated = old.clone();
        updated.title = input.title;
        updated.notes = input.notes;
        updated.source = source;
        updated.is_important = rules::derive_calendar_task_importance(
            input.remote_priority,
            importance_threshold,
            old.importance_override,
        );
        updated.start_at_ms = input.start_at_ms;
        updated.end_at_ms = input.end_at_ms;
        updated.due_date = input.due_date;
        updated.due_at_ms = input.due_at_ms;
        updated.all_day = input.all_day;

        // For calendar Events (which aumn-cal doesn't have a remote "completed" status for),
        // preserve local Completed status unless remote status turned Dismissed/cancelled.
        let keep_local_event_completion = input.item_kind == CalendarItemKind::Event
            && old.status == TaskStatus::Completed
            && input.status == TaskStatus::Open;
        if !keep_local_event_completion {
            updated.status = input.status;
            updated.completed_at_ms = input.completed_at_ms;
            if updated.status != TaskStatus::Open {
                updated.paused_snapshot = None;
            }
        }

        let content_changed = updated.title != old.title
            || updated.notes != old.notes
            || updated.source != old.source
            || updated.is_important != old.is_important
            || updated.start_at_ms != old.start_at_ms
            || updated.end_at_ms != old.end_at_ms
            || updated.due_date != old.due_date
            || updated.due_at_ms != old.due_at_ms
            || updated.all_day != old.all_day
            || updated.status != old.status
            || updated.completed_at_ms != old.completed_at_ms;

        if !content_changed {
            return Ok((false, old));
        }
        updated.updated_at_ms = now_ms;
        save_task(tx, &updated)?;
        Ok((true, updated))
    } else {
        let is_important =
            rules::derive_calendar_task_importance(input.remote_priority, importance_threshold, None);
        let task = Task {
            id: TaskId::new(),
            title: input.title,
            notes: input.notes,
            source,
            is_important,
            importance_override: None,
            start_at_ms: input.start_at_ms,
            end_at_ms: input.end_at_ms,
            due_date: input.due_date,
            due_at_ms: input.due_at_ms,
            all_day: input.all_day,
            queue: TaskQueue::Today,
            status: input.status,
            paused_snapshot: None,
            shortcut_id: None,
            repeating_id: None,
            occurrence_date: None,
            completed_at_ms: input.completed_at_ms,
            created_at_ms: now_ms,
            updated_at_ms: now_ms,
        };
        insert_task(tx, &task)?;
        Ok((true, task))
    }
}

pub fn dismiss_calendar_task_if_exists(
    tx: &Transaction<'_>,
    provider: &str,
    item_kind: CalendarItemKind,
    remote_id: &str,
    remote_version: i64,
    now_ms: i64,
) -> Result<bool> {
    let Some(mut task) = find_by_remote(tx, provider, item_kind, remote_id)? else {
        return Ok(false);
    };
    let mut changed = false;
    if task.status != TaskStatus::Dismissed {
        task.status = TaskStatus::Dismissed;
        task.paused_snapshot = None;
        changed = true;
    }
    if let TaskSource::Calendar {
        remote_version: ref mut ver,
        ..
    } = task.source
        && *ver != remote_version
    {
        *ver = remote_version;
        changed = true;
    }
    if changed {
        task.updated_at_ms = now_ms;
        save_task(tx, &task)?;
    }
    Ok(changed)
}

pub fn upsert_calendar_marker(
    tx: &Transaction<'_>,
    marker: CalendarMarker,
) -> Result<bool> {
    let existing: Option<CalendarMarker> = tx
        .prepare_cached(
            "SELECT * FROM calendar_markers WHERE provider = ?1 AND remote_id = ?2",
        )?
        .query_row(params![marker.provider, marker.remote_id], row_to_marker)
        .optional()?;

    if let Some(old) = existing {
        if old.title == marker.title
            && old.start_at_ms == marker.start_at_ms
            && old.end_at_ms == marker.end_at_ms
            && old.start_date == marker.start_date
            && old.end_date == marker.end_date
            && old.all_day == marker.all_day
            && old.category == marker.category
        {
            return Ok(false);
        }
        tx.execute(
            "UPDATE calendar_markers SET
                title = ?3, start_at_ms = ?4, end_at_ms = ?5, start_date = ?6,
                end_date = ?7, all_day = ?8, category = ?9, updated_at_ms = ?10
             WHERE provider = ?1 AND remote_id = ?2",
            params![
                marker.provider,
                marker.remote_id,
                marker.title,
                marker.start_at_ms,
                marker.end_at_ms,
                marker.start_date,
                marker.end_date,
                i64::from(marker.all_day),
                marker.category,
                marker.updated_at_ms,
            ],
        )?;
        Ok(true)
    } else {
        tx.execute(
            "INSERT INTO calendar_markers (
                id, provider, remote_id, title, start_at_ms, end_at_ms,
                start_date, end_date, all_day, category, updated_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                marker.id.as_str(),
                marker.provider,
                marker.remote_id,
                marker.title,
                marker.start_at_ms,
                marker.end_at_ms,
                marker.start_date,
                marker.end_date,
                i64::from(marker.all_day),
                marker.category,
                marker.updated_at_ms,
            ],
        )?;
        Ok(true)
    }
}

pub fn delete_calendar_marker(
    tx: &Transaction<'_>,
    provider: &str,
    remote_id: &str,
) -> Result<bool> {
    let n = tx.execute(
        "DELETE FROM calendar_markers WHERE provider = ?1 AND remote_id = ?2",
        params![provider, remote_id],
    )?;
    Ok(n > 0)
}

pub fn list_calendar_markers(conn: &Connection) -> Result<Vec<CalendarMarker>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM calendar_markers
         ORDER BY COALESCE(start_at_ms, 0) ASC, COALESCE(start_date, '') ASC, id ASC",
    )?;
    let rows = stmt.query_map([], row_to_marker)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn build_task_view(
    conn: &Connection,
    task: Task,
    day_usage_tasks: &HashMap<TaskId, rules::TargetUsage>,
    lifetime_tasks: &HashMap<TaskId, u64>,
) -> TaskView {
    let _ = conn;
    let placement = task.placement();
    let tracked_secs_today = day_usage_tasks
        .get(&task.id)
        .map(|u| (u.duration_ms.max(0) / 1000) as u64)
        .unwrap_or(0);
    let tracked_secs_total = lifetime_tasks.get(&task.id).copied().unwrap_or(0);
    TaskView {
        task,
        placement,
        tracked_secs_today,
        tracked_secs_total,
    }
}

pub fn view_single(conn: &Connection, id: &TaskId, now_ms: i64) -> Result<TaskView> {
    let task = get(conn, id)?;
    let cfg = settings::load_settings(conn)?;
    let tz = time::parse_timezone(&cfg.timezone)?;
    let logical_day = time::logical_date(now_ms, &tz, cfg.day_start_offset_seconds)?;
    let (day_start, day_end) =
        time::logical_day_bounds(logical_day, &tz, cfg.day_start_offset_seconds)?;
    let day_spans = intervals::spans_in_range(conn, day_start, day_end, now_ms)?;
    let day_usage = rules::aggregate_usage(&day_spans, day_start, day_end);
    let lifetime = intervals::task_lifetime_tracked_secs(conn, now_ms)?;
    Ok(build_task_view(conn, task, &day_usage.tasks, &lifetime))
}
