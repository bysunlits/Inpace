import { projectTimer } from "../timer/clock";
import type {
  BreakRequest,
  CreateTaskRequest,
  Goal,
  GoalView,
  Interval,
  PatchSettingsRequest,
  PausedTarget,
  SnapshotResponse,
  SwitchRequest,
  Task,
  TaskView,
  TimerState,
  UpdateTaskRequest,
} from "../types/inpace";

const SNAPSHOT_CACHE_KEY = "inpace.cachedSnapshot.v1";

interface CachedSnapshotPayload {
  baseUrl: string;
  savedAtMs: number;
  snapshot: SnapshotResponse;
}

/**
 * Read-only display cache for instant 0ms cold-start rendering (stale-while-revalidate).
 * Never queues or buffers writes offline; server remains the single source of truth.
 */
export function loadCachedSnapshot(baseUrl: string): SnapshotResponse | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(SNAPSHOT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedSnapshotPayload>;
    if (!parsed || parsed.baseUrl !== baseUrl.replace(/\/+$/, "") || !parsed.snapshot) {
      return null;
    }
    return parsed.snapshot;
  } catch {
    return null;
  }
}

export function saveCachedSnapshot(baseUrl: string, snapshot: SnapshotResponse): void {
  if (typeof localStorage === "undefined") return;
  try {
    const payload: CachedSnapshotPayload = {
      baseUrl: baseUrl.replace(/\/+$/, ""),
      savedAtMs: Date.now(),
      snapshot,
    };
    localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private mode restrictions.
  }
}

export function clearCachedSnapshot(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(SNAPSHOT_CACHE_KEY);
  } catch {
    // Ignore.
  }
}

function makeActive(interval: Interval, nowMs: number) {
  return {
    interval,
    projected: projectTimer(interval.time_ms, nowMs, interval.timer_state),
  };
}

function predictGoalTimerState(
  gv: GoalView,
  snap: SnapshotResponse,
  nowMs: number,
  durationSecs?: number,
  explicit?: TimerState,
): TimerState {
  if (explicit) return explicit;
  if (durationSecs && durationSecs > 0) return { kind: "timer", duration_secs: durationSecs };
  const g: Goal = gv.goal;
  switch (g.timer_type.kind) {
    case "fixed_timer":
      return { kind: "timer", duration_secs: g.timer_type.seconds };
    case "rest_of_goal": {
      const target = g.goal_type?.kind === "timer" ? g.goal_type.seconds : 0;
      const rem = target - gv.progress.total_secs;
      if (rem > 0) return { kind: "timer", duration_secs: rem };
      return { kind: "stopwatch", start_secs: gv.progress.total_secs };
    }
    case "stopwatch_daily":
      return { kind: "stopwatch", start_secs: gv.progress.total_secs };
    case "daytime": {
      const targetMs = snap.day_start_ms + g.timer_type.seconds_of_day * 1000;
      const diffSecs = Math.floor((targetMs - nowMs) / 1000);
      if (diffSecs > 0) return { kind: "timer", duration_secs: diffSecs };
      return { kind: "overdue", overdue_secs: Math.abs(diffSecs) };
    }
    case "timer_picker":
    case "stopwatch_zero":
    default:
      return { kind: "stopwatch", start_secs: 0 };
  }
}

function predictTaskTimerState(
  task: Task,
  snap: SnapshotResponse,
  nowMs: number,
  durationSecs?: number,
  explicit?: TimerState,
  resumePaused = true,
): TimerState {
  if (explicit) return explicit;
  if (durationSecs && durationSecs > 0) return { kind: "timer", duration_secs: durationSecs };
  if (resumePaused && task.paused_snapshot) {
    return task.paused_snapshot.timer_state;
  }
  if (task.end_at_ms !== null && !task.all_day) {
    const diffSecs = Math.floor((task.end_at_ms - nowMs) / 1000);
    if (diffSecs > 0) return { kind: "timer", duration_secs: diffSecs };
    return { kind: "overdue", overdue_secs: Math.abs(diffSecs) };
  }
  if (snap.settings.default_task_timer.kind === "fixed_timer") {
    return { kind: "timer", duration_secs: snap.settings.default_task_timer.seconds };
  }
  return { kind: "stopwatch", start_secs: 0 };
}

function findTaskView(snap: SnapshotResponse, taskId: string): TaskView | null {
  for (const list of [snap.home_tasks, snap.small_tasks, snap.other_tasks]) {
    const found = list.find((tv) => tv.task.id === taskId);
    if (found) return found;
  }
  return null;
}

function placeTaskViews(
  snap: SnapshotResponse,
  taskId: string,
  updater: (tv: TaskView) => TaskView | null,
): Pick<SnapshotResponse, "home_tasks" | "small_tasks" | "other_tasks"> {
  const existing = findTaskView(snap, taskId);
  const home = snap.home_tasks.filter((tv) => tv.task.id !== taskId);
  const small = snap.small_tasks.filter((tv) => tv.task.id !== taskId);
  const other = snap.other_tasks.filter((tv) => tv.task.id !== taskId);

  if (!existing) {
    return { home_tasks: home, small_tasks: small, other_tasks: other };
  }

  const next = updater(existing);
  if (!next) {
    return { home_tasks: home, small_tasks: small, other_tasks: other };
  }

  const t = next.task;
  const isActiveToday =
    t.status === "open" &&
    (t.source.kind === "local"
      ? t.queue.kind === "today"
      : !t.due_date || t.due_date <= snap.logical_date);

  if (isActiveToday) {
    if (t.is_important) {
      home.push({ ...next, placement: "home" });
    } else {
      small.push({ ...next, placement: "small_tasks" });
    }
  } else {
    other.unshift({ ...next, placement: t.is_important ? "home" : "small_tasks" });
  }

  return { home_tasks: home, small_tasks: small, other_tasks: other };
}

export function optimisticCompleteTask(
  snap: SnapshotResponse,
  taskId: string,
  switchToFreeTimeIfActive: boolean,
  nowMs: number,
): SnapshotResponse {
  const buckets = placeTaskViews(snap, taskId, (tv) => ({
    ...tv,
    task: {
      ...tv.task,
      status: "completed",
      completed_at_ms: nowMs,
      paused_snapshot: null,
      updated_at_ms: nowMs,
    },
  }));

  let active = snap.active;
  if (
    switchToFreeTimeIfActive &&
    active.interval.target.kind === "task" &&
    active.interval.target.task_id === taskId
  ) {
    active = makeActive(
      {
        id: `opt-${nowMs}`,
        time_ms: Math.max(nowMs, active.interval.time_ms + 1),
        target: { kind: "free_time" },
        timer_state: { kind: "stopwatch", start_secs: 0 },
        note: "",
        updated_by: "optimistic",
      },
      nowMs,
    );
  }

  return { ...snap, ...buckets, active };
}

export function optimisticReopenTask(
  snap: SnapshotResponse,
  taskId: string,
  nowMs: number,
): SnapshotResponse {
  const buckets = placeTaskViews(snap, taskId, (tv) => ({
    ...tv,
    task: {
      ...tv.task,
      status: "open",
      completed_at_ms: null,
      updated_at_ms: nowMs,
    },
  }));
  return { ...snap, ...buckets };
}

export function optimisticDismissTask(
  snap: SnapshotResponse,
  taskId: string,
  switchToFreeTimeIfActive: boolean,
  nowMs: number,
): SnapshotResponse {
  const buckets = placeTaskViews(snap, taskId, (tv) => ({
    ...tv,
    task: {
      ...tv.task,
      status: "dismissed",
      completed_at_ms: null,
      paused_snapshot: null,
      updated_at_ms: nowMs,
    },
  }));
  let active = snap.active;
  if (
    switchToFreeTimeIfActive &&
    active.interval.target.kind === "task" &&
    active.interval.target.task_id === taskId
  ) {
    active = makeActive(
      {
        id: `opt-${nowMs}`,
        time_ms: Math.max(nowMs, active.interval.time_ms + 1),
        target: { kind: "free_time" },
        timer_state: { kind: "stopwatch", start_secs: 0 },
        note: "",
        updated_by: "optimistic",
      },
      nowMs,
    );
  }
  return { ...snap, ...buckets, active };
}

export function optimisticCreateTask(
  snap: SnapshotResponse,
  req: CreateTaskRequest,
  nowMs: number,
): SnapshotResponse {
  const isImportant = Boolean(req.is_important);
  const queue = req.queue ?? { kind: "today" };
  const tempTask: Task = {
    id: `opt-task-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
    title: req.title.trim(),
    notes: req.notes ?? "",
    source: { kind: "local" },
    is_important: isImportant,
    importance_override: null,
    start_at_ms: req.start_at_ms ?? null,
    end_at_ms: req.end_at_ms ?? null,
    due_date: req.due_date ?? null,
    due_at_ms: req.due_at_ms ?? null,
    all_day: Boolean(req.all_day),
    queue,
    status: "open",
    paused_snapshot: null,
    shortcut_id: req.shortcut_id ?? null,
    repeating_id: null,
    occurrence_date: null,
    completed_at_ms: null,
    created_at_ms: nowMs,
    updated_at_ms: nowMs,
  };
  const tv: TaskView = {
    task: tempTask,
    placement: isImportant ? "home" : "small_tasks",
    tracked_secs_today: 0,
    tracked_secs_total: 0,
  };
  if (queue.kind === "today") {
    return isImportant
      ? { ...snap, home_tasks: [...snap.home_tasks, tv] }
      : { ...snap, small_tasks: [...snap.small_tasks, tv] };
  }
  return { ...snap, other_tasks: [tv, ...snap.other_tasks] };
}

export function optimisticUpdateTask(
  snap: SnapshotResponse,
  taskId: string,
  req: UpdateTaskRequest,
  nowMs: number,
): SnapshotResponse {
  const buckets = placeTaskViews(snap, taskId, (tv) => ({
    ...tv,
    task: {
      ...tv.task,
      title: req.title !== undefined ? req.title.trim() : tv.task.title,
      notes: req.notes !== undefined ? req.notes : tv.task.notes,
      is_important: req.is_important !== undefined ? req.is_important : tv.task.is_important,
      start_at_ms: req.start_at_ms !== undefined ? req.start_at_ms : tv.task.start_at_ms,
      end_at_ms: req.end_at_ms !== undefined ? req.end_at_ms : tv.task.end_at_ms,
      due_date: req.due_date !== undefined ? req.due_date : tv.task.due_date,
      due_at_ms: req.due_at_ms !== undefined ? req.due_at_ms : tv.task.due_at_ms,
      all_day: req.all_day !== undefined ? req.all_day : tv.task.all_day,
      queue: req.queue !== undefined ? req.queue : tv.task.queue,
      shortcut_id: req.shortcut_id !== undefined ? req.shortcut_id : tv.task.shortcut_id,
      updated_at_ms: nowMs,
    },
  }));
  return { ...snap, ...buckets };
}

export function optimisticDeleteTask(snap: SnapshotResponse, taskId: string): SnapshotResponse {
  const buckets = placeTaskViews(snap, taskId, () => null);
  return { ...snap, ...buckets };
}

export function optimisticToggleChecklistItem(
  snap: SnapshotResponse,
  itemId: string,
  checked: boolean,
): SnapshotResponse {
  let touchedChecklistId: string | null = null;
  const checklists = snap.checklists.map((cv) => {
    const idx = cv.items.findIndex((i) => i.id === itemId);
    if (idx < 0) return cv;
    touchedChecklistId = cv.checklist.id;
    const items = cv.items.map((i) => (i.id === itemId ? { ...i, checked } : i));
    return { ...cv, items };
  });

  if (!touchedChecklistId) return snap;

  const updatedCl = checklists.find((c) => c.checklist.id === touchedChecklistId);
  const checkedCount = updatedCl ? updatedCl.items.filter((i) => i.checked).length : 0;
  const totalCount = updatedCl ? updatedCl.items.length : 0;

  const goals = snap.goals.map((gv) => {
    if (gv.goal.checklist_id !== touchedChecklistId || gv.goal.goal_type?.kind !== "checklist") {
      return gv;
    }
    const computedCompleted = totalCount > 0 && checkedCount === totalCount;
    const completed =
      gv.progress.manual_override !== null ? gv.progress.manual_override : computedCompleted;
    return {
      ...gv,
      progress: {
        ...gv.progress,
        checklist_checked: checkedCount,
        checklist_total: totalCount,
        completed,
      },
    };
  });

  return { ...snap, checklists, goals };
}

export function optimisticAdjustGoalCounter(
  snap: SnapshotResponse,
  goalId: string,
  req: { delta?: number; value?: number },
): SnapshotResponse {
  const goals = snap.goals.map((gv) => {
    if (gv.goal.id !== goalId || gv.goal.goal_type?.kind !== "counter") return gv;
    const cur = gv.progress.counter_value ?? gv.progress.launch_count;
    const nextVal =
      req.value !== undefined ? Math.max(0, req.value) : Math.max(0, cur + (req.delta ?? 1));
    const computedCompleted = nextVal >= gv.goal.goal_type.count;
    const completed =
      gv.progress.manual_override !== null ? gv.progress.manual_override : computedCompleted;
    return {
      ...gv,
      progress: {
        ...gv.progress,
        counter_value: nextVal,
        completed,
      },
    };
  });
  return { ...snap, goals };
}

export function optimisticOverrideGoal(
  snap: SnapshotResponse,
  goalId: string,
  completed: boolean | null,
): SnapshotResponse {
  const goals = snap.goals.map((gv) => {
    if (gv.goal.id !== goalId) return gv;
    let nextCompleted = gv.progress.completed;
    if (completed !== null) {
      nextCompleted = completed;
    } else if (gv.goal.goal_type === null) {
      nextCompleted = true;
    } else if (gv.goal.goal_type.kind === "timer") {
      nextCompleted = gv.progress.total_secs >= gv.goal.goal_type.seconds;
    } else if (gv.goal.goal_type.kind === "counter") {
      nextCompleted =
        (gv.progress.counter_value ?? gv.progress.launch_count) >= gv.goal.goal_type.count;
    } else if (gv.goal.goal_type.kind === "checklist") {
      const tot = gv.progress.checklist_total ?? 0;
      const chk = gv.progress.checklist_checked ?? 0;
      nextCompleted = tot > 0 && chk === tot;
    }
    return {
      ...gv,
      progress: {
        ...gv.progress,
        manual_override: completed,
        completed: nextCompleted,
      },
    };
  });
  return { ...snap, goals };
}

export function optimisticOverrideSmallTasks(
  snap: SnapshotResponse,
  completed: boolean | null,
): SnapshotResponse {
  const target = snap.builtin.small_tasks_target_secs ?? null;
  const nextCompleted =
    completed !== null
      ? completed
      : target !== null && target > 0 && snap.builtin.small_tasks_secs_today >= target;
  return {
    ...snap,
    builtin: {
      ...snap.builtin,
      small_tasks_manual_override: completed,
      small_tasks_completed: nextCompleted,
    },
  };
}

export function optimisticSwitchInterval(
  snap: SnapshotResponse,
  req: SwitchRequest,
  nowMs: number,
): SnapshotResponse {
  const cutMs = Math.max(nowMs, snap.active.interval.time_ms + 1);
  let timerState: TimerState = { kind: "stopwatch", start_secs: 0 };
  let goals = snap.goals;

  if (req.target.kind === "goal") {
    const goalId = req.target.goal_id;
    const gv = snap.goals.find((g) => g.goal.id === goalId);
    if (gv) {
      timerState = predictGoalTimerState(gv, snap, cutMs, req.duration_secs, req.timer_state);
      goals = snap.goals.map((item) => {
        if (item.goal.id !== goalId) return item;
        const nextLaunches = item.progress.launch_count + 1;
        let nextCounter = item.progress.counter_value ?? item.progress.launch_count;
        let completed = item.progress.completed;
        if (item.goal.goal_type?.kind === "counter" && !item.goal.goal_type.manual) {
          nextCounter += 1;
          if (item.progress.manual_override === null) {
            completed = nextCounter >= item.goal.goal_type.count;
          }
        }
        return {
          ...item,
          progress: {
            ...item.progress,
            launch_count: nextLaunches,
            counter_value: nextCounter,
            completed,
          },
        };
      });
    }
  } else if (req.target.kind === "task") {
    const tv = findTaskView(snap, req.target.task_id);
    if (tv) {
      timerState = predictTaskTimerState(
        tv.task,
        snap,
        cutMs,
        req.duration_secs,
        req.timer_state,
        req.resume_paused ?? true,
      );
    }
  } else if (req.target.kind === "small_tasks") {
    if (req.timer_state) {
      timerState = req.timer_state;
    } else if (req.duration_secs && req.duration_secs > 0) {
      timerState = { kind: "timer", duration_secs: req.duration_secs };
    } else if (snap.settings.default_small_tasks_timer.kind === "fixed_timer") {
      timerState = { kind: "timer", duration_secs: snap.settings.default_small_tasks_timer.seconds };
    }
  } else {
    if (req.timer_state) {
      timerState = req.timer_state;
    } else if (req.duration_secs && req.duration_secs > 0) {
      timerState = { kind: "timer", duration_secs: req.duration_secs };
    }
  }

  const nextInterval: Interval = {
    id: `opt-${cutMs}`,
    time_ms: cutMs,
    target: req.target,
    timer_state: timerState,
    note: req.note ?? "",
    updated_by: "optimistic",
  };

  return {
    ...snap,
    goals,
    active: makeActive(nextInterval, nowMs),
  };
}

export function optimisticStartBreak(
  snap: SnapshotResponse,
  req: BreakRequest,
  nowMs: number,
): SnapshotResponse {
  const cur = snap.active.interval;
  if (cur.target.kind === "break") return snap;
  const pausedTarget: PausedTarget = cur.target;
  const cutMs = Math.max(nowMs, cur.time_ms + 1);
  const proj = projectTimer(cur.time_ms, cutMs, cur.timer_state);
  const frozen: TimerState =
    proj.phase === "countdown"
      ? { kind: "timer", duration_secs: proj.remaining_secs }
      : proj.phase === "overdue"
        ? { kind: "overdue", overdue_secs: proj.overdue_secs }
        : { kind: "stopwatch", start_secs: proj.display_secs };

  let breakSecs = req.duration_secs ?? snap.settings.default_break_secs;
  if (!req.duration_secs && pausedTarget.kind === "goal") {
    const g = snap.goals.find((x) => x.goal.id === pausedTarget.goal_id)?.goal;
    if (g?.pomodoro_secs) breakSecs = g.pomodoro_secs;
  }

  const nextInterval: Interval = {
    id: `opt-${cutMs}`,
    time_ms: cutMs,
    target: {
      kind: "break",
      paused: {
        target: pausedTarget,
        timer_state: frozen,
        paused_at_ms: cutMs,
        original_interval_id: cur.id,
      },
    },
    timer_state: { kind: "timer", duration_secs: breakSecs },
    note: req.note ?? "",
    updated_by: "optimistic",
  };

  return {
    ...snap,
    active: makeActive(nextInterval, nowMs),
  };
}

export function optimisticResumeBreak(
  snap: SnapshotResponse,
  nowMs: number,
): SnapshotResponse {
  const cur = snap.active.interval;
  if (cur.target.kind !== "break") return snap;
  const paused = cur.target.paused;
  const cutMs = Math.max(nowMs, cur.time_ms + 1);
  const nextInterval: Interval = {
    id: `opt-${cutMs}`,
    time_ms: cutMs,
    target: paused.target,
    timer_state: paused.timer_state,
    note: "",
    updated_by: "optimistic",
  };
  return {
    ...snap,
    active: makeActive(nextInterval, nowMs),
  };
}

export function optimisticUpdateInterval(
  snap: SnapshotResponse,
  intervalId: string,
  req: { note?: string; time_ms?: number },
  nowMs: number,
): SnapshotResponse {
  if (snap.active.interval.id !== intervalId) return snap;
  const nextInterval: Interval = {
    ...snap.active.interval,
    note: req.note !== undefined ? req.note : snap.active.interval.note,
    time_ms: req.time_ms !== undefined ? req.time_ms : snap.active.interval.time_ms,
  };
  return {
    ...snap,
    active: makeActive(nextInterval, nowMs),
  };
}

export function optimisticPatchSettings(
  snap: SnapshotResponse,
  req: PatchSettingsRequest,
): SnapshotResponse {
  const nextSettings = { ...snap.settings, ...req };
  const target =
    req.small_tasks_daily_goal_secs !== undefined
      ? req.small_tasks_daily_goal_secs
      : snap.builtin.small_tasks_target_secs ?? null;
  const smallCompleted =
    snap.builtin.small_tasks_manual_override !== null &&
    snap.builtin.small_tasks_manual_override !== undefined
      ? snap.builtin.small_tasks_manual_override
      : target !== null && target > 0 && snap.builtin.small_tasks_secs_today >= target;
  return {
    ...snap,
    settings: nextSettings,
    builtin: {
      ...snap.builtin,
      small_tasks_target_secs: target,
      small_tasks_completed: smallCompleted,
    },
  };
}
