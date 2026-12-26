use crate::{
    auth::{Actor, Auth},
    calendar::{AumnCalClient, PROVIDER_AUMN_CAL},
    config::Config,
    db::{self, Db},
    error::{Error, Result},
    scheduler,
    store::{
        checklists, goals, intervals, notes, repeatings, settings, shortcuts, snapshot, tasks,
    },
};
use anyhow::Context;
use axum::{
    Extension, Json, Router,
    extract::{FromRequest, Path, RawQuery, Request, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{Event as SseEvent, KeepAlive, Sse},
    },
    routing::{get, patch, post},
};
use inpace_core::{
    api::{
        BreakRequest, CreateChecklistItemRequest, CreateChecklistRequest, CreateGoalRequest,
        CreateNoteFolderRequest, CreateNoteRequest, CreateRepeatingRequest, CreateShortcutRequest,
        CreateTaskRequest, DeleteResponse, GoalCounterRequest, GoalOverrideRequest, ItemEnvelope,
        ListEnvelope, LoginRequest, PatchSettingsRequest, ResumeRequest, SessionResponse,
        StarterTemplateResponse, SwitchRequest, SwitchResponse, SwitchTarget, TaskActionRequest,
        TaskFilterQuery, TaskMutationResponse, UpdateChecklistItemRequest, UpdateChecklistRequest,
        UpdateGoalRequest, UpdateIntervalNoteRequest, UpdateNoteFolderRequest, UpdateNoteRequest,
        UpdateRepeatingRequest, UpdateShortcutRequest, UpdateTaskRequest,
    },
    ids::{
        ChecklistId, ChecklistItemId, GoalId, IntervalId, NoteFolderId, NoteId, RepeatingId,
        ShortcutId, TaskId,
    },
    model::{IntervalTarget, TaskSource, TaskStatus},
    timer,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{convert::Infallible, time::Duration};
use tokio::{net::TcpListener, sync::watch};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::ServeDir,
};

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub config: Config,
    pub auth: Auth,
    pub calendar: AumnCalClient,
    pub stopping: watch::Sender<bool>,
}

impl AppState {
    pub fn new(db: Db, config: Config) -> anyhow::Result<Self> {
        let auth = Auth::from_config(&config.auth);
        let calendar = AumnCalClient::new(config.calendar.aumn_cal.clone())?;
        let (stopping, _) = watch::channel(false);
        Ok(Self {
            db,
            config,
            auth,
            calendar,
            stopping,
        })
    }
}

pub fn router(state: AppState) -> Router {
    let api = Router::new()
        .route("/v1/snapshot", get(get_snapshot))
        .route("/v1/stream", get(event_stream))
        .route("/v1/intervals/active", get(get_active_interval))
        .route("/v1/intervals/switch", post(switch_interval))
        .route("/v1/intervals/break", post(start_break))
        .route("/v1/intervals/resume", post(resume_break))
        .route("/v1/intervals/{id}", patch(update_interval_note))
        .route("/v1/timeline", get(get_timeline))
        .route("/v1/stats", get(get_stats))
        .route("/v1/goals", get(list_goals).post(create_goal))
        .route("/v1/goals/{id}", patch(update_goal).delete(delete_goal))
        .route("/v1/goals/{id}/override", post(override_goal))
        .route("/v1/goals/{id}/counter", post(adjust_goal_counter))
        .route(
            "/v1/builtin/small-tasks/override",
            post(override_small_tasks),
        )
        .route("/v1/tasks", get(list_tasks).post(create_task))
        .route(
            "/v1/tasks/{id}",
            get(get_task).patch(update_task).delete(delete_task),
        )
        .route("/v1/tasks/{id}/complete", post(complete_task))
        .route("/v1/tasks/{id}/reopen", post(reopen_task))
        .route("/v1/tasks/{id}/dismiss", post(dismiss_task))
        .route("/v1/calendar/status", get(calendar_status))
        .route("/v1/calendar/sync", post(calendar_sync_now))
        .route("/v1/calendar/markers", get(list_calendar_markers))
        .route("/v1/checklists", get(list_checklists).post(create_checklist))
        .route(
            "/v1/checklists/{id}",
            get(get_checklist)
                .patch(update_checklist)
                .delete(delete_checklist),
        )
        .route("/v1/checklists/{id}/items", post(create_checklist_item))
        .route(
            "/v1/checklist-items/{id}",
            patch(update_checklist_item).delete(delete_checklist_item),
        )
        .route("/v1/repeatings", get(list_repeatings).post(create_repeating))
        .route(
            "/v1/repeatings/{id}",
            patch(update_repeating).delete(delete_repeating),
        )
        .route("/v1/shortcuts", get(list_shortcuts).post(create_shortcut))
        .route(
            "/v1/shortcuts/{id}",
            patch(update_shortcut).delete(delete_shortcut),
        )
        .route(
            "/v1/note-folders",
            get(list_note_folders).post(create_note_folder),
        )
        .route(
            "/v1/note-folders/{id}",
            patch(update_note_folder).delete(delete_note_folder),
        )
        .route("/v1/notes", get(list_notes).post(create_note))
        .route("/v1/notes/{id}", patch(update_note).delete(delete_note))
        .route("/v1/settings", get(get_settings).patch(patch_settings))
        .route(
            "/v1/kv/{key}",
            get(get_kv).put(put_kv).delete(delete_kv),
        )
        .route("/v1/admin/rollover", post(trigger_rollover))
        .route("/v1/admin/starter-template", post(apply_starter_template))
        .route("/v1/admin/backup", get(download_backup))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_auth));

    let mut app = Router::new()
        .merge(api)
        .route("/healthz", get(health))
        .route("/auth/login", post(auth_login))
        .route("/auth/session", get(auth_session))
        .route("/auth/logout", post(auth_logout));

    if let Some(dir) = state
        .config
        .static_dir
        .as_ref()
        .filter(|p| p.is_dir())
    {
        app = app.fallback_service(ServeDir::new(dir).append_index_html_on_directories(true));
    } else {
        app = app
            .route("/", get(service_root))
            .fallback(|| async { Error::NotFound("endpoint") });
    }

    let cors = build_cors(&state.config.cors_origins);
    app.layer(cors).with_state(state)
}

fn build_cors(configured_origins: &[String]) -> CorsLayer {
    let extra: Vec<String> = configured_origins.to_vec();
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin: &HeaderValue, _| {
            let Ok(s) = origin.to_str() else {
                return false;
            };
            s == "http://tauri.localhost"
                || s == "https://tauri.localhost"
                || s == "tauri://localhost"
                || s.starts_with("http://localhost:")
                || s.starts_with("http://127.0.0.1:")
                || s == "http://localhost"
                || s == "http://127.0.0.1"
                || extra.iter().any(|allowed| allowed == s)
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
            header::HeaderName::from_static("last-event-id"),
        ])
        .allow_credentials(true)
}

pub async fn serve(config: Config) -> anyhow::Result<()> {
    let db = Db::open(&config.database, &config.timezone)?;
    let state = AppState::new(db.clone(), config.clone())?;
    let stop = state.stopping.clone();
    let mut shutdown_rx = stop.subscribe();

    let calendar_handle = state
        .calendar
        .clone()
        .spawn(db.clone(), stop.subscribe());
    let scheduler_handle = scheduler::spawn(db, config.backup.clone(), stop.subscribe());

    let listener = TcpListener::bind(config.listen)
        .await
        .with_context(|| format!("bind HTTP listener on {}", config.listen))?;
    tracing::info!(listen = %listener.local_addr()?, "inpace-server listening");

    let signal_stop = stop.clone();
    let signal_task = tokio::spawn(async move {
        let mut sigterm =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = sigterm.recv() => {}
        }
        signal_stop.send_replace(true);
        Ok::<_, std::io::Error>(())
    });

    let app = router(state);
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let _ = shutdown_rx.wait_for(|v| *v).await;
        })
        .await
        .context("axum serve failed")?;

    signal_task.abort();
    if let Some(handle) = calendar_handle {
        handle.abort();
    }
    scheduler_handle.abort();
    Ok(())
}

async fn require_auth(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Result<Response> {
    let actor = state.auth.authenticate(req.headers())?;
    req.extensions_mut().insert(actor);
    Ok(next.run(req).await)
}

pub struct Input<T>(pub T);

impl<S, T> FromRequest<S> for Input<T>
where
    S: Send + Sync,
    T: DeserializeOwned,
{
    type Rejection = Error;

    async fn from_request(req: Request, state: &S) -> Result<Self> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(value)| Self(value))
            .map_err(|e: JsonRejection| Error::invalid(e.body_text()))
    }
}

pub struct OptionalInput<T>(pub T);

impl<S, T> FromRequest<S> for OptionalInput<T>
where
    S: Send + Sync,
    T: DeserializeOwned + Default,
{
    type Rejection = Error;

    async fn from_request(req: Request, state: &S) -> Result<Self> {
        let bytes = axum::body::Bytes::from_request(req, state)
            .await
            .map_err(|e| Error::invalid(e.body_text()))?;
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(Self(T::default()));
        }
        serde_json::from_slice(&bytes)
            .map(Self)
            .map_err(Error::invalid)
    }
}

fn parse_query<T: DeserializeOwned>(raw: Option<String>) -> Result<T> {
    serde_urlencoded::from_str(raw.as_deref().unwrap_or("")).map_err(Error::invalid)
}

async fn service_root() -> impl IntoResponse {
    Json(json!({
        "service": "inpace-server",
        "version": env!("CARGO_PKG_VERSION"),
        "status": "ok",
        "api_base": "/v1",
        "stream": "/v1/stream",
        "health": "/healthz"
    }))
}

async fn health(State(state): State<AppState>, headers: HeaderMap) -> Result<impl IntoResponse> {
    let authed = state.auth.authenticate(&headers).is_ok();
    let cal = state.calendar.status(&state.db)?;
    if authed {
        let state_version = state.db.run(|d| d.read(db::read_state_version)).await?;
        Ok(Json(json!({
            "status": "ok",
            "server_now_ms": db::now_ms(),
            "state_version": state_version,
            "calendar": cal,
        })))
    } else {
        Ok(Json(json!({
            "status": "ok",
            "calendar_enabled": cal.enabled,
        })))
    }
}

async fn auth_login(
    State(state): State<AppState>,
    Input(req): Input<LoginRequest>,
) -> Result<Response> {
    if !state.auth.verify_token(req.token.trim()) {
        return Err(Error::Unauthorized);
    }
    let cookie = state.auth.issue_session_cookie()?;
    let body = Json(SessionResponse {
        authenticated: true,
        auth_enabled: state.auth.is_enabled(),
        actor: Some("web".to_owned()),
    });
    let mut resp = body.into_response();
    resp.headers_mut().insert(header::SET_COOKIE, cookie);
    Ok(resp)
}

async fn auth_session(State(state): State<AppState>, headers: HeaderMap) -> impl IntoResponse {
    match state.auth.authenticate(&headers) {
        Ok(actor) => Json(SessionResponse {
            authenticated: true,
            auth_enabled: state.auth.is_enabled(),
            actor: Some(actor.name),
        }),
        Err(_) => Json(SessionResponse {
            authenticated: false,
            auth_enabled: state.auth.is_enabled(),
            actor: None,
        }),
    }
}

async fn auth_logout(State(state): State<AppState>) -> Response {
    let mut resp = Json(SessionResponse {
        authenticated: false,
        auth_enabled: state.auth.is_enabled(),
        actor: None,
    })
    .into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, state.auth.clear_session_cookie());
    resp
}

// --- Snapshot & SSE Stream ---

async fn get_snapshot(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let snap = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| snapshot::build_snapshot(conn, now))
        })
        .await?;
    Ok(Json(snap))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StreamQuery {
    since_version: Option<i64>,
}

async fn event_stream(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Result<impl IntoResponse> {
    let query: StreamQuery = parse_query(raw)?;
    let last_event_id = headers
        .get("last-event-id")
        .map(|h| {
            h.to_str()
                .map_err(Error::invalid)?
                .parse::<i64>()
                .map_err(Error::invalid)
        })
        .transpose()?;
    let since_version = last_event_id.or(query.since_version);

    let db = state.db.clone();
    let rx_events = db.subscribe_events();
    let rx_version = db.subscribe_version();
    let stopping = state.stopping.subscribe();

    // Always flush an initial SSE frame immediately so reverse proxies and fetch-based SSE
    // clients transition to `connected` in <1ms rather than waiting for the first keepalive.
    let current_ver = *rx_version.borrow();
    let needs_catchup = since_version != Some(current_ver);
    let initial_sent = false;

    let stream = futures_util::stream::unfold(
        (
            db,
            rx_events,
            rx_version,
            stopping,
            initial_sent,
            needs_catchup,
            since_version.unwrap_or(0),
        ),
        |(db, mut rx_events, mut rx_version, mut stopping, mut initial_sent, needs_catchup, mut last_sent)| async move {
            loop {
                if *stopping.borrow() {
                    return None;
                }
                if !initial_sent {
                    initial_sent = true;
                    if needs_catchup {
                        let Ok(ev) = build_current_stream_event(&db, "connected").await else {
                            return None;
                        };
                        last_sent = ev.state_version;
                        let sse = SseEvent::default()
                            .event("change")
                            .id(ev.state_version.to_string())
                            .data(serde_json::to_string(&ev).unwrap_or_default());
                        return Some((
                            Ok::<_, Infallible>(sse),
                            (db, rx_events, rx_version, stopping, initial_sent, needs_catchup, last_sent),
                        ));
                    } else {
                        let sse = SseEvent::default().comment("connected");
                        return Some((
                            Ok::<_, Infallible>(sse),
                            (db, rx_events, rx_version, stopping, initial_sent, needs_catchup, last_sent),
                        ));
                    }
                }

                tokio::select! {
                    res = stopping.changed() => {
                        if res.is_err() || *stopping.borrow() {
                            return None;
                        }
                    }
                    msg = rx_events.recv() => {
                        match msg {
                            Ok(ev) => {
                                if ev.state_version > last_sent {
                                    last_sent = ev.state_version;
                                    let sse = SseEvent::default()
                                        .event("change")
                                        .id(ev.state_version.to_string())
                                        .data(serde_json::to_string(&ev).unwrap_or_default());
                                    return Some((
                                        Ok::<_, Infallible>(sse),
                                        (db, rx_events, rx_version, stopping, initial_sent, needs_catchup, last_sent),
                                    ));
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                                if let Ok(ev) = build_current_stream_event(&db, "resync").await
                                    && ev.state_version > last_sent
                                {
                                    last_sent = ev.state_version;
                                    let sse = SseEvent::default()
                                        .event("change")
                                        .id(ev.state_version.to_string())
                                        .data(serde_json::to_string(&ev).unwrap_or_default());
                                    return Some((
                                        Ok::<_, Infallible>(sse),
                                        (db, rx_events, rx_version, stopping, initial_sent, needs_catchup, last_sent),
                                    ));
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
                        }
                    }
                    res = rx_version.changed() => {
                        if res.is_err() {
                            return None;
                        }
                        let v = *rx_version.borrow_and_update();
                        if v > last_sent
                            && let Ok(ev) = build_current_stream_event(&db, "state_changed").await
                        {
                            last_sent = ev.state_version;
                            let sse = SseEvent::default()
                                .event("change")
                                .id(ev.state_version.to_string())
                                .data(serde_json::to_string(&ev).unwrap_or_default());
                            return Some((
                                Ok::<_, Infallible>(sse),
                                (db, rx_events, rx_version, stopping, initial_sent, needs_catchup, last_sent),
                            ));
                        }
                    }
                }
            }
        },
    );

    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}

async fn build_current_stream_event(db: &Db, reason: &str) -> Result<inpace_core::api::StreamEvent> {
    let reason = reason.to_owned();
    db.run(move |d| {
        let now = db::now_ms();
        d.read(|conn| {
            let ver = db::read_state_version(conn)?;
            let active = intervals::get_active(conn)?;
            let projected = timer::project_timer(active.time_ms, now, &active.timer_state);
            Ok(inpace_core::api::StreamEvent {
                state_version: ver,
                server_now_ms: now,
                reason,
                active: inpace_core::api::ActiveIntervalView {
                    interval: active,
                    projected,
                },
            })
        })
    })
    .await
}

// --- Intervals / Timeflow ---

async fn get_active_interval(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                let state_version = db::read_state_version(conn)?;
                let interval = intervals::get_active(conn)?;
                let projected = timer::project_timer(interval.time_ms, now, &interval.timer_state);
                Ok(SwitchResponse {
                    state_version,
                    server_now_ms: now,
                    active: inpace_core::api::ActiveIntervalView {
                        interval,
                        projected,
                    },
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn switch_interval(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Input(req): Input<SwitchRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, active) = state
        .db
        .run(move |d| d.write("interval_switch", |tx, now| intervals::switch(tx, &req, now, &actor.name)))
        .await?;
    Ok(Json(SwitchResponse {
        state_version,
        server_now_ms,
        active,
    }))
}

async fn start_break(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    OptionalInput(req): OptionalInput<BreakRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, active) = state
        .db
        .run(move |d| d.write("interval_break", |tx, now| intervals::start_break(tx, &req, now, &actor.name)))
        .await?;
    Ok(Json(SwitchResponse {
        state_version,
        server_now_ms,
        active,
    }))
}

async fn resume_break(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    OptionalInput(req): OptionalInput<ResumeRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, active) = state
        .db
        .run(move |d| {
            d.write("interval_resume", |tx, now| {
                intervals::resume_from_break(tx, &req, now, &actor.name)
            })
        })
        .await?;
    Ok(Json(SwitchResponse {
        state_version,
        server_now_ms,
        active,
    }))
}

async fn update_interval_note(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
    Input(req): Input<UpdateIntervalNoteRequest>,
) -> Result<impl IntoResponse> {
    let id = IntervalId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("interval_update", |tx, now| {
                intervals::update_note(tx, &id, &req, now, &actor.name)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RangeQuery {
    from_ms: Option<i64>,
    to_ms: Option<i64>,
    all: Option<bool>,
}

async fn get_timeline(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> Result<impl IntoResponse> {
    let q: RangeQuery = parse_query(raw)?;
    let all = q.all.unwrap_or(false);
    let resp = state
        .db
        .run(move |d| {
            let now = db::now_ms();
            d.read(|conn| snapshot::build_timeline(conn, q.from_ms, q.to_ms, all, now))
        })
        .await?;
    Ok(Json(resp))
}

async fn get_stats(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> Result<impl IntoResponse> {
    let q: RangeQuery = parse_query(raw)?;
    let all = q.all.unwrap_or(false);
    let resp = state
        .db
        .run(move |d| {
            let now = db::now_ms();
            d.read(|conn| snapshot::build_stats(conn, q.from_ms, q.to_ms, all, now))
        })
        .await?;
    Ok(Json(resp))
}

// --- Goals ---

async fn list_goals(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ListEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    items: goals::list_views(conn, now)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn create_goal(
    State(state): State<AppState>,
    Input(req): Input<CreateGoalRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("goal_created", |tx, now| goals::create(tx, &req, now)))
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(ItemEnvelope {
            state_version,
            server_now_ms,
            item,
        }),
    ))
}

async fn update_goal(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateGoalRequest>,
) -> Result<impl IntoResponse> {
    let id = GoalId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("goal_updated", |tx, now| goals::update(tx, &id, &req, now)))
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn delete_goal(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = GoalId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("goal_deleted", |tx, _| goals::delete(tx, &id)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("goal"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

async fn override_goal(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<GoalOverrideRequest>,
) -> Result<impl IntoResponse> {
    let id = GoalId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("goal_override", |tx, now| {
                goals::set_manual_override(tx, &id, &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn adjust_goal_counter(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<GoalCounterRequest>,
) -> Result<impl IntoResponse> {
    let id = GoalId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("goal_counter", |tx, now| {
                goals::adjust_counter(tx, &id, &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn override_small_tasks(
    State(state): State<AppState>,
    Input(req): Input<GoalOverrideRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("small_tasks_override", |tx, now| {
                goals::set_builtin_override(tx, "small_tasks", &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

// --- Tasks ---

async fn list_tasks(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> Result<impl IntoResponse> {
    let filter: TaskFilterQuery = parse_query(raw)?;
    let resp = state
        .db
        .run(move |d| {
            let now = db::now_ms();
            d.read(|conn| {
                let state_version = db::read_state_version(conn)?;
                let cfg = settings::load_settings(conn)?;
                let tz = inpace_core::time::parse_timezone(&cfg.timezone)?;
                let logical_day =
                    inpace_core::time::logical_date(now, &tz, cfg.day_start_offset_seconds)?;
                let (day_start, day_end) = inpace_core::time::logical_day_bounds(
                    logical_day,
                    &tz,
                    cfg.day_start_offset_seconds,
                )?;
                let day_spans = intervals::spans_in_range(conn, day_start, day_end, now)?;
                let day_usage = inpace_core::rules::aggregate_usage(&day_spans, day_start, day_end);
                let lifetime = intervals::task_lifetime_tracked_secs(conn, now)?;

                let items = tasks::list_all(conn)?
                    .into_iter()
                    .filter(|t| filter.status.is_none_or(|s| t.status == s))
                    .filter(|t| filter.placement.is_none_or(|p| t.placement() == p))
                    .map(|t| tasks::build_task_view(conn, t, &day_usage.tasks, &lifetime))
                    .collect();
                Ok(ListEnvelope {
                    state_version,
                    server_now_ms: now,
                    items,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn get_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = TaskId(id);
    let resp = state
        .db
        .run(move |d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ItemEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    item: tasks::view_single(conn, &id, now)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn create_task(
    State(state): State<AppState>,
    Input(req): Input<CreateTaskRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, task) = state
        .db
        .run(move |d| {
            d.write("task_created", |tx, now| {
                let created = tasks::create_local(tx, &req, now)?;
                tasks::view_single(tx, &created.id, now)
            })
        })
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(TaskMutationResponse {
            state_version,
            server_now_ms,
            task,
        }),
    ))
}

async fn update_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateTaskRequest>,
) -> Result<impl IntoResponse> {
    let id = TaskId(id);
    let (state_version, server_now_ms, task) = state
        .db
        .run(move |d| {
            d.write("task_updated", |tx, now| {
                let updated = tasks::update(tx, &id, &req, now)?;
                tasks::view_single(tx, &updated.id, now)
            })
        })
        .await?;
    Ok(Json(TaskMutationResponse {
        state_version,
        server_now_ms,
        task,
    }))
}

async fn delete_task(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = TaskId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("task_deleted", |tx, _| tasks::delete(tx, &id)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("task"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

async fn complete_task(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
    OptionalInput(req): OptionalInput<TaskActionRequest>,
) -> Result<impl IntoResponse> {
    apply_task_status_action(state, actor, TaskId(id), TaskStatus::Completed, req).await
}

async fn reopen_task(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
    OptionalInput(req): OptionalInput<TaskActionRequest>,
) -> Result<impl IntoResponse> {
    apply_task_status_action(state, actor, TaskId(id), TaskStatus::Open, req).await
}

async fn dismiss_task(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
    OptionalInput(req): OptionalInput<TaskActionRequest>,
) -> Result<impl IntoResponse> {
    apply_task_status_action(state, actor, TaskId(id), TaskStatus::Dismissed, req).await
}

async fn apply_task_status_action(
    state: AppState,
    actor: Actor,
    id: TaskId,
    target_status: TaskStatus,
    req: TaskActionRequest,
) -> Result<impl IntoResponse> {
    let id_for_read = id.clone();
    let existing = state
        .db
        .run(move |d| d.read(|conn| tasks::get(conn, &id_for_read)))
        .await?;

    // Idempotent fast path: if the task is already in `target_status` (e.g. duplicate tap or concurrent client),
    // skip remote calendar writeback completely so double-clicks never cause spurious 409 conflicts.
    if existing.status == target_status {
        let id_for_view = id.clone();
        let switch_free = req.switch_to_free_time_if_active && target_status != TaskStatus::Open;
        let (state_version, server_now_ms, task) = state
            .db
            .run(move |d| {
                if switch_free {
                    let (ver, ts, _, tv) = d.write_if_changed("task_idempotent_switch", |tx, now| {
                        let mut changed = false;
                        if let Ok(active) = intervals::get_active(tx)
                            && matches!(&active.target, IntervalTarget::Task { task_id } if task_id == &id_for_view)
                        {
                            let switch_req = SwitchRequest {
                                target: SwitchTarget::FreeTime,
                                duration_secs: None,
                                timer_state: None,
                                note: None,
                                resume_paused: false,
                                expected_state_version: None,
                            };
                            intervals::switch(tx, &switch_req, now, &actor.name)?;
                            changed = true;
                        }
                        let tv = tasks::view_single(tx, &id_for_view, now)?;
                        Ok((changed, tv))
                    })?;
                    Ok((ver, ts, tv))
                } else {
                    let ts = db::now_ms();
                    d.read(|conn| {
                        let ver = db::read_state_version(conn)?;
                        let tv = tasks::view_single(conn, &id_for_view, ts)?;
                        Ok((ver, ts, tv))
                    })
                }
            })
            .await?;
        return Ok(Json(TaskMutationResponse {
            state_version,
            server_now_ms,
            task,
        }));
    }

    // If this task came from `aumn-cal`, perform optimistic-locked writeback first.
    let (updated_remote_version, remote_completed_at) = match &existing.source {
        TaskSource::Calendar {
            provider,
            item_kind,
            remote_id,
            remote_version,
            ..
        } if provider == PROVIDER_AUMN_CAL => {
            let outcome = state
                .calendar
                .writeback_task_action(
                    &state.db,
                    &id,
                    *item_kind,
                    remote_id,
                    *remote_version,
                    &existing.title,
                    target_status,
                )
                .await?;
            (Some(outcome.remote_version), outcome.completed_at_ms)
        }
        _ => (None, None),
    };

    let reason = match target_status {
        TaskStatus::Completed => "task_completed",
        TaskStatus::Open => "task_reopened",
        TaskStatus::Dismissed => "task_dismissed",
    };

    let (state_version, server_now_ms, task) = state
        .db
        .run(move |d| {
            d.write(reason, |tx, now| {
                let completed_at = match target_status {
                    TaskStatus::Completed => Some(remote_completed_at.unwrap_or(now)),
                    TaskStatus::Open | TaskStatus::Dismissed => None,
                };
                tasks::set_status(tx, &id, target_status, completed_at, updated_remote_version, now)?;

                if req.switch_to_free_time_if_active
                    && target_status != TaskStatus::Open
                    && let Ok(active) = intervals::get_active(tx)
                    && matches!(&active.target, IntervalTarget::Task { task_id } if task_id == &id)
                {
                    let switch_req = SwitchRequest {
                        target: SwitchTarget::FreeTime,
                        duration_secs: None,
                        timer_state: None,
                        note: None,
                        resume_paused: false,
                        expected_state_version: None,
                    };
                    intervals::switch(tx, &switch_req, now, &actor.name)?;
                }

                tasks::view_single(tx, &id, now)
            })
        })
        .await?;

    Ok(Json(TaskMutationResponse {
        state_version,
        server_now_ms,
        task,
    }))
}

// --- Calendar ---

async fn calendar_status(State(state): State<AppState>) -> Result<impl IntoResponse> {
    Ok(Json(state.calendar.status(&state.db)?))
}

async fn calendar_sync_now(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let changed = state.calendar.sync_once_with_options(&state.db, true).await?;
    let status = state.calendar.status(&state.db)?;
    Ok(Json(json!({ "changed": changed, "status": status })))
}

async fn list_calendar_markers(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ListEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    items: tasks::list_calendar_markers(conn)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

// --- Checklists ---

async fn list_checklists(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ListEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    items: checklists::list_all_views(conn)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn get_checklist(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = ChecklistId(id);
    let resp = state
        .db
        .run(move |d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ItemEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    item: checklists::get_view(conn, &id)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn create_checklist(
    State(state): State<AppState>,
    Input(req): Input<CreateChecklistRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("checklist_created", |tx, now| checklists::create(tx, &req, now)))
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(ItemEnvelope {
            state_version,
            server_now_ms,
            item,
        }),
    ))
}

async fn update_checklist(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateChecklistRequest>,
) -> Result<impl IntoResponse> {
    let id = ChecklistId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("checklist_updated", |tx, now| {
                checklists::update(tx, &id, &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn delete_checklist(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = ChecklistId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("checklist_deleted", |tx, _| checklists::delete(tx, &id)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("checklist"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

async fn create_checklist_item(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<CreateChecklistItemRequest>,
) -> Result<impl IntoResponse> {
    let id = ChecklistId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("checklist_item_created", |tx, now| {
                checklists::create_item(tx, &id, &req, now)
            })
        })
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(ItemEnvelope {
            state_version,
            server_now_ms,
            item,
        }),
    ))
}

async fn update_checklist_item(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateChecklistItemRequest>,
) -> Result<impl IntoResponse> {
    let id = ChecklistItemId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("checklist_item_updated", |tx, now| {
                checklists::update_item(tx, &id, &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn delete_checklist_item(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = ChecklistItemId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| {
            d.write("checklist_item_deleted", |tx, _| {
                checklists::delete_item(tx, &id)
            })
        })
        .await?;
    if !deleted {
        return Err(Error::NotFound("checklist item"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

// --- Repeatings ---

async fn list_repeatings(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ListEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    items: repeatings::list_all(conn)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn create_repeating(
    State(state): State<AppState>,
    Input(req): Input<CreateRepeatingRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("repeating_created", |tx, now| repeatings::create(tx, &req, now)))
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(ItemEnvelope {
            state_version,
            server_now_ms,
            item,
        }),
    ))
}

async fn update_repeating(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateRepeatingRequest>,
) -> Result<impl IntoResponse> {
    let id = RepeatingId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("repeating_updated", |tx, now| {
                repeatings::update(tx, &id, &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn delete_repeating(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = RepeatingId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("repeating_deleted", |tx, _| repeatings::delete(tx, &id)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("repeating"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

// --- Shortcuts ---

async fn list_shortcuts(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ListEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    items: shortcuts::list_all(conn)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn create_shortcut(
    State(state): State<AppState>,
    Input(req): Input<CreateShortcutRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("shortcut_created", |tx, now| shortcuts::create(tx, &req, now)))
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(ItemEnvelope {
            state_version,
            server_now_ms,
            item,
        }),
    ))
}

async fn update_shortcut(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateShortcutRequest>,
) -> Result<impl IntoResponse> {
    let id = ShortcutId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("shortcut_updated", |tx, now| {
                shortcuts::update(tx, &id, &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn delete_shortcut(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = ShortcutId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("shortcut_deleted", |tx, _| shortcuts::delete(tx, &id)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("shortcut"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

// --- NoteFolders & Notes ---

async fn list_note_folders(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ListEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    items: notes::list_folders(conn)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn create_note_folder(
    State(state): State<AppState>,
    Input(req): Input<CreateNoteFolderRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("note_folder_created", |tx, now| notes::create_folder(tx, &req, now)))
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(ItemEnvelope {
            state_version,
            server_now_ms,
            item,
        }),
    ))
}

async fn update_note_folder(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateNoteFolderRequest>,
) -> Result<impl IntoResponse> {
    let id = NoteFolderId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("note_folder_updated", |tx, now| {
                notes::update_folder(tx, &id, &req, now)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn delete_note_folder(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = NoteFolderId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("note_folder_deleted", |tx, _| notes::delete_folder(tx, &id)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("note folder"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NotesQuery {
    folder_id: Option<String>,
}

async fn list_notes(
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> Result<impl IntoResponse> {
    let q: NotesQuery = parse_query(raw)?;
    let fid = q.folder_id.map(NoteFolderId);
    let resp = state
        .db
        .run(move |d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ListEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    items: notes::list_notes(conn, fid.as_ref())?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn create_note(
    State(state): State<AppState>,
    Input(req): Input<CreateNoteRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("note_created", |tx, now| notes::create_note(tx, &req, now)))
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(ItemEnvelope {
            state_version,
            server_now_ms,
            item,
        }),
    ))
}

async fn update_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Input(req): Input<UpdateNoteRequest>,
) -> Result<impl IntoResponse> {
    let id = NoteId(id);
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| d.write("note_updated", |tx, now| notes::update_note(tx, &id, &req, now)))
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn delete_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    let id = NoteId(id);
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("note_deleted", |tx, _| notes::delete_note(tx, &id)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("note"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

// --- Settings & Raw KV ---

async fn get_settings(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(|d| {
            let now = db::now_ms();
            d.read(|conn| {
                Ok(ItemEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    item: settings::load_settings(conn)?,
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn patch_settings(
    State(state): State<AppState>,
    Input(req): Input<PatchSettingsRequest>,
) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, item) = state
        .db
        .run(move |d| {
            d.write("settings_updated", |tx, now| {
                let (cfg, threshold_changed) = settings::patch_settings(tx, &req, now)?;
                if threshold_changed {
                    tasks::recompute_calendar_importance(tx, cfg.calendar_importance_threshold, now)?;
                }
                Ok(cfg)
            })
        })
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item,
    }))
}

async fn get_kv(
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<impl IntoResponse> {
    let resp = state
        .db
        .run(move |d| {
            let now = db::now_ms();
            d.read(|conn| {
                let val = settings::get_raw(conn, &key)?.ok_or(Error::NotFound("kv key"))?;
                Ok(ItemEnvelope {
                    state_version: db::read_state_version(conn)?,
                    server_now_ms: now,
                    item: json!({ "key": key, "value": val }),
                })
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn put_kv(
    State(state): State<AppState>,
    Path(key): Path<String>,
    Input(value): Input<Value>,
) -> Result<impl IntoResponse> {
    if key.starts_with("system.") {
        return Err(Error::invalid("cannot overwrite reserved system.* kv key"));
    }
    let key_clone = key.clone();
    let val_clone = value.clone();
    let (state_version, server_now_ms, _) = state
        .db
        .run(move |d| d.write("kv_updated", |tx, now| settings::set_raw(tx, &key_clone, &val_clone, now)))
        .await?;
    Ok(Json(ItemEnvelope {
        state_version,
        server_now_ms,
        item: json!({ "key": key, "value": value }),
    }))
}

async fn delete_kv(
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<impl IntoResponse> {
    if key.starts_with("system.") {
        return Err(Error::invalid("cannot delete reserved system.* kv key"));
    }
    let (state_version, server_now_ms, deleted) = state
        .db
        .run(move |d| d.write("kv_deleted", |tx, _| settings::delete_raw(tx, &key)))
        .await?;
    if !deleted {
        return Err(Error::NotFound("kv key"));
    }
    Ok(Json(DeleteResponse {
        state_version,
        server_now_ms,
        deleted,
    }))
}

// --- Admin ---

async fn trigger_rollover(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let outcome = state
        .db
        .run(|d| scheduler::run_day_rollover_if_needed(d, db::now_ms()))
        .await?;
    Ok(Json(outcome))
}

async fn apply_starter_template(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let (state_version, server_now_ms, (goals_created, checklists_created)) = state
        .db
        .run(|d| {
            d.write("starter_template", |tx, now| {
                goals::apply_starter_template(tx, now)
            })
        })
        .await?;
    Ok(Json(StarterTemplateResponse {
        state_version,
        server_now_ms,
        goals_created,
        checklists_created,
    }))
}

async fn download_backup(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let backup = state.db.run(|d| d.export_backup_json()).await?;
    Ok(Json(backup))
}
