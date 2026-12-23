use crate::{
    model::{DefaultTaskTimer, Goal, GoalType, Settings, Task, TimerState, TimerType},
    time::{self, TimeError},
};
use jiff::{civil::Date, tz::TimeZone};
use serde::{Deserialize, Serialize};

/// Live projected display state computed from `(start_ms, now_ms, timer_state)`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum ProjectedTimer {
    Countdown {
        remaining_secs: u64,
        duration_secs: u64,
        elapsed_secs: u64,
    },
    Overdue {
        overdue_secs: u64,
        elapsed_secs: u64,
    },
    Stopwatch {
        display_secs: u64,
        elapsed_secs: u64,
    },
}

/// Projects the live timer display at `now_ms` without mutating or stopping at zero.
pub fn project_timer(start_ms: i64, now_ms: i64, state: &TimerState) -> ProjectedTimer {
    let elapsed_secs = ((now_ms - start_ms).max(0) / 1000) as u64;
    match *state {
        TimerState::Timer { duration_secs } => {
            if elapsed_secs < duration_secs {
                ProjectedTimer::Countdown {
                    remaining_secs: duration_secs - elapsed_secs,
                    duration_secs,
                    elapsed_secs,
                }
            } else {
                ProjectedTimer::Overdue {
                    overdue_secs: elapsed_secs - duration_secs,
                    elapsed_secs,
                }
            }
        }
        TimerState::Overdue { overdue_secs } => ProjectedTimer::Overdue {
            overdue_secs: overdue_secs.saturating_add(elapsed_secs),
            elapsed_secs,
        },
        TimerState::Stopwatch { start_secs } => ProjectedTimer::Stopwatch {
            display_secs: start_secs.saturating_add(elapsed_secs),
            elapsed_secs,
        },
    }
}

/// Freezes an active interval's timer progress at `pause_ms` so it can be resumed cleanly after a Break.
pub fn snapshot_timer_at_pause(start_ms: i64, pause_ms: i64, state: &TimerState) -> TimerState {
    let elapsed_secs = ((pause_ms - start_ms).max(0) / 1000) as u64;
    match *state {
        TimerState::Timer { duration_secs } => {
            if elapsed_secs < duration_secs {
                TimerState::Timer {
                    duration_secs: duration_secs - elapsed_secs,
                }
            } else {
                TimerState::Overdue {
                    overdue_secs: elapsed_secs - duration_secs,
                }
            }
        }
        TimerState::Overdue { overdue_secs } => TimerState::Overdue {
            overdue_secs: overdue_secs.saturating_add(elapsed_secs),
        },
        TimerState::Stopwatch { start_secs } => TimerState::Stopwatch {
            start_secs: start_secs.saturating_add(elapsed_secs),
        },
    }
}

/// Resolves the initial `TimerState` when switching to a `Goal`.
#[allow(clippy::too_many_arguments)]
pub fn resolve_goal_timer(
    goal: &Goal,
    period_accumulated_secs: u64,
    today_accumulated_secs: u64,
    now_ms: i64,
    logical_day: Date,
    tz: &TimeZone,
    settings: &Settings,
    duration_override: Option<u64>,
    timer_state_override: Option<TimerState>,
) -> Result<TimerState, TimeError> {
    if let Some(explicit) = timer_state_override {
        return Ok(explicit);
    }
    if let Some(duration_secs) = duration_override {
        return Ok(TimerState::Timer { duration_secs });
    }
    match goal.timer_type {
        TimerType::FixedTimer { seconds } => Ok(TimerState::Timer {
            duration_secs: seconds,
        }),
        TimerType::RestOfGoal => match goal.goal_type {
            Some(GoalType::Timer { seconds }) => {
                let remaining = seconds.saturating_sub(period_accumulated_secs);
                if remaining > 0 {
                    Ok(TimerState::Timer {
                        duration_secs: remaining,
                    })
                } else {
                    Ok(TimerState::Stopwatch {
                        start_secs: period_accumulated_secs,
                    })
                }
            }
            _ => Ok(TimerState::Stopwatch {
                start_secs: today_accumulated_secs,
            }),
        },
        TimerType::TimerPicker => {
            if let Some(&hint) = goal.timer_hints.first() {
                Ok(TimerState::Timer {
                    duration_secs: hint,
                })
            } else {
                Ok(resolve_default_task_timer(&settings.default_task_timer))
            }
        }
        TimerType::StopwatchZero => Ok(TimerState::Stopwatch { start_secs: 0 }),
        TimerType::StopwatchDaily => Ok(TimerState::Stopwatch {
            start_secs: today_accumulated_secs,
        }),
        TimerType::Daytime { seconds_of_day } => {
            let target_ms = time::daytime_target_ms(
                logical_day,
                seconds_of_day,
                tz,
                settings.day_start_offset_seconds,
            )?;
            Ok(countdown_or_overdue_until(now_ms, target_ms))
        }
    }
}

/// Resolves the initial `TimerState` when switching to a `Task`.
///
/// Rules from spec:
/// - Explicit override wins.
/// - If `resume_paused` is true and the task has a `paused_snapshot`, restore that timer state.
/// - If the task has `end_at_ms`, count down to `end_at_ms` (transitioning immediately to `Overdue` if already past).
/// - Otherwise use `settings.default_task_timer`.
pub fn resolve_task_timer(
    task: &Task,
    now_ms: i64,
    settings: &Settings,
    duration_override: Option<u64>,
    timer_state_override: Option<TimerState>,
    resume_paused: bool,
) -> TimerState {
    if let Some(explicit) = timer_state_override {
        return explicit;
    }
    if let Some(duration_secs) = duration_override {
        return TimerState::Timer { duration_secs };
    }
    if resume_paused && let Some(paused) = &task.paused_snapshot {
        return paused.timer_state.clone();
    }
    if let Some(end_at_ms) = task.end_at_ms {
        return countdown_or_overdue_until(now_ms, end_at_ms);
    }
    resolve_default_task_timer(&settings.default_task_timer)
}

pub fn resolve_small_tasks_timer(
    settings: &Settings,
    duration_override: Option<u64>,
    timer_state_override: Option<TimerState>,
) -> TimerState {
    if let Some(explicit) = timer_state_override {
        return explicit;
    }
    if let Some(duration_secs) = duration_override {
        return TimerState::Timer { duration_secs };
    }
    resolve_default_task_timer(&settings.default_small_tasks_timer)
}

pub fn resolve_free_time_timer(
    duration_override: Option<u64>,
    timer_state_override: Option<TimerState>,
) -> TimerState {
    if let Some(explicit) = timer_state_override {
        return explicit;
    }
    if let Some(duration_secs) = duration_override {
        return TimerState::Timer { duration_secs };
    }
    TimerState::Stopwatch { start_secs: 0 }
}

pub fn resolve_break_duration(
    goal_pomodoro_secs: Option<u64>,
    settings: &Settings,
    duration_override: Option<u64>,
) -> u64 {
    duration_override
        .or(goal_pomodoro_secs)
        .unwrap_or(settings.default_break_secs)
}

fn resolve_default_task_timer(strategy: &DefaultTaskTimer) -> TimerState {
    match *strategy {
        DefaultTaskTimer::Stopwatch => TimerState::Stopwatch { start_secs: 0 },
        DefaultTaskTimer::FixedTimer { seconds } => TimerState::Timer {
            duration_secs: seconds,
        },
    }
}

fn countdown_or_overdue_until(now_ms: i64, target_ms: i64) -> TimerState {
    if target_ms > now_ms {
        TimerState::Timer {
            duration_secs: ((target_ms - now_ms) / 1000) as u64,
        }
    } else {
        TimerState::Overdue {
            overdue_secs: ((now_ms - target_ms) / 1000) as u64,
        }
    }
}
