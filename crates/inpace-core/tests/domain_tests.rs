use inpace_core::{
    ids::{ChecklistId, ChecklistItemId, GoalId, IntervalId, TaskId},
    model::{
        ChecklistItem, DefaultTaskTimer, Goal, GoalType, Interval, IntervalTarget, MonthDay,
        PausedSnapshot, PausedTarget, Period, RepeatingRule, Settings, Task, TaskPlacement,
        TaskQueue, TaskSource, TaskStatus, TimerState, TimerType,
    },
    rules,
    time::{self, Weekday},
    timer::{self, ProjectedTimer},
};
use std::collections::HashMap;

#[test]
fn logical_day_boundary_honors_offset_and_timezone() {
    let tz = time::parse_timezone("Asia/Shanghai").unwrap();
    let offset = 4 * 3600; // 04:00 AM day boundary

    // 2026-12-23 03:59:59+08:00 -> still logical day 2026-12-22
    let before = time::wall_clock_ms(time::parse_date("2026-12-23").unwrap(), 3 * 3600 + 59 * 60 + 59, &tz).unwrap();
    let d_before = time::logical_date(before, &tz, offset).unwrap();
    assert_eq!(d_before.to_string(), "2026-12-22");

    // 2026-12-23 04:00:00+08:00 -> logical day 2026-12-23
    let at_boundary = time::wall_clock_ms(time::parse_date("2026-12-23").unwrap(), 4 * 3600, &tz).unwrap();
    let d_at = time::logical_date(at_boundary, &tz, offset).unwrap();
    assert_eq!(d_at.to_string(), "2026-12-23");

    let (start_ms, end_ms) = time::logical_day_bounds(d_at, &tz, offset).unwrap();
    assert_eq!(start_ms, at_boundary);
    assert_eq!(end_ms - start_ms, 86_400 * 1000);

    // Daytime 01:30 inside a logical day starting at 04:00 resolves to next civil date 01:30.
    let target_ms = time::daytime_target_ms(d_at, 3600 + 30 * 60, &tz, offset).unwrap();
    let expected = time::wall_clock_ms(time::parse_date("2026-12-24").unwrap(), 3600 + 30 * 60, &tz).unwrap();
    assert_eq!(target_ms, expected);
}

#[test]
fn timer_projection_soft_overdue_and_pause_snapshot() {
    let start_ms = 1_000_000;
    let state = TimerState::Timer { duration_secs: 60 };

    // 25s elapsed -> 35s remaining
    assert_eq!(
        timer::project_timer(start_ms, start_ms + 25_000, &state),
        ProjectedTimer::Countdown {
            remaining_secs: 35,
            duration_secs: 60,
            elapsed_secs: 25,
        }
    );

    // 90s elapsed -> soft boundary transitions to Overdue(+30s), never stops!
    assert_eq!(
        timer::project_timer(start_ms, start_ms + 90_000, &state),
        ProjectedTimer::Overdue {
            overdue_secs: 30,
            elapsed_secs: 90,
        }
    );

    // Pausing before zero freezes remaining time.
    assert_eq!(
        timer::snapshot_timer_at_pause(start_ms, start_ms + 25_000, &state),
        TimerState::Timer { duration_secs: 35 }
    );

    // Pausing after zero freezes overdue time, and resuming continues adding overdue.
    let frozen_overdue = timer::snapshot_timer_at_pause(start_ms, start_ms + 90_000, &state);
    assert_eq!(frozen_overdue, TimerState::Overdue { overdue_secs: 30 });
    assert_eq!(
        timer::project_timer(2_000_000, 2_015_000, &frozen_overdue),
        ProjectedTimer::Overdue {
            overdue_secs: 45,
            elapsed_secs: 15,
        }
    );

    // Stopwatch snapshot preserves elapsed seconds.
    let sw = TimerState::Stopwatch { start_secs: 120 };
    assert_eq!(
        timer::snapshot_timer_at_pause(start_ms, start_ms + 45_000, &sw),
        TimerState::Stopwatch { start_secs: 165 }
    );
}

#[test]
fn task_timer_resolution_follows_priority_rules() {
    let settings = Settings {
        default_task_timer: DefaultTaskTimer::FixedTimer { seconds: 1500 },
        ..Settings::default()
    };
    let mut task = Task {
        id: TaskId::new(),
        title: "Write RFC".into(),
        notes: String::new(),
        source: TaskSource::Local,
        is_important: true,
        importance_override: None,
        start_at_ms: Some(1_000_000),
        end_at_ms: Some(1_600_000),
        due_date: None,
        due_at_ms: None,
        all_day: false,
        queue: TaskQueue::Today,
        status: TaskStatus::Open,
        paused_snapshot: None,
        shortcut_id: None,
        repeating_id: None,
        occurrence_date: None,
        completed_at_ms: None,
        created_at_ms: 0,
        updated_at_ms: 0,
    };

    assert_eq!(task.placement(), TaskPlacement::Home);

    // Scheduled task with end_at_ms counts down to end_at_ms.
    assert_eq!(
        timer::resolve_task_timer(&task, 1_100_000, &settings, None, None, true),
        TimerState::Timer { duration_secs: 500 }
    );

    // Past end_at_ms starts immediately in Overdue.
    assert_eq!(
        timer::resolve_task_timer(&task, 1_650_000, &settings, None, None, true),
        TimerState::Overdue { overdue_secs: 50 }
    );

    // Paused snapshot resumes saved progress when resume_paused = true.
    task.paused_snapshot = Some(PausedSnapshot {
        target: PausedTarget::Task {
            task_id: task.id.clone(),
        },
        timer_state: TimerState::Timer { duration_secs: 222 },
        paused_at_ms: 1_200_000,
        original_interval_id: IntervalId::new(),
    });
    assert_eq!(
        timer::resolve_task_timer(&task, 1_300_000, &settings, None, None, true),
        TimerState::Timer { duration_secs: 222 }
    );

    // Without end_at_ms or paused_snapshot, uses global default_task_timer.
    task.paused_snapshot = None;
    task.end_at_ms = None;
    assert_eq!(
        timer::resolve_task_timer(&task, 1_300_000, &settings, None, None, true),
        TimerState::Timer {
            duration_secs: 1500
        }
    );
}

#[test]
fn interval_slicing_clamps_day_boundary_and_evaluates_goal_completion() {
    let parent_id = GoalId::new();
    let child_id = GoalId::new();
    let counter_id = GoalId::new();
    let checklist_goal_id = GoalId::new();
    let checklist_id = ChecklistId::new();

    let make_goal = |id: GoalId, parent: Option<GoalId>, goal_type: Option<GoalType>, cid: Option<ChecklistId>| Goal {
        id,
        parent_id: parent,
        name: "G".into(),
        symbol: String::new(),
        color: String::new(),
        home_sort: 0,
        hidden: false,
        goal_type,
        timer_type: TimerType::StopwatchZero,
        period: Period::default(),
        pomodoro_secs: None,
        timer_hints: Vec::new(),
        keep_screen_on: false,
        checklist_id: cid,
        created_at_ms: 0,
        updated_at_ms: 0,
    };

    let parent = make_goal(parent_id.clone(), None, Some(GoalType::Timer { seconds: 100 }), None);
    let child = make_goal(child_id.clone(), Some(parent_id.clone()), Some(GoalType::Timer { seconds: 60 }), None);
    let counter = make_goal(
        counter_id.clone(),
        None,
        Some(GoalType::Counter {
            count: 1,
            manual: false,
        }),
        None,
    );
    let cl_goal = make_goal(checklist_goal_id.clone(), None, Some(GoalType::Checklist), Some(checklist_id.clone()));

    let day_start = 10_000_000;
    let day_end = day_start + 86_400_000;
    let now_ms = day_start + 120_000;

    // Parent started 50s before day_start and ran 40s into today; child ran 80s today; counter just started at now_ms (0ms elapsed).
    let intervals = vec![
        Interval {
            id: IntervalId::new(),
            time_ms: day_start - 50_000,
            target: IntervalTarget::Goal { goal_id: parent_id.clone() },
            timer_state: TimerState::Stopwatch { start_secs: 0 },
            note: String::new(),
            updated_by: "test".into(),
        },
        Interval {
            id: IntervalId::new(),
            time_ms: day_start + 40_000,
            target: IntervalTarget::Goal { goal_id: child_id.clone() },
            timer_state: TimerState::Stopwatch { start_secs: 0 },
            note: String::new(),
            updated_by: "test".into(),
        },
        Interval {
            id: IntervalId::new(),
            time_ms: now_ms,
            target: IntervalTarget::Goal { goal_id: counter_id.clone() },
            timer_state: TimerState::Stopwatch { start_secs: 0 },
            note: String::new(),
            updated_by: "test".into(),
        },
    ];

    let spans = rules::slice_intervals_in_range(&intervals, day_start, day_end, now_ms);
    let usage = rules::aggregate_usage(&spans, day_start, day_end);
    let subtrees = rules::goal_subtrees(&[parent.clone(), child.clone(), counter.clone(), cl_goal.clone()]);
    let logical_day = time::parse_date("2026-12-23").unwrap();

    // Parent gets 40s direct + 80s child = 120s >= 100s -> completed!
    let p_prog = rules::evaluate_goal_progress(
        &parent,
        logical_day,
        "2026-12-23".into(),
        &subtrees[&parent_id],
        &usage.goals,
        None,
        None,
        0,
    );
    assert_eq!(p_prog.direct_secs, 40);
    assert_eq!(p_prog.total_secs, 120);
    assert!(p_prog.completed);

    // Counter { count: 1, manual: false } completes immediately upon launch even with 0ms elapsed!
    let c_prog = rules::evaluate_goal_progress(
        &counter,
        logical_day,
        "2026-12-23".into(),
        &subtrees[&counter_id],
        &usage.goals,
        None,
        None,
        0,
    );
    assert_eq!(c_prog.launch_count, 1);
    assert_eq!(c_prog.counter_value, 1);
    assert!(c_prog.completed);

    // Manual counter ignores launch_count and tracks explicit counter_delta (e.g. 5 book chapters).
    let manual_counter = make_goal(
        counter_id.clone(),
        None,
        Some(GoalType::Counter {
            count: 5,
            manual: true,
        }),
        None,
    );
    let mc_prog = rules::evaluate_goal_progress(
        &manual_counter,
        logical_day,
        "2026-12-23".into(),
        &subtrees[&counter_id],
        &usage.goals,
        None,
        None,
        3,
    );
    assert_eq!(mc_prog.counter_value, 3);
    assert!(!mc_prog.completed);
    let mc_done = rules::evaluate_goal_progress(
        &manual_counter,
        logical_day,
        "2026-12-23".into(),
        &subtrees[&counter_id],
        &usage.goals,
        None,
        None,
        5,
    );
    assert!(mc_done.completed);

    // Checklist goal completes only when all items are checked.
    let items = vec![
        ChecklistItem {
            id: ChecklistItemId::new(),
            checklist_id: checklist_id.clone(),
            title: "A".into(),
            checked: true,
            sort_order: 0,
            sub_checklist_id: None,
            shortcut_id: None,
            created_at_ms: 0,
            updated_at_ms: 0,
        },
        ChecklistItem {
            id: ChecklistItemId::new(),
            checklist_id: checklist_id.clone(),
            title: "B".into(),
            checked: false,
            sort_order: 1,
            sub_checklist_id: None,
            shortcut_id: None,
            created_at_ms: 0,
            updated_at_ms: 0,
        },
    ];
    let cl_prog = rules::evaluate_goal_progress(
        &cl_goal,
        logical_day,
        "2026-12-23".into(),
        &subtrees[&checklist_goal_id],
        &usage.goals,
        Some(&items),
        None,
        0,
    );
    assert!(!cl_prog.completed);
    assert_eq!(cl_prog.checklist_checked, Some(1));
    assert_eq!(cl_prog.checklist_total, Some(2));

    // Manual override forces completed.
    let cl_overridden = rules::evaluate_goal_progress(
        &cl_goal,
        logical_day,
        "2026-12-23".into(),
        &subtrees[&checklist_goal_id],
        &usage.goals,
        Some(&items),
        Some(true),
        0,
    );
    assert!(cl_overridden.completed);
}

#[test]
fn repeating_rules_and_cycle_detection_work() {
    let date = time::parse_date("2026-12-23").unwrap(); // Wednesday

    let every3 = RepeatingRule::EveryNDays {
        interval_days: 3,
        anchor_date: "2026-12-20".into(),
    };
    assert!(rules::repeating_matches_date(&every3, date).unwrap());
    assert!(!rules::repeating_matches_date(&every3, time::parse_date("2026-12-22").unwrap()).unwrap());

    let dow = RepeatingRule::DaysOfWeek {
        days: vec![Weekday::Wed],
    };
    assert!(rules::repeating_matches_date(&dow, date).unwrap());

    let dom = RepeatingRule::DaysOfMonth {
        days: vec![1, 23],
        last_day: false,
    };
    assert!(rules::repeating_matches_date(&dom, date).unwrap());

    let month_end = RepeatingRule::DaysOfMonth {
        days: vec![],
        last_day: true,
    };
    assert!(rules::validate_repeating_rule(&month_end).is_ok());
    assert!(rules::repeating_matches_date(&month_end, time::parse_date("2026-02-28").unwrap()).unwrap());
    assert!(!rules::repeating_matches_date(&month_end, time::parse_date("2026-02-27").unwrap()).unwrap());
    assert!(rules::repeating_matches_date(&month_end, time::parse_date("2026-04-30").unwrap()).unwrap());
    assert!(rules::repeating_matches_date(&month_end, time::parse_date("2024-02-29").unwrap()).unwrap());

    let doy = RepeatingRule::DaysOfYear {
        dates: vec![MonthDay { month: 12, day: 23 }],
    };
    assert!(rules::repeating_matches_date(&doy, date).unwrap());

    // Goal cycle check: A -> B -> C; setting A's parent to C must detect cycle.
    let (a, b, c) = (GoalId::new(), GoalId::new(), GoalId::new());
    let mut parents = HashMap::new();
    parents.insert(a.clone(), None);
    parents.insert(b.clone(), Some(a.clone()));
    parents.insert(c.clone(), Some(b.clone()));
    assert!(rules::would_create_goal_cycle(&a, &c, &parents));
    assert!(!rules::would_create_goal_cycle(&c, &a, &parents));

    // Importance derivation honors manual override over threshold.
    assert!(rules::derive_calendar_task_importance(Some(3), 3, None));
    assert!(!rules::derive_calendar_task_importance(Some(2), 3, None));
    assert!(rules::derive_calendar_task_importance(Some(1), 3, Some(true)));
    assert!(!rules::derive_calendar_task_importance(Some(3), 3, Some(false)));
}
