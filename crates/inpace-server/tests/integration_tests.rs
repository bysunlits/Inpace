use axum::{
    Json, Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderValue, Request, StatusCode, header},
    routing::{get, post},
};
use http_body_util::BodyExt;
use inpace_core::{
    api::{
        CreateChecklistItemRequest, CreateChecklistRequest, CreateGoalRequest,
        CreateRepeatingRequest, CreateTaskRequest, GoalOverrideRequest, PatchSettingsRequest,
        SnapshotResponse, SwitchRequest, SwitchResponse, SwitchTarget, TaskMutationResponse,
        UpdateChecklistItemRequest, UpdateTaskRequest,
    },
    model::{
        GoalType, IntervalTarget, Period, RepeatingRule, TaskPlacement, TaskQueue, TaskStatus,
        TimerState, TimerType,
    },
};
use inpace_server::{
    config::{AumnCalConfig, AuthConfig, CalendarConfig, Config},
    db::Db,
    scheduler,
    server::{self, AppState},
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tower::ServiceExt;

fn test_config(token: Option<&str>, aumn_cal: Option<AumnCalConfig>) -> Config {
    Config {
        timezone: "Asia/Shanghai".into(),
        auth: AuthConfig {
            token: token.map(str::to_owned),
            cookie_secret: Some("test-cookie-secret".into()),
            secure_cookie: false,
            cookie_ttl_secs: 3600,
            allow_unauthenticated: token.is_none(),
        },
        calendar: CalendarConfig {
            aumn_cal: aumn_cal.unwrap_or_default(),
        },
        ..Config::default()
    }
}

async fn send_json(
    app: &Router,
    method: &str,
    uri: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(t) = token {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {t}"));
    }
    let req = if let Some(b) = body {
        builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string()))
            .unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let val = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into()))
    };
    (status, val)
}

#[tokio::test]
async fn continuous_timeflow_break_resume_and_concurrency() {
    let cfg = test_config(Some("secret-tok"), None);
    let db = Db::open_in_memory(&cfg.timezone).unwrap();
    let state = AppState::new(db, cfg).unwrap();
    let app = server::router(state);

    // 1. Unauthenticated request rejected.
    let (status, _) = send_json(&app, "GET", "/v1/snapshot", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // 2. Initial snapshot starts in FreeTime (never empty/IDLE).
    let (status, snap_val) = send_json(&app, "GET", "/v1/snapshot", Some("secret-tok"), None).await;
    assert_eq!(status, StatusCode::OK);
    let snap: SnapshotResponse = serde_json::from_value(snap_val).unwrap();
    assert_eq!(snap.active.interval.target, IntervalTarget::FreeTime);

    // 3. Create a Goal with Counter { count: 1 } and pomodoro_secs = 420.
    let (status, goal_val) = send_json(
        &app,
        "POST",
        "/v1/goals",
        Some("secret-tok"),
        Some(serde_json::to_value(CreateGoalRequest {
            name: "Deep Work".into(),
            parent_id: None,
            symbol: "code".into(),
            color: "#3366ff".into(),
            home_sort: 1,
            hidden: false,
            goal_type: Some(GoalType::Counter {
                count: 1,
                manual: false,
            }),
            timer_type: TimerType::FixedTimer { seconds: 1500 },
            period: Period::default(),
            pomodoro_secs: Some(420),
            timer_hints: vec![900, 1500],
            keep_screen_on: true,
            checklist_id: None,
        }).unwrap()),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let goal_id = goal_val["item"]["id"].as_str().unwrap().to_owned();

    // 4. Switch to Goal -> immediately completes Counter(1) and uses FixedTimer(1500).
    let (status, sw_val) = send_json(
        &app,
        "POST",
        "/v1/intervals/switch",
        Some("secret-tok"),
        Some(serde_json::to_value(SwitchRequest {
            target: SwitchTarget::Goal {
                goal_id: goal_id.clone().into(),
            },
            duration_secs: None,
            timer_state: None,
            note: Some("Morning focus".into()),
            resume_paused: true,
            expected_state_version: None,
        }).unwrap()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let sw: SwitchResponse = serde_json::from_value(sw_val).unwrap();
    assert_eq!(
        sw.active.interval.timer_state,
        TimerState::Timer {
            duration_secs: 1500
        }
    );

    // Stale expected_state_version returns 409 Conflict with current_version.
    let (status, conflict_val) = send_json(
        &app,
        "POST",
        "/v1/intervals/switch",
        Some("secret-tok"),
        Some(serde_json::to_value(SwitchRequest {
            target: SwitchTarget::SmallTasks,
            duration_secs: None,
            timer_state: None,
            note: None,
            resume_paused: true,
            expected_state_version: Some(sw.state_version - 1),
        }).unwrap()),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        conflict_val["error"]["current_version"].as_i64(),
        Some(sw.state_version)
    );

    // Verify Counter(1) goal is now marked completed in snapshot.
    let (_, snap_val) = send_json(&app, "GET", "/v1/snapshot", Some("secret-tok"), None).await;
    let snap: SnapshotResponse = serde_json::from_value(snap_val).unwrap();
    let gv = snap.goals.iter().find(|g| g.goal.id.as_str() == goal_id).unwrap();
    assert!(gv.progress.completed);
    assert_eq!(gv.progress.launch_count, 1);

    // 5. Enter Break -> uses Goal's pomodoro_secs (420) and snapshots Goal progress.
    let (status, br_val) = send_json(&app, "POST", "/v1/intervals/break", Some("secret-tok"), None).await;
    assert_eq!(status, StatusCode::OK);
    let br: SwitchResponse = serde_json::from_value(br_val).unwrap();
    assert_eq!(br.active.interval.timer_state, TimerState::Timer { duration_secs: 420 });
    assert!(matches!(br.active.interval.target, IntervalTarget::Break { .. }));

    // Nested break is rejected.
    let (status, _) = send_json(&app, "POST", "/v1/intervals/break", Some("secret-tok"), None).await;
    assert_eq!(status, StatusCode::CONFLICT);

    // 6. Resume from Break -> restores Goal target & remaining timer state.
    let (status, res_val) = send_json(&app, "POST", "/v1/intervals/resume", Some("secret-tok"), None).await;
    assert_eq!(status, StatusCode::OK);
    let res: SwitchResponse = serde_json::from_value(res_val).unwrap();
    assert_eq!(
        res.active.interval.target,
        IntervalTarget::Goal {
            goal_id: goal_id.clone().into()
        }
    );
    assert!(matches!(res.active.interval.timer_state, TimerState::Timer { duration_secs } if duration_secs <= 1500));

    // 7. Manual goal override to false and back to null.
    let (status, ov_val) = send_json(
        &app,
        "POST",
        &format!("/v1/goals/{goal_id}/override"),
        Some("secret-tok"),
        Some(serde_json::to_value(GoalOverrideRequest { completed: Some(false) }).unwrap()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ov_val["item"]["progress"]["completed"], json!(false));

    // 8. Cookie login -> session -> authenticated GET -> logout.
    let login_req = Request::builder()
        .method("POST")
        .uri("/auth/login")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(json!({"token": "secret-tok"}).to_string()))
        .unwrap();
    let login_resp = app.clone().oneshot(login_req).await.unwrap();
    assert_eq!(login_resp.status(), StatusCode::OK);
    let set_cookie = login_resp
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    let cookie_pair = set_cookie.split(';').next().unwrap().to_owned();

    let cookie_snap_req = Request::builder()
        .method("GET")
        .uri("/v1/snapshot")
        .header(header::COOKIE, HeaderValue::from_str(&cookie_pair).unwrap())
        .body(Body::empty())
        .unwrap();
    let cookie_snap_resp = app.clone().oneshot(cookie_snap_req).await.unwrap();
    assert_eq!(cookie_snap_resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn task_routing_paused_snapshot_and_logical_day_rollover() {
    let cfg = test_config(None, None);
    let db = Db::open_in_memory(&cfg.timezone).unwrap();
    let state = AppState::new(db.clone(), cfg).unwrap();
    let app = server::router(state);

    // Important local task -> Home; non-important local task -> SmallTasks; tomorrow task -> other_tasks.
    let (_, home_t) = send_json(
        &app,
        "POST",
        "/v1/tasks",
        None,
        Some(serde_json::to_value(CreateTaskRequest {
            title: "Ship Inpace".into(),
            notes: String::new(),
            is_important: true,
            start_at_ms: None,
            end_at_ms: None,
            due_date: None,
            due_at_ms: None,
            all_day: false,
            queue: TaskQueue::Today,
            shortcut_id: None,
        }).unwrap()),
    )
    .await;
    let home_task: TaskMutationResponse = serde_json::from_value(home_t).unwrap();
    assert_eq!(home_task.task.placement, TaskPlacement::Home);

    let (_, small_t) = send_json(
        &app,
        "POST",
        "/v1/tasks",
        None,
        Some(serde_json::to_value(CreateTaskRequest {
            title: "Reply email".into(),
            notes: String::new(),
            is_important: false,
            start_at_ms: None,
            end_at_ms: None,
            due_date: None,
            due_at_ms: None,
            all_day: false,
            queue: TaskQueue::Today,
            shortcut_id: None,
        }).unwrap()),
    )
    .await;
    let small_task: TaskMutationResponse = serde_json::from_value(small_t).unwrap();
    assert_eq!(small_task.task.placement, TaskPlacement::SmallTasks);

    let (_, tomorrow_t) = send_json(
        &app,
        "POST",
        "/v1/tasks",
        None,
        Some(serde_json::to_value(CreateTaskRequest {
            title: "Tomorrow chore".into(),
            notes: String::new(),
            is_important: false,
            start_at_ms: None,
            end_at_ms: None,
            due_date: None,
            due_at_ms: None,
            all_day: false,
            queue: TaskQueue::Tomorrow,
            shortcut_id: None,
        }).unwrap()),
    )
    .await;
    let tomorrow_task: TaskMutationResponse = serde_json::from_value(tomorrow_t).unwrap();

    // Start important task, then Break -> task.paused_snapshot must be saved!
    let (st, _) = send_json(
        &app,
        "POST",
        "/v1/intervals/switch",
        None,
        Some(serde_json::to_value(SwitchRequest {
            target: SwitchTarget::Task {
                task_id: home_task.task.task.id.clone(),
            },
            duration_secs: Some(600),
            timer_state: None,
            note: None,
            resume_paused: true,
            expected_state_version: None,
        }).unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let (st, _) = send_json(&app, "POST", "/v1/intervals/break", None, None).await;
    assert_eq!(st, StatusCode::OK);

    let (_, fetched) = send_json(
        &app,
        "GET",
        &format!("/v1/tasks/{}", home_task.task.task.id),
        None,
        None,
    )
    .await;
    assert!(fetched["item"]["task"]["paused_snapshot"].is_object());

    // Create daily-reset checklist with checked item + repeating rule.
    let (_, cl_val) = send_json(
        &app,
        "POST",
        "/v1/checklists",
        None,
        Some(serde_json::to_value(CreateChecklistRequest {
            name: "Morning Routine".into(),
            symbol: "sun".into(),
            reset_at_day_start: true,
            on_home: true,
            sort_order: 0,
        }).unwrap()),
    )
    .await;
    let cl_id = cl_val["item"]["id"].as_str().unwrap().to_owned();
    let (_, item_val) = send_json(
        &app,
        "POST",
        &format!("/v1/checklists/{cl_id}/items"),
        None,
        Some(serde_json::to_value(CreateChecklistItemRequest {
            title: "Drink water".into(),
            checked: true,
            sort_order: 0,
            sub_checklist_id: None,
            shortcut_id: None,
        }).unwrap()),
    )
    .await;
    let item_id = item_val["item"]["id"].as_str().unwrap().to_owned();

    // Create a daily repeating task (important -> Home).
    let (st, _) = send_json(
        &app,
        "POST",
        "/v1/repeatings",
        None,
        Some(serde_json::to_value(CreateRepeatingRequest {
            title: "Daily Review".into(),
            notes: String::new(),
            is_important: true,
            rule: RepeatingRule::EveryNDays {
                interval_days: 1,
                anchor_date: "2026-01-01".into(),
            },
            shortcut_id: None,
            enabled: true,
        }).unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);

    // Run rollover for day 1 (2026-12-23 10:00 UTC) then day 2 (2026-12-24 10:00 UTC).
    let day1_ms = 1_798_020_000_000; // 2026-12-23
    let day2_ms = day1_ms + 86_400_000; // 2026-12-24

    let r1 = scheduler::run_day_rollover_if_needed(&db, day1_ms).unwrap();
    assert!(r1.rolled_over);
    assert_eq!(r1.repeatings_materialized, 1);

    // Re-check item before day 2 rollover.
    let (st, _) = send_json(
        &app,
        "PATCH",
        &format!("/v1/checklist-items/{item_id}"),
        None,
        Some(serde_json::to_value(UpdateChecklistItemRequest {
            checked: Some(true),
            ..Default::default()
        }).unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let r2 = scheduler::run_day_rollover_if_needed(&db, day2_ms).unwrap();
    assert!(r2.rolled_over);
    assert_eq!(r2.checklists_reset, 1);
    assert_eq!(r2.tasks_promoted, 1);
    assert_eq!(r2.repeatings_materialized, 1);

    // Verify checklist item reset to unchecked & tomorrow task promoted to SmallTasks (TODAY).
    let (_, snap_val) = send_json(&app, "GET", "/v1/snapshot", None, None).await;
    let snap: SnapshotResponse = serde_json::from_value(snap_val).unwrap();
    assert!(!snap.checklists[0].items[0].checked);
    assert!(
        snap.small_tasks
            .iter()
            .any(|t| t.task.id == tomorrow_task.task.task.id)
    );
    assert!(
        snap.home_tasks
            .iter()
            .any(|t| t.task.title == "Daily Review")
    );
    // Verify small_task is also in small_tasks.
    assert!(
        snap.small_tasks
            .iter()
            .any(|t| t.task.id == small_task.task.task.id)
    );
}

// --- Mock aumn-cal server for end-to-end calendar sync + optimistic-locking 409 writeback test ---

#[derive(Clone, Default)]
struct MockAumnCalState {
    todo_version: i64,
    todo_status: String,
    todo_title: String,
    todo_priority: u8,
}

async fn start_mock_aumn_cal(shared: Arc<Mutex<MockAumnCalState>>) -> String {
    let app = Router::new()
        .route(
            "/v1/sync",
            get(|State(st): State<Arc<Mutex<MockAumnCalState>>>| async move {
                let s = st.lock().unwrap().clone();
                Json(json!({
                    "cursor_ms": 1_798_000_000_000i64,
                    "events": [
                        {
                            "id": "ev-holiday",
                            "source": "google_readonly",
                            "title": "Public Holiday",
                            "description": "",
                            "category": "general",
                            "event_kind": "span",
                            "all_day": true,
                            "start_at_ms": null,
                            "end_at_ms": null,
                            "start_date": "2026-12-25",
                            "end_date": "2026-12-26",
                            "priority": 3,
                            "status": "confirmed",
                            "version": 1,
                            "updated_at_ms": 1_798_000_000_000i64
                        },
                        {
                            "id": "ev-proposal",
                            "source": "agent",
                            "title": "Unconfirmed Proposal",
                            "description": "",
                            "category": "meeting",
                            "event_kind": "span",
                            "all_day": false,
                            "start_at_ms": 1_798_020_000_000i64,
                            "end_at_ms": 1_798_023_600_000i64,
                            "start_date": null,
                            "end_date": null,
                            "priority": 3,
                            "status": "tentative",
                            "version": 1,
                            "updated_at_ms": 1_798_000_000_000i64
                        },
                        {
                            "id": "ev-important",
                            "source": "manual",
                            "title": "Design Review",
                            "description": "Quarterly architecture sync",
                            "category": "meeting",
                            "event_kind": "span",
                            "all_day": false,
                            "start_at_ms": 1_798_020_000_000i64,
                            "end_at_ms": 1_798_023_600_000i64,
                            "start_date": null,
                            "end_date": null,
                            "priority": 3,
                            "status": "confirmed",
                            "version": 1,
                            "updated_at_ms": 1_798_000_000_000i64
                        }
                    ],
                    "todos": [
                        {
                            "id": "todo-1",
                            "source": "manual",
                            "title": s.todo_title,
                            "notes": "",
                            "list_slug": "inbox",
                            "due_date": "2026-12-23",
                            "due_at_ms": null,
                            "priority": s.todo_priority,
                            "status": s.todo_status,
                            "completed_at_ms": null,
                            "version": s.todo_version,
                            "updated_at_ms": 1_798_000_000_000i64
                        },
                        {
                            "id": "todo-proposal",
                            "source": "agent",
                            "title": "Tentative Todo",
                            "notes": "",
                            "list_slug": "inbox",
                            "due_date": null,
                            "due_at_ms": null,
                            "priority": 3,
                            "status": "tentative",
                            "completed_at_ms": null,
                            "version": 1,
                            "updated_at_ms": 1_798_000_000_000i64
                        },
                        {
                            "id": "todo-future-28",
                            "source": "google_tasks",
                            "title": "Year-end retro",
                            "notes": "Prepare slides",
                            "list_slug": "inbox",
                            "due_date": "2099-12-28",
                            "due_at_ms": null,
                            "priority": 3,
                            "status": "todo",
                            "completed_at_ms": null,
                            "version": 1,
                            "updated_at_ms": 1_798_000_000_000i64
                        }
                    ]
                }))
            }),
        )
        .route(
            "/v1/todos/{id}",
            get(
                |State(st): State<Arc<Mutex<MockAumnCalState>>>, Path(id): Path<String>| async move {
                    let s = st.lock().unwrap().clone();
                    Json(json!({
                        "id": id,
                        "source": "manual",
                        "title": s.todo_title,
                        "notes": "",
                        "list_slug": "inbox",
                        "due_date": "2026-12-23",
                        "due_at_ms": null,
                        "priority": s.todo_priority,
                        "status": s.todo_status,
                        "completed_at_ms": null,
                        "version": s.todo_version,
                        "updated_at_ms": 1_798_000_001_000i64
                    }))
                },
            ),
        )
        .route(
            "/v1/todos/{id}/{action}",
            post(
                |State(st): State<Arc<Mutex<MockAumnCalState>>>,
                 Path((id, action)): Path<(String, String)>,
                 Json(body): Json<Value>| async move {
                    let expected = body["version"].as_i64().unwrap_or(-1);
                    let mut s = st.lock().unwrap();
                    if expected != s.todo_version {
                        return (
                            StatusCode::CONFLICT,
                            Json(json!({
                                "error": {
                                    "code": "conflict",
                                    "message": format!("version conflict, current version is {}", s.todo_version),
                                    "current_version": s.todo_version
                                }
                            })),
                        );
                    }
                    s.todo_version += 1;
                    s.todo_status = match action.as_str() {
                        "complete" => "done".into(),
                        "reopen" => "todo".into(),
                        "cancel" => "cancelled".into(),
                        _ => s.todo_status.clone(),
                    };
                    (
                        StatusCode::OK,
                        Json(json!({
                            "id": id,
                            "source": "manual",
                            "title": s.todo_title,
                            "notes": "",
                            "list_slug": "inbox",
                            "due_date": "2026-12-23",
                            "due_at_ms": null,
                            "priority": s.todo_priority,
                            "status": s.todo_status,
                            "completed_at_ms": if s.todo_status == "done" { Some(1_798_000_002_000i64) } else { None },
                            "version": s.todo_version,
                            "updated_at_ms": 1_798_000_002_000i64
                        })),
                    )
                },
            ),
        )
        .with_state(shared);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}")
}

#[tokio::test]
async fn aumn_cal_sync_filtering_routing_and_conflict_writeback() {
    let mock_state = Arc::new(Mutex::new(MockAumnCalState {
        todo_version: 1,
        todo_status: "todo".into(),
        todo_title: "Buy groceries".into(),
        todo_priority: 2, // default priority -> SmallTasks when threshold=3
    }));
    let base_url = start_mock_aumn_cal(mock_state.clone()).await;

    let cfg = test_config(
        None,
        Some(AumnCalConfig {
            enabled: true,
            base_url,
            token: Some("cal-human-token".into()),
            poll_fallback_secs: 300,
        }),
    );
    let db = Db::open_in_memory(&cfg.timezone).unwrap();
    let state = AppState::new(db, cfg).unwrap();
    let app = server::router(state);

    // 1. Trigger calendar sync.
    let (status, sync_resp) = send_json(&app, "POST", "/v1/calendar/sync", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sync_resp["changed"], json!(true));

    // 2. Inspect snapshot:
    //    - Public Holiday (`google_readonly`) -> in `calendar_markers`, NOT in tasks!
    //    - Tentative proposals -> filtered out completely!
    //    - `Design Review` (priority=3, due <= today) -> `home_tasks`!
    //    - `Buy groceries` (priority=2, due <= today) -> `small_tasks`!
    //    - `Year-end retro` (priority=3, future due_date 2099-12-28) -> `other_tasks` (visible in Calendar & All Tasks)!
    let (_, snap_val) = send_json(&app, "GET", "/v1/snapshot", None, None).await;
    let snap: SnapshotResponse = serde_json::from_value(snap_val).unwrap();
    assert_eq!(snap.calendar_markers.len(), 1);
    assert_eq!(snap.calendar_markers[0].title, "Public Holiday");
    assert_eq!(snap.home_tasks.len(), 1);
    assert_eq!(snap.home_tasks[0].task.title, "Design Review");
    assert_eq!(snap.small_tasks.len(), 1);
    assert_eq!(snap.small_tasks[0].task.title, "Buy groceries");
    assert!(
        snap.other_tasks
            .iter()
            .any(|t| t.task.title == "Year-end retro" && t.task.due_date.as_deref() == Some("2099-12-28"))
    );
    let todo_task_id = snap.small_tasks[0].task.id.clone();

    // 3. Lower calendar_importance_threshold from 3 to 2 -> `Buy groceries` moves to `home_tasks`!
    let (st, _) = send_json(
        &app,
        "PATCH",
        "/v1/settings",
        None,
        Some(serde_json::to_value(PatchSettingsRequest {
            calendar_importance_threshold: Some(2),
            ..Default::default()
        }).unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (_, snap_val) = send_json(&app, "GET", "/v1/snapshot", None, None).await;
    let snap: SnapshotResponse = serde_json::from_value(snap_val).unwrap();
    assert_eq!(snap.home_tasks.len(), 2);
    assert_eq!(snap.small_tasks.len(), 0);

    // Manually pin back to SmallTasks (`importance_override = Some(false)`).
    let (st, _) = send_json(
        &app,
        "PATCH",
        &format!("/v1/tasks/{todo_task_id}"),
        None,
        Some(serde_json::to_value(UpdateTaskRequest {
            is_important: Some(false),
            ..Default::default()
        }).unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // 4. Complete the calendar todo -> writes back to mock aumn-cal with version=1, advances to version=2.
    let (st, done_val) = send_json(
        &app,
        "POST",
        &format!("/v1/tasks/{todo_task_id}/complete"),
        None,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let done: TaskMutationResponse = serde_json::from_value(done_val).unwrap();
    assert_eq!(done.task.task.status, TaskStatus::Completed);
    assert_eq!(mock_state.lock().unwrap().todo_status, "done");
    assert_eq!(mock_state.lock().unwrap().todo_version, 2);

    // 4b. Duplicate complete tap must succeed idempotently (200 OK, zero 409 conflict, no redundant writeback).
    let (st, done_again) = send_json(
        &app,
        "POST",
        &format!("/v1/tasks/{todo_task_id}/complete"),
        None,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let done2: TaskMutationResponse = serde_json::from_value(done_again).unwrap();
    assert_eq!(done2.task.task.status, TaskStatus::Completed);
    assert_eq!(mock_state.lock().unwrap().todo_version, 2);

    // 5. Simulate concurrent remote edit on aumn-cal (version -> 3, title changed).
    {
        let mut s = mock_state.lock().unwrap();
        s.todo_version = 3;
        s.todo_title = "Buy organic groceries".into();
        s.todo_status = "todo".into();
    }

    // Attempting to reopen with stale remote_version=2 must hit 409 Conflict, refresh latest remote state, and return latest_task!
    let (st, conflict_val) = send_json(
        &app,
        "POST",
        &format!("/v1/tasks/{todo_task_id}/reopen"),
        None,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(conflict_val["error"]["code"], json!("calendar_conflict"));
    assert_eq!(
        conflict_val["error"]["latest_task"]["task"]["title"],
        json!("Buy organic groceries")
    );
    assert_eq!(
        conflict_val["error"]["latest_task"]["task"]["source"]["remote_version"],
        json!(3)
    );
    // Manual importance_override = Some(false) must survive remote refresh!
    assert_eq!(
        conflict_val["error"]["latest_task"]["task"]["is_important"],
        json!(false)
    );
}

#[tokio::test]
async fn sse_stream_emits_live_events_and_backup_exports_json() {
    let cfg = test_config(None, None);
    let db = Db::open_in_memory(&cfg.timezone).unwrap();
    let state = AppState::new(db.clone(), cfg).unwrap();
    let app = server::router(state);

    // Subscribe to broadcast channel and trigger a switch through HTTP.
    let mut rx = db.subscribe_events();
    let (st, _) = send_json(
        &app,
        "POST",
        "/v1/intervals/switch",
        None,
        Some(serde_json::to_value(SwitchRequest {
            target: SwitchTarget::SmallTasks,
            duration_secs: None,
            timer_state: None,
            note: None,
            resume_paused: true,
            expected_state_version: None,
        }).unwrap()),
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    let ev = rx.recv().await.unwrap();
    assert_eq!(ev.reason, "interval_switch");
    assert_eq!(ev.active.interval.target, IntervalTarget::SmallTasks);

    // Verify all-time stats and timeline endpoints (`?all=true`) and parameter conflict rejection.
    let (st, all_stats) = send_json(&app, "GET", "/v1/stats?all=true", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(all_stats["to_ms"].as_i64().unwrap() > all_stats["from_ms"].as_i64().unwrap());
    assert!(
        all_stats["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["target_kind"] == json!("small_tasks"))
    );

    let (st, all_tl) = send_json(&app, "GET", "/v1/timeline?all=true", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(all_tl["spans"].as_array().unwrap().len() >= 2);

    let (st, _) = send_json(&app, "GET", "/v1/stats?all=true&from_ms=1&to_ms=2", None, None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Verify JSON backup endpoint & file backup with retention.
    let (st, backup) = send_json(&app, "GET", "/v1/admin/backup", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(backup["intervals"].as_array().unwrap().len() >= 2);

    let tmp = tempfile::tempdir().unwrap();
    let path = scheduler::write_json_backup(&db, tmp.path(), 5).unwrap();
    assert!(path.exists());
}

#[tokio::test]
async fn timeto_enhancements_counter_backdate_notes_and_starter_template() {
    let cfg = test_config(None, None);
    let db = Db::open_in_memory(&cfg.timezone).unwrap();
    let state = AppState::new(db, cfg).unwrap();
    let app = server::router(state);

    // 1. Apply starter template (idempotent).
    let (st, tpl) = send_json(&app, "POST", "/v1/admin/starter-template", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(tpl["goals_created"], json!(5));
    assert_eq!(tpl["checklists_created"], json!(3));

    let (st, tpl2) = send_json(&app, "POST", "/v1/admin/starter-template", None, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(tpl2["goals_created"], json!(0));
    assert_eq!(tpl2["checklists_created"], json!(0));

    // 2. Inspect snapshot: Reading is manual Counter(3), SmallTasks has 1800s goal, FreeTime has checklist.
    let (st, snap_val) = send_json(&app, "GET", "/v1/snapshot", None, None).await;
    assert_eq!(st, StatusCode::OK);
    let snap: SnapshotResponse = serde_json::from_value(snap_val).unwrap();
    assert_eq!(snap.builtin.small_tasks_target_secs, Some(1800));
    assert!(!snap.builtin.small_tasks_completed);
    assert!(snap.settings.free_time_checklist_id.is_some());

    let reading = snap
        .goals
        .iter()
        .find(|g| g.goal.name == "阅读")
        .expect("starter Reading goal");
    assert_eq!(reading.progress.counter_value, 0);
    assert!(!reading.progress.completed);

    // 3. Increment manual counter +1 three times -> completes!
    for expected in 1..=3 {
        let (st, res) = send_json(
            &app,
            "POST",
            &format!("/v1/goals/{}/counter", reading.goal.id.as_str()),
            None,
            Some(json!({ "delta": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(res["item"]["progress"]["counter_value"], json!(expected));
        assert_eq!(res["item"]["progress"]["completed"], json!(expected == 3));
    }

    // 4. Override SmallTasks completed manually.
    let (st, _) = send_json(
        &app,
        "POST",
        "/v1/builtin/small-tasks/override",
        None,
        Some(json!({ "completed": true })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let (_, snap_val) = send_json(&app, "GET", "/v1/snapshot", None, None).await;
    let snap2: SnapshotResponse = serde_json::from_value(snap_val).unwrap();
    assert!(snap2.builtin.small_tasks_completed);

    // 5. Switch to SmallTasks with note, wait/backdate start time, and check note stats breakdown.
    let (st, sw) = send_json(
        &app,
        "POST",
        "/v1/intervals/switch",
        None,
        Some(json!({
            "target": { "kind": "small_tasks" },
            "note": "取快递"
        })),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let active_id = sw["active"]["interval"]["id"].as_str().unwrap().to_owned();
    let active_ms = sw["active"]["interval"]["time_ms"].as_i64().unwrap();

    // Reject future start time.
    let (st, _) = send_json(
        &app,
        "PATCH",
        &format!("/v1/intervals/{active_id}"),
        None,
        Some(json!({ "time_ms": active_ms + 600_000 })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Backdate by moving the initial interval earlier? Since initial FreeTime was just created,
    // verify moving active_id strictly before initial FreeTime returns 409 Conflict!
    let (st, _) = send_json(
        &app,
        "PATCH",
        &format!("/v1/intervals/{active_id}"),
        None,
        Some(json!({ "time_ms": active_ms - 600_000 })),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);

    // Verify stats endpoint includes per-note breakdown entry for "取快递".
    let (st, stats_val) = send_json(&app, "GET", "/v1/stats?all=true", None, None).await;
    assert_eq!(st, StatusCode::OK);
    let small_entry = stats_val["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["target_kind"] == json!("small_tasks"))
        .expect("small_tasks stats entry");
    assert!(
        small_entry["notes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["note"] == json!("取快递"))
    );
}

