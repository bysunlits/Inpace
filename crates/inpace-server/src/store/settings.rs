use crate::{
    error::{Error, Result},
    store::checklists,
};
use inpace_core::{
    api::PatchSettingsRequest,
    ids::ChecklistId,
    model::{DefaultTaskTimer, Settings, TaskQueue},
    time,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub const KEY_DAY_START_OFFSET: &str = "day_start_offset_seconds";
pub const KEY_TIMEZONE: &str = "timezone";
pub const KEY_DEFAULT_TASK_TIMER: &str = "default_task_timer";
pub const KEY_DEFAULT_SMALL_TASKS_TIMER: &str = "default_small_tasks_timer";
pub const KEY_DEFAULT_BREAK_SECS: &str = "default_break_secs";
pub const KEY_CALENDAR_IMPORTANCE_THRESHOLD: &str = "calendar_importance_threshold";
pub const KEY_ZEN_MODE: &str = "zen_mode";
pub const KEY_SMALL_TASKS_DAILY_GOAL_SECS: &str = "small_tasks_daily_goal_secs";
pub const KEY_FREE_TIME_CHECKLIST_ID: &str = "free_time_checklist_id";
pub const KEY_DEFAULT_QUICK_TASK_QUEUE: &str = "default_quick_task_queue";
pub const KEY_HIDE_INACTIVE_GOALS: &str = "hide_inactive_goals";
pub const KEY_LAST_ROLLOVER_DATE: &str = "system.last_rollover_date";
pub const KEY_AUMN_CAL_CURSOR_MS: &str = "system.aumn_cal_cursor_ms";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct KvEntry {
    pub key: String,
    pub value: Value,
    pub updated_at_ms: i64,
}

pub fn get_raw(conn: &Connection, key: &str) -> Result<Option<Value>> {
    let raw: Option<String> = conn
        .prepare_cached("SELECT value_json FROM kv WHERE key = ?1")?
        .query_row([key], |row| row.get(0))
        .optional()?;
    match raw {
        Some(s) => Ok(Some(serde_json::from_str(&s)?)),
        None => Ok(None),
    }
}

pub fn set_raw(tx: &Transaction<'_>, key: &str, value: &Value, now_ms: i64) -> Result<()> {
    if key.trim().is_empty() || key.len() > 128 {
        return Err(Error::invalid("kv key must be 1..=128 characters"));
    }
    let json = serde_json::to_string(value)?;
    tx.execute(
        "INSERT INTO kv (key, value_json, updated_at_ms) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
        params![key, json, now_ms],
    )?;
    Ok(())
}

pub fn delete_raw(tx: &Transaction<'_>, key: &str) -> Result<bool> {
    let n = tx.execute("DELETE FROM kv WHERE key = ?1", [key])?;
    Ok(n > 0)
}

pub fn list_raw_kv(conn: &Connection) -> Result<BTreeMap<String, Value>> {
    let mut stmt = conn.prepare_cached("SELECT key, value_json FROM kv ORDER BY key")?;
    let rows = stmt.query_map([], |row| {
        let key: String = row.get(0)?;
        let val: String = row.get(1)?;
        Ok((key, val))
    })?;
    let mut map = BTreeMap::new();
    for row in rows {
        let (key, val) = row?;
        map.insert(key, serde_json::from_str(&val)?);
    }
    Ok(map)
}

pub fn load_settings(conn: &Connection) -> Result<Settings> {
    let mut s = Settings::default();
    if let Some(v) = get_raw(conn, KEY_DAY_START_OFFSET)?
        && let Ok(parsed) = serde_json::from_value::<i64>(v)
    {
        s.day_start_offset_seconds = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_TIMEZONE)?
        && let Ok(parsed) = serde_json::from_value::<String>(v)
    {
        s.timezone = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_DEFAULT_TASK_TIMER)?
        && let Ok(parsed) = serde_json::from_value::<DefaultTaskTimer>(v)
    {
        s.default_task_timer = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_DEFAULT_SMALL_TASKS_TIMER)?
        && let Ok(parsed) = serde_json::from_value::<DefaultTaskTimer>(v)
    {
        s.default_small_tasks_timer = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_DEFAULT_BREAK_SECS)?
        && let Ok(parsed) = serde_json::from_value::<u64>(v)
    {
        s.default_break_secs = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_CALENDAR_IMPORTANCE_THRESHOLD)?
        && let Ok(parsed) = serde_json::from_value::<u8>(v)
    {
        s.calendar_importance_threshold = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_ZEN_MODE)?
        && let Ok(parsed) = serde_json::from_value::<bool>(v)
    {
        s.zen_mode = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_SMALL_TASKS_DAILY_GOAL_SECS)?
        && let Ok(parsed) = serde_json::from_value::<Option<u64>>(v)
    {
        s.small_tasks_daily_goal_secs = parsed.filter(|&secs| secs > 0);
    }
    if let Some(v) = get_raw(conn, KEY_FREE_TIME_CHECKLIST_ID)?
        && let Ok(parsed) = serde_json::from_value::<Option<ChecklistId>>(v)
    {
        s.free_time_checklist_id = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_DEFAULT_QUICK_TASK_QUEUE)?
        && let Ok(parsed) = serde_json::from_value::<TaskQueue>(v)
    {
        s.default_quick_task_queue = parsed;
    }
    if let Some(v) = get_raw(conn, KEY_HIDE_INACTIVE_GOALS)?
        && let Ok(parsed) = serde_json::from_value::<bool>(v)
    {
        s.hide_inactive_goals = parsed;
    }
    Ok(s)
}

pub fn patch_settings(
    tx: &Transaction<'_>,
    req: &PatchSettingsRequest,
    now_ms: i64,
) -> Result<(Settings, bool)> {
    let mut threshold_changed = false;
    if let Some(offset) = req.day_start_offset_seconds {
        time::validate_day_start_offset(offset)?;
        set_raw(tx, KEY_DAY_START_OFFSET, &serde_json::to_value(offset)?, now_ms)?;
    }
    if let Some(tz) = &req.timezone {
        time::parse_timezone(tz)?;
        set_raw(tx, KEY_TIMEZONE, &serde_json::to_value(tz)?, now_ms)?;
    }
    if let Some(timer) = &req.default_task_timer {
        if let DefaultTaskTimer::FixedTimer { seconds } = timer
            && *seconds == 0
        {
            return Err(Error::invalid("default_task_timer fixed_timer seconds must be > 0"));
        }
        set_raw(tx, KEY_DEFAULT_TASK_TIMER, &serde_json::to_value(timer)?, now_ms)?;
    }
    if let Some(timer) = &req.default_small_tasks_timer {
        if let DefaultTaskTimer::FixedTimer { seconds } = timer
            && *seconds == 0
        {
            return Err(Error::invalid("default_small_tasks_timer fixed_timer seconds must be > 0"));
        }
        set_raw(
            tx,
            KEY_DEFAULT_SMALL_TASKS_TIMER,
            &serde_json::to_value(timer)?,
            now_ms,
        )?;
    }
    if let Some(secs) = req.default_break_secs {
        if secs == 0 {
            return Err(Error::invalid("default_break_secs must be > 0"));
        }
        set_raw(tx, KEY_DEFAULT_BREAK_SECS, &serde_json::to_value(secs)?, now_ms)?;
    }
    if let Some(threshold) = req.calendar_importance_threshold {
        if threshold > 3 {
            return Err(Error::invalid("calendar_importance_threshold must be in 0..=3"));
        }
        set_raw(
            tx,
            KEY_CALENDAR_IMPORTANCE_THRESHOLD,
            &serde_json::to_value(threshold)?,
            now_ms,
        )?;
        threshold_changed = true;
    }
    if let Some(zen) = req.zen_mode {
        set_raw(tx, KEY_ZEN_MODE, &serde_json::to_value(zen)?, now_ms)?;
    }
    if let Some(goal_secs) = req.small_tasks_daily_goal_secs {
        if let Some(secs) = goal_secs
            && secs == 0
        {
            return Err(Error::invalid("small_tasks_daily_goal_secs must be > 0 when set"));
        }
        set_raw(
            tx,
            KEY_SMALL_TASKS_DAILY_GOAL_SECS,
            &serde_json::to_value(goal_secs)?,
            now_ms,
        )?;
    }
    if let Some(checklist_id) = &req.free_time_checklist_id {
        if let Some(cid) = checklist_id {
            checklists::get(tx, cid)?;
        }
        set_raw(
            tx,
            KEY_FREE_TIME_CHECKLIST_ID,
            &serde_json::to_value(checklist_id)?,
            now_ms,
        )?;
    }
    if let Some(queue) = &req.default_quick_task_queue {
        set_raw(
            tx,
            KEY_DEFAULT_QUICK_TASK_QUEUE,
            &serde_json::to_value(queue)?,
            now_ms,
        )?;
    }
    if let Some(hide_inactive) = req.hide_inactive_goals {
        set_raw(
            tx,
            KEY_HIDE_INACTIVE_GOALS,
            &serde_json::to_value(hide_inactive)?,
            now_ms,
        )?;
    }

    let settings = load_settings(tx)?;
    Ok((settings, threshold_changed))
}

pub fn get_aumn_cal_cursor(conn: &Connection) -> Result<i64> {
    match get_raw(conn, KEY_AUMN_CAL_CURSOR_MS)? {
        Some(v) => Ok(v.as_i64().unwrap_or(0).max(0)),
        None => Ok(0),
    }
}

pub fn set_aumn_cal_cursor(tx: &Transaction<'_>, cursor_ms: i64, now_ms: i64) -> Result<()> {
    set_raw(
        tx,
        KEY_AUMN_CAL_CURSOR_MS,
        &serde_json::to_value(cursor_ms.max(0))?,
        now_ms,
    )
}

pub fn get_last_rollover_date(conn: &Connection) -> Result<Option<String>> {
    match get_raw(conn, KEY_LAST_ROLLOVER_DATE)? {
        Some(v) => Ok(v.as_str().map(str::to_owned)),
        None => Ok(None),
    }
}

pub fn set_last_rollover_date(tx: &Transaction<'_>, date: &str, now_ms: i64) -> Result<()> {
    set_raw(
        tx,
        KEY_LAST_ROLLOVER_DATE,
        &serde_json::to_value(date)?,
        now_ms,
    )
}
