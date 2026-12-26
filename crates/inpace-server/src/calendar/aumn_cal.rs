use crate::{
    config::AumnCalConfig,
    db::{self, Db},
    error::{Error, Result},
    store::{
        settings,
        tasks::{self, UpsertCalendarTask},
    },
};
use futures_util::StreamExt;
use inpace_core::{
    api::CalendarSyncStatus,
    ids::{CalendarMarkerId, TaskId},
    model::{CalendarItemKind, CalendarMarker, TaskSource, TaskStatus},
};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::watch;

pub const PROVIDER_AUMN_CAL: &str = "aumn_cal";
pub const AUMN_CAL_READONLY_SOURCE: &str = "google_readonly";

#[derive(Clone, Debug, Deserialize)]
pub struct AumnCalChanges {
    pub cursor_ms: i64,
    #[serde(default)]
    pub events: Vec<AumnCalEvent>,
    #[serde(default)]
    pub todos: Vec<AumnCalTodo>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct AumnCalEvent {
    pub id: String,
    #[serde(default)]
    pub source: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_category")]
    pub category: String,
    #[serde(default = "default_event_kind")]
    pub event_kind: String,
    #[serde(default)]
    pub all_day: bool,
    pub start_at_ms: Option<i64>,
    pub end_at_ms: Option<i64>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    #[serde(default = "default_priority")]
    pub priority: u8,
    pub status: String,
    pub version: i64,
    #[serde(default)]
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct AumnCalTodo {
    pub id: String,
    #[serde(default)]
    pub source: String,
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default = "default_list_slug")]
    pub list_slug: String,
    pub due_date: Option<String>,
    pub due_at_ms: Option<i64>,
    #[serde(default = "default_priority")]
    pub priority: u8,
    pub status: String,
    pub completed_at_ms: Option<i64>,
    pub version: i64,
    #[serde(default)]
    pub updated_at_ms: i64,
}

#[derive(Serialize)]
struct AumnCalActionBody {
    version: i64,
}

#[derive(Deserialize)]
struct AumnCalStreamPayload {
    cursor_ms: Option<i64>,
}

#[derive(Clone, Debug)]
pub struct WritebackOutcome {
    pub remote_version: i64,
    pub completed_at_ms: Option<i64>,
}

#[derive(Clone, Debug, Default)]
struct SyncRuntimeState {
    connected: bool,
    last_sync_ms: Option<i64>,
    last_error: Option<String>,
}

#[derive(Clone)]
pub struct AumnCalClient {
    config: AumnCalConfig,
    http: Client,
    state: Arc<Mutex<SyncRuntimeState>>,
}

impl AumnCalClient {
    pub fn new(config: AumnCalConfig) -> anyhow::Result<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()?;
        Ok(Self {
            config,
            http,
            state: Arc::new(Mutex::new(SyncRuntimeState::default())),
        })
    }

    pub fn is_enabled(&self) -> bool {
        self.config.enabled
    }

    fn base_url(&self) -> &str {
        self.config.base_url.trim_end_matches('/')
    }

    fn auth_header(&self) -> Result<String> {
        let token = self
            .config
            .token
            .as_deref()
            .filter(|t| !t.trim().is_empty())
            .ok_or_else(|| Error::Unavailable("aumn-cal token is not configured".into()))?;
        Ok(format!("Bearer {token}"))
    }

    pub fn status(&self, db: &Db) -> Result<CalendarSyncStatus> {
        let cursor_ms = db.read(settings::get_aumn_cal_cursor)?;
        let st = self
            .state
            .lock()
            .map_err(|_| Error::Internal(anyhow::anyhow!("sync state mutex poisoned")))?
            .clone();
        Ok(CalendarSyncStatus {
            enabled: self.config.enabled,
            provider: PROVIDER_AUMN_CAL.to_owned(),
            cursor_ms,
            connected: st.connected,
            last_sync_ms: st.last_sync_ms,
            last_error: st.last_error,
        })
    }

    fn record_sync_ok(&self, now_ms: i64) {
        if let Ok(mut st) = self.state.lock() {
            st.last_sync_ms = Some(now_ms);
            st.last_error = None;
        }
    }

    fn record_error(&self, err: impl ToString) {
        if let Ok(mut st) = self.state.lock() {
            st.last_error = Some(err.to_string());
        }
    }

    fn set_connected(&self, connected: bool) {
        if let Ok(mut st) = self.state.lock() {
            st.connected = connected;
        }
    }

    /// Executes an incremental pull via `GET /v1/sync?updated_since_ms=<cursor>` and applies
    /// changes atomically to SQLite.
    pub async fn sync_once(&self, db: &Db) -> Result<bool> {
        self.sync_once_with_options(db, false).await
    }

    /// Pulls changes from `aumn-cal`. When `full` is true, requests from `updated_since_ms=0`
    /// to idempotently reconcile every remote event and todo without losing cursor progress.
    pub async fn sync_once_with_options(&self, db: &Db, full: bool) -> Result<bool> {
        if !self.config.enabled {
            return Ok(false);
        }
        let stored_cursor_ms = db.run(|d| d.read(settings::get_aumn_cal_cursor)).await?;
        let request_since_ms = if full { 0 } else { stored_cursor_ms };
        let url = format!(
            "{}/v1/sync?updated_since_ms={request_since_ms}",
            self.base_url()
        );
        let auth = self.auth_header()?;

        let resp = self
            .http
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, auth)
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|e| {
                self.record_error(format!("sync request failed: {e}"));
                Error::Unavailable(format!("aumn-cal sync unreachable: {e}"))
            })?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            let msg = format!("aumn-cal /v1/sync returned {status}: {text}");
            self.record_error(&msg);
            return Err(Error::Unavailable(msg));
        }

        let changes: AumnCalChanges = resp.json().await.map_err(|e| {
            self.record_error(format!("invalid /v1/sync response: {e}"));
            Error::Unavailable(format!("invalid aumn-cal /v1/sync payload: {e}"))
        })?;

        let (_, ts, changed, _) = db
            .run(move |d| {
                d.write_if_changed("calendar_sync", |tx, now_ms| {
                    let changed = apply_changes_tx(tx, &changes, stored_cursor_ms, now_ms)?;
                    Ok((changed, ()))
                })
            })
            .await?;

        self.record_sync_ok(ts);
        Ok(changed)
    }

    /// Spawns the background SSE subscription (`GET /v1/sync/stream`) + periodic fallback sync loop.
    pub fn spawn(
        self,
        db: Db,
        mut stop: watch::Receiver<bool>,
    ) -> Option<tokio::task::JoinHandle<()>> {
        if !self.config.enabled {
            return None;
        }
        Some(tokio::spawn(async move {
            let mut backoff_secs = 1u64;
            let fallback_interval = Duration::from_secs(self.config.poll_fallback_secs.max(30));

            loop {
                if *stop.borrow() {
                    break;
                }

                // Initial catch-up pull before listening on stream.
                match self.sync_once(&db).await {
                    Ok(_) => backoff_secs = 1,
                    Err(err) => {
                        tracing::warn!(%err, "aumn-cal initial sync failed");
                    }
                }

                let cursor_ms = db
                    .run(|d| d.read(settings::get_aumn_cal_cursor))
                    .await
                    .unwrap_or(0);

                match self
                    .stream_until_disconnect(&db, cursor_ms, fallback_interval, &mut stop)
                    .await
                {
                    Ok(()) => {
                        self.set_connected(false);
                        if *stop.borrow() {
                            break;
                        }
                        backoff_secs = 1;
                    }
                    Err(err) => {
                        self.set_connected(false);
                        self.record_error(&err);
                        tracing::warn!(%err, backoff_secs, "aumn-cal SSE stream disconnected");
                    }
                }

                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                    _ = stop.changed() => {
                        if *stop.borrow() {
                            break;
                        }
                    }
                }
                backoff_secs = (backoff_secs * 2).min(30);
            }
            self.set_connected(false);
        }))
    }

    async fn stream_until_disconnect(
        &self,
        db: &Db,
        initial_cursor_ms: i64,
        fallback_interval: Duration,
        stop: &mut watch::Receiver<bool>,
    ) -> Result<()> {
        let url = format!(
            "{}/v1/sync/stream?updated_since_ms={initial_cursor_ms}",
            self.base_url()
        );
        let auth = self.auth_header()?;
        let resp = self
            .http
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, auth)
            .header(reqwest::header::ACCEPT, "text/event-stream")
            .header("Last-Event-ID", initial_cursor_ms.to_string())
            .send()
            .await
            .map_err(|e| Error::Unavailable(format!("aumn-cal stream connect failed: {e}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(Error::Unavailable(format!(
                "aumn-cal /v1/sync/stream returned {status}: {text}"
            )));
        }

        self.set_connected(true);
        let mut bytes_stream = resp.bytes_stream();
        let mut buffer = String::new();
        let mut current_event: Option<String> = None;
        let mut current_data = String::new();
        let mut fallback = tokio::time::interval(fallback_interval);
        fallback.tick().await; // consume immediate first tick

        loop {
            tokio::select! {
                _ = stop.changed() => {
                    if *stop.borrow() {
                        return Ok(());
                    }
                }
                _ = fallback.tick() => {
                    if let Err(err) = self.sync_once(db).await {
                        tracing::warn!(%err, "aumn-cal fallback sync failed");
                    }
                }
                chunk = bytes_stream.next() => {
                    let Some(chunk) = chunk else {
                        return Ok(());
                    };
                    let bytes = chunk.map_err(|e| Error::Unavailable(format!("SSE read error: {e}")))?;
                    let text = String::from_utf8_lossy(&bytes);
                    buffer.push_str(&text);

                    while let Some(pos) = buffer.find('\n') {
                        let line = buffer[..pos].trim_end_matches('\r').to_owned();
                        buffer.drain(..=pos);

                        if line.is_empty() {
                            // End of one SSE event frame.
                            let is_change = current_event.as_deref() == Some("change")
                                || (!current_data.is_empty() && current_event.is_none());
                            if is_change {
                                let should_pull = serde_json::from_str::<AumnCalStreamPayload>(&current_data)
                                    .ok()
                                    .and_then(|p| p.cursor_ms)
                                    .map(|remote_cursor| {
                                        let local = db.read(settings::get_aumn_cal_cursor).unwrap_or(0);
                                        remote_cursor > local
                                    })
                                    .unwrap_or(true);
                                if should_pull
                                    && let Err(err) = self.sync_once(db).await
                                {
                                    tracing::warn!(%err, "aumn-cal sync after SSE change failed");
                                }
                            }
                            current_event = None;
                            current_data.clear();
                        } else if line.starts_with(':') {
                            // Keep-alive comment
                        } else if let Some(ev) = line.strip_prefix("event:") {
                            current_event = Some(ev.trim().to_owned());
                        } else if let Some(data) = line.strip_prefix("data:") {
                            if !current_data.is_empty() {
                                current_data.push('\n');
                            }
                            current_data.push_str(data.trim());
                        }
                    }
                }
            }
        }
    }

    /// Writes back a `complete`, `reopen`, or `dismiss` action on a calendar-sourced task
    /// using `remote_version` optimistic locking.
    ///
    /// On `409 Conflict`, immediately fetches the latest remote object, refreshes our local
    /// mirrored task in SQLite, broadcasts SSE, and returns `Error::calendar_conflict` with
    /// the refreshed `TaskView`.
    pub async fn writeback_task_action(
        &self,
        db: &Db,
        local_task_id: &TaskId,
        item_kind: CalendarItemKind,
        remote_id: &str,
        remote_version: i64,
        expected_title: &str,
        action: TaskStatus,
    ) -> Result<WritebackOutcome> {
        if !self.config.enabled {
            return Err(Error::Unavailable(
                "calendar backend (aumn-cal) is not enabled; cannot write back calendar task".into(),
            ));
        }
        let auth = self.auth_header()?;

        match item_kind {
            CalendarItemKind::Todo => {
                let remote_action = match action {
                    TaskStatus::Completed => "complete",
                    TaskStatus::Open => "reopen",
                    TaskStatus::Dismissed => "cancel",
                };
                let url = format!("{}/v1/todos/{remote_id}/{remote_action}", self.base_url());
                let resp = self
                    .http
                    .post(&url)
                    .header(reqwest::header::AUTHORIZATION, &auth)
                    .json(&AumnCalActionBody {
                        version: remote_version,
                    })
                    .timeout(Duration::from_secs(15))
                    .send()
                    .await
                    .map_err(|e| {
                        Error::Unavailable(format!("aumn-cal writeback unreachable: {e}"))
                    })?;

                match resp.status() {
                    status if status.is_success() => {
                        let todo: AumnCalTodo = resp.json().await.map_err(|e| {
                            Error::Unavailable(format!("invalid aumn-cal todo response: {e}"))
                        })?;
                        Ok(WritebackOutcome {
                            remote_version: todo.version,
                            completed_at_ms: todo.completed_at_ms,
                        })
                    }
                    StatusCode::CONFLICT => {
                        let latest = self
                            .refresh_single_todo(db, local_task_id, remote_id, &auth)
                            .await?;
                        if let Some(ref tv) = latest
                            && tv.task.status == action
                            && tv.task.title == expected_title
                            && let TaskSource::Calendar { remote_version: latest_ver, .. } = tv.task.source
                        {
                            return Ok(WritebackOutcome {
                                remote_version: latest_ver,
                                completed_at_ms: tv.task.completed_at_ms,
                            });
                        }
                        Err(Error::calendar_conflict(
                            "calendar todo changed remotely (409 Conflict); latest state fetched",
                            latest,
                        ))
                    }
                    StatusCode::NOT_FOUND => {
                        Err(Error::NotFound("remote calendar todo"))
                    }
                    status => {
                        let text = resp.text().await.unwrap_or_default();
                        Err(Error::Unavailable(format!(
                            "aumn-cal todo {remote_action} failed ({status}): {text}"
                        )))
                    }
                }
            }
            CalendarItemKind::Event => {
                match action {
                    TaskStatus::Dismissed => {
                        let url = format!("{}/v1/events/{remote_id}/cancel", self.base_url());
                        let resp = self
                            .http
                            .post(&url)
                            .header(reqwest::header::AUTHORIZATION, &auth)
                            .json(&AumnCalActionBody {
                                version: remote_version,
                            })
                            .timeout(Duration::from_secs(15))
                            .send()
                            .await
                            .map_err(|e| {
                                Error::Unavailable(format!("aumn-cal event cancel unreachable: {e}"))
                            })?;
                        match resp.status() {
                            status if status.is_success() => {
                                let event: AumnCalEvent = resp.json().await.map_err(|e| {
                                    Error::Unavailable(format!(
                                        "invalid aumn-cal event response: {e}"
                                    ))
                                })?;
                                Ok(WritebackOutcome {
                                    remote_version: event.version,
                                    completed_at_ms: None,
                                })
                            }
                            StatusCode::CONFLICT => {
                                let latest = self
                                    .refresh_single_event(db, local_task_id, remote_id, &auth)
                                    .await?;
                                if let Some(ref tv) = latest
                                    && tv.task.status == TaskStatus::Dismissed
                                    && tv.task.title == expected_title
                                    && let TaskSource::Calendar { remote_version: latest_ver, .. } = tv.task.source
                                {
                                    return Ok(WritebackOutcome {
                                        remote_version: latest_ver,
                                        completed_at_ms: None,
                                    });
                                }
                                Err(Error::calendar_conflict(
                                    "calendar event changed remotely (409 Conflict); latest state fetched",
                                    latest,
                                ))
                            }
                            StatusCode::NOT_FOUND => Err(Error::NotFound("remote calendar event")),
                            status => {
                                let text = resp.text().await.unwrap_or_default();
                                Err(Error::Unavailable(format!(
                                    "aumn-cal event cancel failed ({status}): {text}"
                                )))
                            }
                        }
                    }
                    TaskStatus::Completed | TaskStatus::Open => {
                        // aumn-cal calendar_events do not have a remote "complete" action;
                        // verify optimistic version against remote before committing local completion.
                        let url = format!("{}/v1/events/{remote_id}", self.base_url());
                        let resp = self
                            .http
                            .get(&url)
                            .header(reqwest::header::AUTHORIZATION, &auth)
                            .timeout(Duration::from_secs(15))
                            .send()
                            .await
                            .map_err(|e| {
                                Error::Unavailable(format!("aumn-cal event check unreachable: {e}"))
                            })?;
                        if resp.status() == StatusCode::NOT_FOUND {
                            return Err(Error::NotFound("remote calendar event"));
                        }
                        if !resp.status().is_success() {
                            let status = resp.status();
                            let text = resp.text().await.unwrap_or_default();
                            return Err(Error::Unavailable(format!(
                                "aumn-cal event fetch failed ({status}): {text}"
                            )));
                        }
                        let event: AumnCalEvent = resp.json().await.map_err(|e| {
                            Error::Unavailable(format!("invalid aumn-cal event response: {e}"))
                        })?;
                        if event.version != remote_version || event.status != "confirmed" {
                            let task_id_clone = local_task_id.clone();
                            let latest = db
                                .run(move |d| {
                                    let (_, ts, _, _) =
                                        d.write_if_changed("calendar_conflict_refresh", |tx, now_ms| {
                                            let threshold = settings::load_settings(tx)?
                                                .calendar_importance_threshold;
                                            let changed =
                                                apply_event_tx(tx, &event, threshold, now_ms)?;
                                            Ok((changed, ()))
                                        })?;
                                    d.read(|conn| tasks::view_single(conn, &task_id_clone, ts))
                                        .map(Some)
                                })
                                .await?;
                            return Err(Error::calendar_conflict(
                                "calendar event version changed remotely (409 Conflict); latest state fetched",
                                latest,
                            ));
                        }
                        Ok(WritebackOutcome {
                            remote_version: event.version,
                            completed_at_ms: if action == TaskStatus::Completed {
                                Some(db::now_ms())
                            } else {
                                None
                            },
                        })
                    }
                }
            }
        }
    }

    async fn refresh_single_todo(
        &self,
        db: &Db,
        local_task_id: &TaskId,
        remote_id: &str,
        auth: &str,
    ) -> Result<Option<inpace_core::api::TaskView>> {
        let url = format!("{}/v1/todos/{remote_id}", self.base_url());
        let resp = self
            .http
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, auth)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| Error::Unavailable(format!("failed to fetch latest remote todo: {e}")))?;
        if !resp.status().is_success() {
            return Ok(None);
        }
        let todo: AumnCalTodo = resp
            .json()
            .await
            .map_err(|e| Error::Unavailable(format!("invalid remote todo payload: {e}")))?;
        let task_id = local_task_id.clone();
        db.run(move |d| {
            let (_, ts, _, _) =
                d.write_if_changed("calendar_conflict_refresh", |tx, now_ms| {
                    let threshold = settings::load_settings(tx)?.calendar_importance_threshold;
                    let changed = apply_todo_tx(tx, &todo, threshold, now_ms)?;
                    Ok((changed, ()))
                })?;
            d.read(|conn| match tasks::load(conn, &task_id)? {
                Some(_) => tasks::view_single(conn, &task_id, ts).map(Some),
                None => Ok(None),
            })
        })
        .await
    }

    async fn refresh_single_event(
        &self,
        db: &Db,
        local_task_id: &TaskId,
        remote_id: &str,
        auth: &str,
    ) -> Result<Option<inpace_core::api::TaskView>> {
        let url = format!("{}/v1/events/{remote_id}", self.base_url());
        let resp = self
            .http
            .get(&url)
            .header(reqwest::header::AUTHORIZATION, auth)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| Error::Unavailable(format!("failed to fetch latest remote event: {e}")))?;
        if !resp.status().is_success() {
            return Ok(None);
        }
        let event: AumnCalEvent = resp
            .json()
            .await
            .map_err(|e| Error::Unavailable(format!("invalid remote event payload: {e}")))?;
        let task_id = local_task_id.clone();
        db.run(move |d| {
            let (_, ts, _, _) =
                d.write_if_changed("calendar_conflict_refresh", |tx, now_ms| {
                    let threshold = settings::load_settings(tx)?.calendar_importance_threshold;
                    let changed = apply_event_tx(tx, &event, threshold, now_ms)?;
                    Ok((changed, ()))
                })?;
            d.read(|conn| match tasks::load(conn, &task_id)? {
                Some(_) => tasks::view_single(conn, &task_id, ts).map(Some),
                None => Ok(None),
            })
        })
        .await
    }
}

/// Pure SQLite transaction helper applying an `AumnCalChanges` payload.
/// Exposed as `pub(crate)` so integration tests can verify exact sync rules directly.
pub(crate) fn apply_changes_tx(
    tx: &rusqlite::Transaction<'_>,
    changes: &AumnCalChanges,
    previous_cursor_ms: i64,
    now_ms: i64,
) -> Result<bool> {
    let threshold = settings::load_settings(tx)?.calendar_importance_threshold;
    let mut any_changed = false;

    for event in &changes.events {
        if apply_event_tx(tx, event, threshold, now_ms)? {
            any_changed = true;
        }
    }
    for todo in &changes.todos {
        if apply_todo_tx(tx, todo, threshold, now_ms)? {
            any_changed = true;
        }
    }

    let next_cursor = changes.cursor_ms.max(previous_cursor_ms);
    if next_cursor > previous_cursor_ms {
        settings::set_aumn_cal_cursor(tx, next_cursor, now_ms)?;
    }

    Ok(any_changed)
}

fn sanitize_remote_title(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn sanitize_remote_date(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    inpace_core::time::parse_date(s).ok().map(|d| d.to_string())
}

fn apply_event_tx(
    tx: &rusqlite::Transaction<'_>,
    event: &AumnCalEvent,
    importance_threshold: u8,
    now_ms: i64,
) -> Result<bool> {
    let title = sanitize_remote_title(&event.title, "(无标题日程)");
    let start_date = sanitize_remote_date(event.start_date.as_deref());
    let end_date = sanitize_remote_date(event.end_date.as_deref());
    let end_at_ms = match (event.start_at_ms, event.end_at_ms) {
        (Some(start), Some(end)) if end < start => Some(start),
        (_, end) => end,
    };

    if event.source == AUMN_CAL_READONLY_SOURCE {
        // Read-only mirrored calendars (e.g. holidays) are display markers only, never executable tasks.
        if event.status == "confirmed" {
            return tasks::upsert_calendar_marker(
                tx,
                CalendarMarker {
                    id: CalendarMarkerId::new(),
                    provider: PROVIDER_AUMN_CAL.to_owned(),
                    remote_id: event.id.clone(),
                    title,
                    start_at_ms: event.start_at_ms,
                    end_at_ms,
                    start_date,
                    end_date,
                    all_day: event.all_day,
                    category: event.category.clone(),
                    updated_at_ms: now_ms,
                },
            );
        } else {
            return tasks::delete_calendar_marker(tx, PROVIDER_AUMN_CAL, &event.id);
        }
    }

    match event.status.as_str() {
        "confirmed" => {
            let (changed, _) = tasks::upsert_calendar_task(
                tx,
                UpsertCalendarTask {
                    provider: PROVIDER_AUMN_CAL.to_owned(),
                    item_kind: CalendarItemKind::Event,
                    remote_id: event.id.clone(),
                    remote_version: event.version,
                    remote_priority: Some(event.priority),
                    remote_category: Some(event.category.clone()),
                    remote_list_slug: None,
                    title,
                    notes: event.description.clone(),
                    start_at_ms: event.start_at_ms,
                    end_at_ms,
                    due_date: start_date,
                    due_at_ms: None,
                    all_day: event.all_day,
                    status: TaskStatus::Open,
                    completed_at_ms: None,
                },
                importance_threshold,
                now_ms,
            )?;
            Ok(changed)
        }
        // Unconfirmed proposals ("tentative") are filtered out; cancelled/dismissed dismiss any mirror.
        "tentative" | "cancelled" | "dismissed" => tasks::dismiss_calendar_task_if_exists(
            tx,
            PROVIDER_AUMN_CAL,
            CalendarItemKind::Event,
            &event.id,
            event.version,
            now_ms,
        ),
        _ => Ok(false),
    }
}

fn apply_todo_tx(
    tx: &rusqlite::Transaction<'_>,
    todo: &AumnCalTodo,
    importance_threshold: u8,
    now_ms: i64,
) -> Result<bool> {
    let title = sanitize_remote_title(&todo.title, "(无标题待办)");
    let due_date = sanitize_remote_date(todo.due_date.as_deref());

    match todo.status.as_str() {
        "todo" | "done" => {
            let status = if todo.status == "done" {
                TaskStatus::Completed
            } else {
                TaskStatus::Open
            };
            let (changed, _) = tasks::upsert_calendar_task(
                tx,
                UpsertCalendarTask {
                    provider: PROVIDER_AUMN_CAL.to_owned(),
                    item_kind: CalendarItemKind::Todo,
                    remote_id: todo.id.clone(),
                    remote_version: todo.version,
                    remote_priority: Some(todo.priority),
                    remote_category: None,
                    remote_list_slug: Some(todo.list_slug.clone()),
                    title,
                    notes: todo.notes.clone(),
                    start_at_ms: None,
                    end_at_ms: None,
                    due_date: due_date.clone(),
                    due_at_ms: todo.due_at_ms,
                    all_day: due_date.is_some() && todo.due_at_ms.is_none(),
                    status,
                    completed_at_ms: todo.completed_at_ms,
                },
                importance_threshold,
                now_ms,
            )?;
            Ok(changed)
        }
        // Unconfirmed proposals ("tentative") are filtered out; cancelled/dismissed dismiss any mirror.
        "tentative" | "cancelled" | "dismissed" => tasks::dismiss_calendar_task_if_exists(
            tx,
            PROVIDER_AUMN_CAL,
            CalendarItemKind::Todo,
            &todo.id,
            todo.version,
            now_ms,
        ),
        _ => Ok(false),
    }
}

fn default_category() -> String {
    "general".into()
}

fn default_event_kind() -> String {
    "span".into()
}

fn default_list_slug() -> String {
    "inbox".into()
}

fn default_priority() -> u8 {
    2
}
