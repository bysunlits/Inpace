use crate::{
    error::{Error, Result},
    store,
};
use anyhow::Context;
use inpace_core::{
    api::StreamEvent,
    ids::IntervalId,
    model::{IntervalTarget, TimerState},
    timer,
};
use rusqlite::{Connection, Transaction, TransactionBehavior, params};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::{broadcast, watch};

const MIGRATIONS: &[(i64, &str, &str)] = &[
    (
        1,
        "0001_init.sql",
        include_str!("../../../migrations/0001_init.sql"),
    ),
    (
        2,
        "0002_timeto_enhancements.sql",
        include_str!("../../../migrations/0002_timeto_enhancements.sql"),
    ),
];

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock after UNIX_EPOCH")
        .as_millis() as i64
}

#[derive(Clone)]
pub struct Db {
    inner: Arc<DbInner>,
}

struct DbInner {
    conn: Mutex<Connection>,
    changes_tx: broadcast::Sender<StreamEvent>,
    version_tx: watch::Sender<i64>,
}

impl Db {
    pub fn open(path: &Path, default_timezone: &str) -> anyhow::Result<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("create database directory {}", parent.display()))?;
        }
        let conn = Connection::open(path)
            .with_context(|| format!("open sqlite database {}", path.display()))?;
        Self::init(conn, default_timezone)
    }

    pub fn open_in_memory(default_timezone: &str) -> anyhow::Result<Self> {
        let conn = Connection::open_in_memory().context("open in-memory sqlite database")?;
        Self::init(conn, default_timezone)
    }

    fn init(mut conn: Connection, default_timezone: &str) -> anyhow::Result<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA foreign_keys = ON;
             PRAGMA synchronous = NORMAL;",
        )
        .context("configure SQLite pragmas")?;

        apply_migrations(&mut conn)?;
        bootstrap_invariants(&mut conn, default_timezone)?;

        let version = read_state_version(&conn)?;
        let (changes_tx, _) = broadcast::channel(256);
        let (version_tx, _) = watch::channel(version);
        Ok(Self {
            inner: Arc::new(DbInner {
                conn: Mutex::new(conn),
                changes_tx,
                version_tx,
            }),
        })
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<StreamEvent> {
        self.inner.changes_tx.subscribe()
    }

    pub fn subscribe_version(&self) -> watch::Receiver<i64> {
        self.inner.version_tx.subscribe()
    }

    pub async fn run<F, T>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&Db) -> Result<T> + Send + 'static,
        T: Send + 'static,
    {
        let db = self.clone();
        tokio::task::spawn_blocking(move || f(&db))
            .await
            .map_err(|e| Error::Internal(anyhow::anyhow!("blocking task panicked: {e}")))?
    }

    pub fn read<F, T>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&Connection) -> Result<T>,
    {
        let conn = self
            .inner
            .conn
            .lock()
            .map_err(|_| Error::Internal(anyhow::anyhow!("sqlite mutex poisoned")))?;
        f(&conn)
    }

    /// Runs an `IMMEDIATE` write transaction, bumps `state_version`, commits, and broadcasts an SSE `StreamEvent`.
    pub fn write<F, T>(&self, reason: &str, f: F) -> Result<(i64, i64, T)>
    where
        F: FnOnce(&Transaction<'_>, i64) -> Result<T>,
    {
        let (version, ts, value, event) = {
            let mut conn = self
                .inner
                .conn
                .lock()
                .map_err(|_| Error::Internal(anyhow::anyhow!("sqlite mutex poisoned")))?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let ts = now_ms();
            let value = f(&tx, ts)?;
            let version = bump_state_version(&tx, ts)?;
            let active_interval = store::intervals::get_active(&tx)?;
            let projected = timer::project_timer(
                active_interval.time_ms,
                ts,
                &active_interval.timer_state,
            );
            tx.commit()?;
            let event = StreamEvent {
                state_version: version,
                server_now_ms: ts,
                reason: reason.to_owned(),
                active: inpace_core::api::ActiveIntervalView {
                    interval: active_interval,
                    projected,
                },
            };
            (version, ts, value, event)
        };
        let _ = self.inner.version_tx.send(version);
        let _ = self.inner.changes_tx.send(event);
        Ok((version, ts, value))
    }

    /// Runs an `IMMEDIATE` write transaction that only bumps `state_version` and broadcasts SSE if `changed == true`.
    pub fn write_if_changed<F, T>(&self, reason: &str, f: F) -> Result<(i64, i64, bool, T)>
    where
        F: FnOnce(&Transaction<'_>, i64) -> Result<(bool, T)>,
    {
        let (version, ts, changed, value, event) = {
            let mut conn = self
                .inner
                .conn
                .lock()
                .map_err(|_| Error::Internal(anyhow::anyhow!("sqlite mutex poisoned")))?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let ts = now_ms();
            let (changed, value) = f(&tx, ts)?;
            let (version, event) = if changed {
                let version = bump_state_version(&tx, ts)?;
                let active_interval = store::intervals::get_active(&tx)?;
                let projected = timer::project_timer(
                    active_interval.time_ms,
                    ts,
                    &active_interval.timer_state,
                );
                let event = StreamEvent {
                    state_version: version,
                    server_now_ms: ts,
                    reason: reason.to_owned(),
                    active: inpace_core::api::ActiveIntervalView {
                        interval: active_interval,
                        projected,
                    },
                };
                (version, Some(event))
            } else {
                (read_state_version(&tx)?, None)
            };
            tx.commit()?;
            (version, ts, changed, value, event)
        };
        if let Some(event) = event {
            let _ = self.inner.version_tx.send(version);
            let _ = self.inner.changes_tx.send(event);
        }
        Ok((version, ts, changed, value))
    }

    /// Exports a full JSON backup snapshot of all domain tables.
    pub fn export_backup_json(&self) -> Result<Value> {
        self.read(|conn| {
            let now = now_ms();
            let state_version = read_state_version(conn)?;
            let intervals = store::intervals::list_all(conn)?;
            let goals = store::goals::list_all(conn)?;
            let tasks = store::tasks::list_all(conn)?;
            let calendar_markers = store::tasks::list_calendar_markers(conn)?;
            let checklists = store::checklists::list_all_views(conn)?;
            let repeatings = store::repeatings::list_all(conn)?;
            let shortcuts = store::shortcuts::list_all(conn)?;
            let note_folders = store::notes::list_folders(conn)?;
            let notes = store::notes::list_notes(conn, None)?;
            let kv = store::settings::list_raw_kv(conn)?;
            let settings = store::settings::load_settings(conn)?;
            Ok(json!({
                "schema_version": MIGRATIONS.last().map(|m| m.0).unwrap_or(1),
                "exported_at_ms": now,
                "state_version": state_version,
                "settings": settings,
                "kv": kv,
                "intervals": intervals,
                "goals": goals,
                "tasks": tasks,
                "calendar_markers": calendar_markers,
                "checklists": checklists,
                "repeatings": repeatings,
                "shortcuts": shortcuts,
                "note_folders": note_folders,
                "notes": notes,
            }))
        })
    }
}

fn apply_migrations(conn: &mut Connection) -> anyhow::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at_ms INTEGER NOT NULL
        );",
    )
    .context("create schema_migrations table")?;

    for &(version, name, sql) in MIGRATIONS {
        let applied: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
            [version],
            |row| row.get(0),
        )?;
        if applied {
            continue;
        }
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(sql)
            .with_context(|| format!("apply migration {version} ({name})"))?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at_ms) VALUES (?1, ?2, ?3)",
            params![version, name, now_ms()],
        )?;
        tx.commit()?;
        tracing::info!(version, name, "applied SQLite migration");
    }
    Ok(())
}

/// Ensures the global 24/7 continuous timeflow always has at least one cutpoint (`FreeTime`)
/// and seeds default timezone in KV if unset.
fn bootstrap_invariants(conn: &mut Connection, default_timezone: &str) -> anyhow::Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let ts = now_ms();

    // Seed default timezone in KV if not already stored.
    let tz_exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM kv WHERE key = 'timezone')",
        [],
        |row| row.get(0),
    )?;
    if !tz_exists {
        tx.execute(
            "INSERT INTO kv (key, value_json, updated_at_ms) VALUES ('timezone', ?1, ?2)",
            params![serde_json::to_string(default_timezone)?, ts],
        )?;
    }

    // Bootstrap the continuous 24/7 timeflow with FreeTime so there is never an IDLE/empty state.
    let interval_count: i64 = tx.query_row("SELECT COUNT(*) FROM intervals", [], |row| row.get(0))?;
    if interval_count == 0 {
        let id = IntervalId::new();
        let target = IntervalTarget::FreeTime;
        let timer_state = TimerState::Stopwatch { start_secs: 0 };
        tx.execute(
            "INSERT INTO intervals (id, time_ms, target_kind, target_id, target_json, timer_state_json, note, updated_by)
             VALUES (?1, ?2, 'free_time', NULL, ?3, ?4, '', 'system')",
            params![
                id.as_str(),
                ts,
                serde_json::to_string(&target)?,
                serde_json::to_string(&timer_state)?,
            ],
        )?;
    }

    tx.commit()?;
    Ok(())
}

pub fn read_state_version(conn: &Connection) -> Result<i64> {
    let val: String = conn.query_row(
        "SELECT value FROM meta WHERE key = 'state_version'",
        [],
        |row| row.get(0),
    )?;
    val.parse::<i64>()
        .map_err(|e| Error::Internal(anyhow::anyhow!("invalid state_version in meta: {e}")))
}

pub fn check_expected_state_version(conn: &Connection, expected: Option<i64>) -> Result<()> {
    if let Some(exp) = expected {
        let cur = read_state_version(conn)?;
        if exp != cur {
            return Err(Error::state_version_conflict(cur));
        }
    }
    Ok(())
}

fn bump_state_version(tx: &Transaction<'_>, ts: i64) -> Result<i64> {
    let cur = read_state_version(tx)?;
    let next = cur + 1;
    tx.execute(
        "UPDATE meta SET value = ?1 WHERE key = 'state_version'",
        [next.to_string()],
    )?;
    tx.execute(
        "UPDATE meta SET value = ?1 WHERE key = 'last_change_ms'",
        [ts.to_string()],
    )?;
    Ok(next)
}
