import { openExternalUri } from "../platform/config";
import { estimateServerNowMs, formatDuration } from "../timer/clock";
import type {
  ChecklistView,
  GoalView,
  ProjectedTimer,
  SnapshotResponse,
} from "../types/inpace";
import type { UiContext } from "./context";
import {
  COLOR_JADE,
  COLOR_SAGE,
  COLOR_SAND,
  civilDateOfMs,
  describeIntervalTarget,
  describePausedTarget,
  esc,
  findTaskById,
  fmtHHMM,
  fmtLogicalDateCn,
  fmtMins,
  fmtSecsCompact,
  fmtTaskSchedule,
  fmtTimerStateBrief,
  logicalDayStartMs,
  resolveGoalColor,
} from "./format";

const expandedSubChecklists = new Set<string>();
let showInactiveGoals = false;

export function formatProjectedDigits(proj: ProjectedTimer): { text: string; isOverdue: boolean } {
  switch (proj.phase) {
    case "countdown":
      return { text: formatDuration(proj.remaining_secs), isOverdue: false };
    case "overdue":
      return { text: `+${formatDuration(proj.overdue_secs)}`, isOverdue: true };
    case "stopwatch":
      return { text: formatDuration(proj.display_secs), isOverdue: false };
  }
}

export function renderHomeView(container: HTMLElement, ctx: UiContext): void {
  const st = ctx.store.getState();
  const snap = st.snapshot;
  if (!snap) {
    container.innerHTML = `<div class="hero glass hero--run"><div class="empty-row">正在同步时间流...</div></div>`;
    return;
  }

  const proj = ctx.store.getProjectedActiveTimer() ?? snap.active.projected;
  const digits = formatProjectedDigits(proj);
  const active = snap.active.interval;
  const isBreak = active.target.kind === "break";
  const isFree = active.target.kind === "free_time";
  const targetMeta = describeIntervalTarget(active.target, snap);
  const tz = snap.settings.timezone;

  // Read-only calendar markers matching today (e.g. public holidays from google_readonly).
  const todayMarkers = snap.calendar_markers.filter((m) => {
    if (m.start_date) {
      if (m.end_date) {
        return snap.logical_date >= m.start_date && snap.logical_date < m.end_date;
      }
      return m.start_date === snap.logical_date;
    }
    if (m.start_at_ms !== null) {
      const end = m.end_at_ms ?? m.start_at_ms + 1;
      return m.start_at_ms < snap.day_end_ms && end > snap.day_start_ms;
    }
    return false;
  });

  const markerBadges = todayMarkers
    .slice(0, 2)
    .map((m) => `<span class="badge badge--sand">${esc(m.title)}</span>`)
    .join("");

  const activeTask =
    active.target.kind === "task" ? findTaskById(snap, active.target.task_id) : null;
  const activeTaskShortcut = activeTask?.shortcut_id
    ? snap.shortcuts.find((s) => s.id === activeTask.shortcut_id)
    : null;

  const activeGoalId = active.target.kind === "goal" ? active.target.goal_id : null;
  const activeGoal = activeGoalId
    ? snap.goals.find((g) => g.goal.id === activeGoalId) ?? null
    : null;

  // Inline checklist for active Goal OR active FreeTime (when free_time_checklist_id is configured).
  const activeInlineChecklistId =
    activeGoal?.goal.checklist_id ??
    (isFree ? (snap.settings.free_time_checklist_id ?? null) : null);
  const activeInlineChecklist = activeInlineChecklistId
    ? snap.checklists.find((c) => c.checklist.id === activeInlineChecklistId) ?? null
    : null;

  const activeCounter =
    activeGoal && activeGoal.goal.goal_type?.kind === "counter"
      ? {
          goalId: activeGoal.goal.id,
          current: activeGoal.progress.counter_value ?? activeGoal.progress.launch_count,
          target: activeGoal.goal.goal_type.count,
          completed: activeGoal.progress.completed,
        }
      : null;

  const pausedSummary =
    active.target.kind === "break"
      ? (() => {
          const pt = describePausedTarget(active.target.paused.target, snap);
          return `${pt.title} · ${fmtTimerStateBrief(active.target.paused.timer_state)}`;
        })()
      : null;

  const canRestartRound =
    (digits.isOverdue && !isFree) ||
    (isBreak && active.target.kind === "break" && active.target.paused.target.kind !== "free_time");

  const heroClass = isBreak ? "hero--break" : digits.isOverdue ? "hero--over" : "hero--run";
  const heroStateText = isBreak
    ? "休息中"
    : digits.isOverdue
      ? "已超时"
      : isFree
        ? "自由时间"
        : "正在进行";

  // Visual hierarchy for Goals: uncompleted active-today first -> completed active-today -> inactive-today.
  const visibleGoals = snap.goals.filter((g) => !g.goal.hidden);
  const activeUncompleted = visibleGoals.filter((g) => g.progress.active_today && !g.progress.completed);
  const activeCompleted = visibleGoals.filter((g) => g.progress.active_today && g.progress.completed);
  const inactiveGoals = visibleGoals.filter((g) => !g.progress.active_today);
  const foldInactive = Boolean(snap.settings.hide_inactive_goals) && !showInactiveGoals;
  const orderedGoals = foldInactive
    ? [...activeUncompleted, ...activeCompleted]
    : [...activeUncompleted, ...activeCompleted, ...inactiveGoals];

  // Daily goal progress pill in top bar (counts active-today goals with real criteria + SmallTasks if targeted).
  const trackedGoalTotal =
    visibleGoals.filter((g) => g.progress.active_today && g.goal.goal_type !== null).length +
    (snap.builtin.small_tasks_target_secs ? 1 : 0);
  const trackedGoalDone =
    visibleGoals.filter(
      (g) => g.progress.active_today && g.goal.goal_type !== null && g.progress.completed,
    ).length +
    (snap.builtin.small_tasks_target_secs && snap.builtin.small_tasks_completed ? 1 : 0);
  const dailySummaryBadge =
    trackedGoalTotal > 0
      ? trackedGoalDone >= trackedGoalTotal
        ? `<span class="badge badge--jade">今日全清 ✓</span>`
        : `<span class="badge">目标 ${trackedGoalDone}/${trackedGoalTotal}</span>`
      : "";

  const pinnedChecklists = snap.checklists.filter((c) => c.checklist.on_home);
  const pinnedShortcuts = snap.shortcuts.filter((s) => s.on_home);
  const pinnedFolders = snap.note_folders.filter((f) => f.on_home);
  const hasPinnedStrip =
    pinnedChecklists.length > 0 || pinnedShortcuts.length > 0 || pinnedFolders.length > 0;

  // SmallTasks daily progress metrics
  const smallTargetSecs = snap.builtin.small_tasks_target_secs ?? null;
  const smallSecsToday = snap.builtin.small_tasks_secs_today;
  const smallDone = Boolean(snap.builtin.small_tasks_completed);
  const smallPct =
    smallTargetSecs && smallTargetSecs > 0
      ? Math.min(100, Math.round((smallSecsToday / smallTargetSecs) * 100))
      : null;

  const startTimeStr = fmtHHMM(active.time_ms, tz);

  container.innerHTML = `
    <div class="top-bar">
      <div class="date-note zen-hide">
        <span>${esc(fmtLogicalDateCn(snap.logical_date))}</span>
        ${dailySummaryBadge}
        ${markerBadges}
      </div>
      <button class="chip-btn ${snap.settings.zen_mode ? "is-on" : ""}" id="zenBtn" type="button" data-w="1">极简</button>
    </div>

    <div class="hero glass ${heroClass}" id="heroCard">
      <div class="hero-head">
        <div class="hero-head-left">
          <span class="hero-state"><span class="pulse"></span>${heroStateText}</span>
          <button class="hero-since-btn" id="hStartTime" type="button" data-w="1" title="调整本段开始时间（忘切补救）">
            始于 ${esc(startTimeStr)} ✎
          </button>
        </div>
        <div class="hero-head-right">
          ${
            canRestartRound
              ? `<button class="chip-btn is-on" id="hRestart" type="button" data-w="1">再来一轮</button>`
              : ""
          }
          ${
            !isFree
              ? `<button class="chip-btn" id="hFree" type="button" data-w="1">自由时间</button>`
              : ""
          }
        </div>
      </div>

      <div class="hero-title">${esc(targetMeta.title)}</div>

      <button class="hero-clock-btn" id="hClock" type="button" data-w="1">
        <span class="clock-num" id="hDigits">${digits.text}</span>
        <span class="clock-hint">${isBreak ? "点此继续" : digits.isOverdue ? "超时累计" : "点此休息"}</span>
      </button>

      ${
        pausedSummary
          ? `<div class="paused-banner">已暂停：${esc(pausedSummary)}</div>`
          : ""
      }

      ${
        active.target.kind === "task"
          ? `
        <div class="hero-bar">
          <button class="btn-glass" id="hTaskDone" type="button" data-w="1">勾完并切回自由时间</button>
          ${
            activeTaskShortcut
              ? `<button class="chip-btn is-on" id="hTaskShortcut" type="button">↗ ${esc(activeTaskShortcut.name)}</button>`
              : ""
          }
        </div>
      `
          : ""
      }

      ${
        activeCounter
          ? `
        <div class="hero-inline-panel">
          <div class="hero-counter-row">
            <div>
              <div class="hero-focus-eyebrow">目标计数</div>
              <div class="hero-counter-val">
                ${activeCounter.current} / ${activeCounter.target}
                ${activeCounter.completed ? `<span class="badge badge--jade" style="margin-left:6px;">已达标</span>` : ""}
              </div>
            </div>
            <div class="hero-counter-btns">
              <button class="chip-btn" id="hCntDec" type="button" data-w="1" aria-label="减一">−</button>
              <button class="chip-btn is-on" id="hCntInc" type="button" data-w="1" aria-label="加一">+1</button>
            </div>
          </div>
        </div>
      `
          : ""
      }

      ${
        activeInlineChecklist
          ? renderInlineHeroChecklist(activeInlineChecklist, snap)
          : ""
      }

      <button class="note-line" id="hNote" type="button" data-w="1">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        <span>${active.note ? esc(active.note) : "添加备注..."}</span>
      </button>

      ${
        active.target.kind === "small_tasks"
          ? (() => {
              const allSmallOpen = [
                ...snap.small_tasks,
                ...snap.other_tasks.filter(
                  (tv) => tv.task.status === "open" && !tv.task.is_important,
                ),
              ];
              const savedId = ctx.getFocusedSmallTaskId();
              let focused = savedId
                ? allSmallOpen.find((tv) => tv.task.id === savedId) ?? null
                : null;
              if (!focused && active.note.trim()) {
                focused =
                  allSmallOpen.find((tv) => tv.task.title === active.note.trim()) ?? null;
              }
              const totalCount = snap.small_tasks.length;
              const goalBar =
                smallTargetSecs && smallTargetSecs > 0
                  ? `
                    <div class="hero-small-goal">
                      <div class="hero-small-goal-head">
                        <span>今日零碎目标 ${fmtMins(Math.round(smallSecsToday / 60))} / ${fmtMins(Math.round(smallTargetSecs / 60))}</span>
                        ${smallDone ? `<span class="badge badge--jade">已达标</span>` : `<span>${smallPct ?? 0}%</span>`}
                      </div>
                      <div class="mac-track" style="margin-top:5px;">
                        <span class="mac-fill" style="width:${smallPct ?? 0}%; background:${smallDone ? COLOR_JADE : COLOR_SAND};"></span>
                      </div>
                    </div>
                  `
                  : "";
              if (focused) {
                const ft = focused.task;
                const fSched = fmtTaskSchedule(ft, tz, snap.logical_date);
                return `
                  <div class="hero-inline-panel">
                    <div class="hero-focus-row">
                      <button class="chk" data-ism="${esc(ft.id)}" type="button" data-w="1" aria-label="完成当前零碎待办"></button>
                      <button class="hero-focus-body" id="hFocusEdit" data-fe="${esc(ft.id)}" type="button">
                        <div class="hero-focus-eyebrow">当前处理</div>
                        <div class="hero-focus-title">${esc(ft.title)}</div>
                        ${
                          fSched || ft.source.kind === "calendar"
                            ? `<div class="task-sub">
                                ${fSched ? `<span>${esc(fSched)}</span>` : ""}
                                ${ft.source.kind === "calendar" ? `<span class="badge badge--mist">日历</span>` : ""}
                              </div>`
                            : ""
                        }
                      </button>
                      <button class="chip-btn is-on" id="hPickSmall" type="button" data-w="1">切换${totalCount > 1 ? ` (${totalCount})` : ""}</button>
                    </div>
                    ${goalBar}
                  </div>
                `;
              }
              return `
                <div class="hero-inline-panel">
                  <div class="hero-focus-empty">
                    <span class="sec-sub">${
                      totalCount > 0 ? "尚未选定当前处理的任务" : "今日零碎待办已清空"
                    }</span>
                    ${
                      totalCount > 0
                        ? `<button class="chip-btn is-on" id="hPickSmall" type="button" data-w="1">选择任务 (${totalCount})</button>`
                        : `<button class="chip-btn" id="hAddSmall" type="button" data-w="1">+ 记一条</button>`
                    }
                  </div>
                  ${goalBar}
                </div>
              `;
            })()
          : ""
      }
    </div>

    <div class="sec-title">
      <span>切换活动</span>
      <div class="sec-actions zen-hide">
        <span class="sec-sub">点卡片直接开始</span>
        <button class="chip-btn" id="homeAddGoal" type="button" data-w="1" style="height:24px; padding:0 9px;">+ 目标</button>
      </div>
    </div>

    ${
      snap.goals.length === 0
        ? `
      <div class="starter-card glass zen-hide">
        <div>
          <div style="font-size:13.5px; font-weight:600; color:var(--ink-1);">快速开启 24/7 日常节奏</div>
          <div class="sec-sub" style="margin-top:3px;">一键导入推荐模板：晨间（清单）、深度工作、运动、阅读（手动计次）、睡眠与自由时间清单。</div>
        </div>
        <button class="btn-fill" id="homeApplyTpl" type="button" data-w="1" style="flex-shrink:0; padding:8px 13px; font-size:12px;">一键导入</button>
      </div>
    `
        : ""
    }

    <div class="tile-grid" id="goalTiles">
      ${orderedGoals.map((gv, idx) => renderGoalTile(gv, idx, snap)).join("")}
      <div class="goal-tile glass is-done ${isFree ? "is-now" : ""}" data-tile="sys_free" role="button" tabindex="0" data-w="1">
        <span class="tile-accent-bar" style="background:${COLOR_SAGE};"></span>
        <div class="tile-inner">
          <div class="tile-top">
            <span class="tile-name">自由时间</span>
            <span class="badge badge--jade">完成</span>
          </div>
          <div class="tile-meta zen-hide">今日 ${fmtMins(Math.round(snap.builtin.free_time_secs_today / 60))}</div>
        </div>
      </div>
    </div>

    ${
      snap.settings.hide_inactive_goals && inactiveGoals.length > 0
        ? `
      <div style="display:flex; justify-content:center; margin-top:-4px;" class="zen-hide">
        <button class="chip-btn" id="hToggleInactive" type="button" style="height:26px;">
          ${showInactiveGoals ? `收起非今日计划目标 (${inactiveGoals.length})` : `显示非今日计划目标 (${inactiveGoals.length})`}
        </button>
      </div>
    `
        : ""
    }

    <div class="sec-title">
      <span>今日任务</span>
      <div class="sec-actions zen-hide">
        <span class="sec-sub">勾选完成 · 点标题计时</span>
        <button class="chip-btn" id="homeAddTask" type="button" data-w="1" style="height:24px; padding:0 9px;">+ 任务</button>
      </div>
    </div>

    <div class="card-list glass" id="homeTasks">
      ${snap.home_tasks
        .map((tv) => {
          const t = tv.task;
          const isNow = active.target.kind === "task" && active.target.task_id === t.id;
          const sched = fmtTaskSchedule(t, tz, snap.logical_date);
          const sc = t.shortcut_id ? snap.shortcuts.find((s) => s.id === t.shortcut_id) : null;
          return `
            <div class="task-row ${isNow ? "is-now" : ""}">
              <button class="chk" data-tc="${esc(t.id)}" type="button" data-w="1" aria-label="完成任务"></button>
              <button class="task-body" data-tb="${esc(t.id)}" type="button" data-w="1">
                <div class="task-name">${esc(t.title)}</div>
                <div class="task-sub zen-hide">
                  ${sched ? `<span>${esc(sched)}</span>` : ""}
                  ${t.source.kind === "calendar" ? `<span class="badge badge--mist">日历</span>` : ""}
                  ${t.paused_snapshot ? `<span class="badge badge--mist">${esc(fmtTimerStateBrief(t.paused_snapshot.timer_state))}</span>` : ""}
                  ${tv.tracked_secs_total > 0 ? `<span class="badge badge--jade">已记 ${fmtSecsCompact(tv.tracked_secs_total)}</span>` : ""}
                  ${sc ? `<span class="badge">↗ ${esc(sc.name)}</span>` : ""}
                </div>
              </button>
              <button class="tile-more zen-hide" data-tm="${esc(t.id)}" type="button" data-w="1" aria-label="编辑任务">⋯</button>
            </div>
          `;
        })
        .join("")}
      <div class="task-row ${active.target.kind === "small_tasks" ? "is-now" : ""}">
        <span class="chk" style="border-style:dashed; pointer-events:none; color:var(--ink-3); font-size:11px;">≡</span>
        <button class="task-body" id="homeSmallTasksRow" type="button" data-w="1">
          <div style="display:flex; align-items:center; gap:6px;">
            <span class="task-name">零碎待办</span>
            ${smallDone ? `<span class="badge badge--jade">完成</span>` : ""}
          </div>
          <div class="task-sub zen-hide">
            <span>${snap.small_tasks.length} 项待处理 · 点击选择一项开始</span>
            ${
              smallTargetSecs
                ? `<span class="badge">${fmtMins(Math.round(smallSecsToday / 60))} / ${fmtMins(Math.round(smallTargetSecs / 60))}</span>`
                : smallSecsToday > 0
                  ? `<span class="badge">今日 ${fmtMins(Math.round(smallSecsToday / 60))}</span>`
                  : ""
            }
          </div>
          ${
            smallPct !== null
              ? `<div class="mac-track zen-hide" style="margin-top:6px;"><span class="mac-fill" style="width:${smallPct}%; background:${smallDone ? COLOR_JADE : COLOR_SAND};"></span></div>`
              : ""
          }
        </button>
        <span class="badge">${snap.small_tasks.length} 项</span>
        <button class="tile-more zen-hide" id="homeSmallMenu" type="button" data-w="1" aria-label="零碎待办选项">⋯</button>
      </div>
    </div>

    ${
      hasPinnedStrip
        ? `
      <div class="sec-title zen-hide"><span>主页快捷</span></div>
      <div class="pin-strip zen-hide">
        ${pinnedChecklists
          .map(
            (cv) => `
          <button class="pin-pill glass" data-pin-cl="${esc(cv.checklist.id)}" type="button">
            <span>☑</span>
            <span>${esc(cv.checklist.name)}</span>
            <span class="sec-sub">${cv.items.filter((i) => i.checked).length}/${cv.items.length}</span>
          </button>
        `,
          )
          .join("")}
        ${pinnedShortcuts
          .map(
            (sc) => `
          <button class="pin-pill glass" data-pin-sc="${esc(sc.uri)}" type="button">
            <span class="tile-dot" style="background:${resolveGoalColor(sc.color)};"></span>
            <span>${esc(sc.name)}</span>
          </button>
        `,
          )
          .join("")}
        ${pinnedFolders
          .map(
            (nf) => `
          <button class="pin-pill glass" data-pin-nf="${esc(nf.id)}" type="button">
            <span>▤</span>
            <span>${esc(nf.name)}</span>
          </button>
        `,
          )
          .join("")}
      </div>
    `
        : ""
    }
  `;

  // --- Wire Events ---
  container.querySelector("#zenBtn")?.addEventListener("click", () => {
    void ctx.runWrite(
      () => ctx.store.patchSettings({ zen_mode: !snap.settings.zen_mode }),
      snap.settings.zen_mode ? "已退出极简模式" : "已开启极简模式",
    );
  });

  // Start-time backdate sheet ("忘切补救")
  container.querySelector("#hStartTime")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    openStartTimeAdjustSheet(snap, st.clockOffsetMs, ctx);
  });

  // Quick "再来一轮" when Overdue or on Break
  container.querySelector("#hRestart")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    const tgt = active.target;
    if (tgt.kind === "goal") {
      void ctx.runWrite(() => ctx.store.switchToGoal(tgt.goal_id), `重新开始：${targetMeta.title}`);
    } else if (tgt.kind === "task") {
      void ctx.runWrite(
        () => ctx.store.switchToTask(tgt.task_id, { resume_paused: false }),
        `重新开始：${targetMeta.title}`,
      );
    } else if (tgt.kind === "small_tasks") {
      void ctx.runWrite(
        () => ctx.store.switchToSmallTasks({ note: active.note || undefined }),
        "已重新开始零碎待办计时",
      );
    } else if (tgt.kind === "break") {
      const pt = tgt.paused.target;
      if (pt.kind === "goal") {
        void ctx.runWrite(() => ctx.store.switchToGoal(pt.goal_id), "已开启新一轮专注");
      } else if (pt.kind === "task") {
        void ctx.runWrite(
          () => ctx.store.switchToTask(pt.task_id, { resume_paused: false }),
          "已开启新一轮任务计时",
        );
      } else if (pt.kind === "small_tasks") {
        void ctx.runWrite(() => ctx.store.switchToSmallTasks(), "已开启新一轮零碎待办");
      }
    }
  });

  container.querySelector("#hClock")?.addEventListener("click", () => {
    if (isBreak) {
      void ctx.runWrite(() => ctx.store.resumeBreak(), "已恢复原任务进度");
    } else {
      void ctx.runWrite(() => ctx.store.startBreak(), "进入休息");
    }
  });

  container.querySelector("#hFree")?.addEventListener("click", () => {
    void ctx.runWrite(() => ctx.store.switchToFreeTime(), "已切换到自由时间");
  });

  container.querySelector("#hTaskDone")?.addEventListener("click", () => {
    if (active.target.kind === "task") {
      void ctx.completeTaskWithConflict(active.target.task_id, true);
    }
  });

  container.querySelector("#hTaskShortcut")?.addEventListener("click", () => {
    if (activeTaskShortcut) void openExternalUri(activeTaskShortcut.uri);
  });

  // Hero inline Counter stepper
  if (activeCounter) {
    container.querySelector("#hCntDec")?.addEventListener("click", () => {
      void ctx.runWrite(() => ctx.store.adjustGoalCounter(activeCounter.goalId, { delta: -1 }));
    });
    container.querySelector("#hCntInc")?.addEventListener("click", () => {
      void ctx.runWrite(() => ctx.store.adjustGoalCounter(activeCounter.goalId, { delta: 1 }));
    });
  }

  // Hero inline Checklist events (instant check, shortcut, nested sub-checklist expand)
  if (activeInlineChecklist) {
    container.querySelector("#hClManage")?.addEventListener("click", () => {
      ctx.openChecklistDetail(activeInlineChecklist.checklist.id);
    });
    container.querySelectorAll<HTMLButtonElement>("[data-hcl-chk]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const itemId = btn.dataset.hclChk!;
        const wasDone = btn.dataset.hclDone === "1";
        void ctx.runWrite(() => ctx.store.updateChecklistItem(itemId, { checked: !wasDone }));
      });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-hcl-sc]").forEach((btn) => {
      btn.addEventListener("click", () => void openExternalUri(btn.dataset.hclSc!));
    });
    container.querySelectorAll<HTMLButtonElement>("[data-hcl-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const subId = btn.dataset.hclSub!;
        if (expandedSubChecklists.has(subId)) {
          expandedSubChecklists.delete(subId);
        } else {
          expandedSubChecklists.add(subId);
        }
        renderHomeView(container, ctx);
      });
    });
  }

  container.querySelector("#hNote")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSheet(
      "此刻备注",
      `
        <textarea class="txt" id="activeNoteEd" placeholder="记录这一段在做什么...">${esc(active.note)}</textarea>
        <button class="btn-fill" id="activeNoteSv" type="button" style="width:100%; margin-top:10px;">保存备注</button>
      `,
      (body) => {
        body.querySelector("#activeNoteSv")?.addEventListener("click", async () => {
          const note = body.querySelector<HTMLTextAreaElement>("#activeNoteEd")!.value.trim();
          const ok = await ctx.runWrite(
            () => ctx.store.updateIntervalNote(active.id, note),
            "备注已保存",
          );
          if (ok) ctx.closeSheet();
        });
      },
    );
  });

  container.querySelectorAll<HTMLButtonElement>("[data-ism]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.ism!;
      await ctx.completeTaskWithConflict(id, false);
      if (ctx.getFocusedSmallTaskId() === id) {
        ctx.setFocusedSmallTaskId(null);
      }
    });
  });

  container.querySelector("#hFocusEdit")?.addEventListener("click", (e) => {
    const id = (e.currentTarget as HTMLElement).dataset.fe;
    if (!id) return;
    const t = findTaskById(snap, id);
    if (t) ctx.openTaskEditor({ task: t });
  });

  container.querySelector("#hPickSmall")?.addEventListener("click", () => {
    ctx.openSmallTaskPicker({ switchIfNotActive: false, jumpHome: false });
  });

  container.querySelector("#hAddSmall")?.addEventListener("click", () => {
    ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: false });
  });

  container.querySelector("#homeApplyTpl")?.addEventListener("click", async () => {
    const res = await ctx.runWrite(() => ctx.store.applyStarterTemplate());
    if (res) {
      ctx.toast(`已导入 ${res.goals_created} 个日常目标与 ${res.checklists_created} 个清单`);
    }
  });

  container.querySelector("#hToggleInactive")?.addEventListener("click", () => {
    showInactiveGoals = !showInactiveGoals;
    renderHomeView(container, ctx);
  });

  container.querySelector("#homeAddGoal")?.addEventListener("click", () => ctx.openGoalEditor());
  container.querySelector("#homeAddTask")?.addEventListener("click", () => {
    ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: true });
  });

  // Goal Tiles (click to start, inline +1 for manual counters, ⋯ menu)
  container.querySelectorAll<HTMLButtonElement>("[data-gc-inc]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const gid = btn.dataset.gcInc!;
      void ctx.runWrite(() => ctx.store.adjustGoalCounter(gid, { delta: 1 }));
    });
  });

  container.querySelectorAll<HTMLElement>("[data-tile]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-gm], [data-gc-inc]")) return;
      const id = el.dataset.tile!;
      if (id === "sys_free") {
        void ctx.runWrite(() => ctx.store.switchToFreeTime(), "已切换到自由时间");
        return;
      }
      const gv = snap.goals.find((g) => g.goal.id === id);
      if (!gv) return;
      if (gv.goal.timer_type.kind === "timer_picker") {
        if (!ctx.canWrite()) return;
        const hintMins = gv.goal.timer_hints.length
          ? gv.goal.timer_hints.map((s) => Math.max(1, Math.round(s / 60)))
          : [15, 25, 45, 60];
        ctx.openSheet(
          `选择时长 · ${gv.goal.name}`,
          `
            <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px;">
              ${hintMins.map((m) => `<button class="btn-glass" data-pm="${m}" type="button">${m} 分钟</button>`).join("")}
            </div>
            <div class="field-row">
              <input class="inp" id="cmInp" type="number" value="30" min="1" style="flex:1;" />
              <button class="btn-fill" id="cmGo" type="button">开始</button>
            </div>
          `,
          (body) => {
            body.querySelectorAll<HTMLButtonElement>("[data-pm]").forEach((b) => {
              b.addEventListener("click", () => {
                ctx.closeSheet();
                const mins = Number(b.dataset.pm) || 25;
                void ctx.runWrite(
                  () => ctx.store.switchToGoal(gv.goal.id, { duration_secs: mins * 60 }),
                  `已开始：${gv.goal.name}（${mins} 分钟）`,
                );
              });
            });
            body.querySelector("#cmGo")?.addEventListener("click", () => {
              const mins = Math.max(1, Number(body.querySelector<HTMLInputElement>("#cmInp")!.value) || 25);
              ctx.closeSheet();
              void ctx.runWrite(
                () => ctx.store.switchToGoal(gv.goal.id, { duration_secs: mins * 60 }),
                `已开始：${gv.goal.name}（${mins} 分钟）`,
              );
            });
          },
        );
        return;
      }
      void ctx.runWrite(() => ctx.store.switchToGoal(gv.goal.id), `已开始：${gv.goal.name}`);
    });
  });

  // Goal Tile "⋯" menu
  container.querySelectorAll<HTMLButtonElement>("[data-gm]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!ctx.canWrite()) return;
      const gv = snap.goals.find((g) => g.goal.id === btn.dataset.gm);
      if (!gv) return;
      const isCounter = gv.goal.goal_type?.kind === "counter";
      ctx.openSheet(
        gv.goal.name,
        `
          <button class="sheet-opt" id="gmDone" type="button"><span>标记今日已完成 / 跳过</span><span>✓</span></button>
          <button class="sheet-opt" id="gmUndone" type="button"><span>标记为未完成</span><span>○</span></button>
          <button class="sheet-opt" id="gmAuto" type="button"><span>恢复自动统计</span><span>↻</span></button>
          ${
            isCounter
              ? `<button class="sheet-opt" id="gmCntPlus" type="button"><span>计数 +1（当前 ${gv.progress.counter_value ?? gv.progress.launch_count}/${gv.progress.target_count ?? 1}）</span><span>+1</span></button>
                 <button class="sheet-opt" id="gmCntMinus" type="button"><span>计数 −1</span><span>−1</span></button>`
              : ""
          }
          ${
            gv.goal.checklist_id
              ? `<button class="sheet-opt" id="gmCl" type="button"><span>管理关联清单</span><span>☑</span></button>`
              : ""
          }
          <button class="sheet-opt" id="gmEdit" type="button"><span>编辑目标设置</span><span>✎</span></button>
        `,
        (body) => {
          body.querySelector("#gmDone")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.overrideGoal(gv.goal.id, true), "已标记今日完成");
          });
          body.querySelector("#gmUndone")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.overrideGoal(gv.goal.id, false), "已标记未完成");
          });
          body.querySelector("#gmAuto")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.overrideGoal(gv.goal.id, null), "已恢复自动统计");
          });
          body.querySelector("#gmCntPlus")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.adjustGoalCounter(gv.goal.id, { delta: 1 }));
          });
          body.querySelector("#gmCntMinus")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.adjustGoalCounter(gv.goal.id, { delta: -1 }));
          });
          body.querySelector("#gmCl")?.addEventListener("click", () => {
            if (gv.goal.checklist_id) ctx.openChecklistDetail(gv.goal.checklist_id);
          });
          body.querySelector("#gmEdit")?.addEventListener("click", () => {
            ctx.openGoalEditor(gv.goal);
          });
        },
      );
    });
  });

  // Home Tasks
  container.querySelector("#homeSmallTasksRow")?.addEventListener("click", () => {
    if (snap.small_tasks.length > 0) {
      ctx.openSmallTaskPicker({ switchIfNotActive: true, jumpHome: false });
    } else {
      void ctx.runWrite(() => ctx.store.switchToSmallTasks(), "已切入：零碎待办");
    }
  });

  container.querySelector("#homeSmallMenu")?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!ctx.canWrite()) return;
    ctx.openSheet(
      "零碎待办",
      `
        <button class="sheet-opt" id="smDone" type="button"><span>标记今日零碎待办已完成</span><span>✓</span></button>
        <button class="sheet-opt" id="smUndone" type="button"><span>标记为未完成</span><span>○</span></button>
        <button class="sheet-opt" id="smAuto" type="button"><span>恢复按每日目标自动判定</span><span>↻</span></button>
        <button class="sheet-opt" id="smGoal30" type="button"><span>设每日目标为 30 分钟</span><span>30m</span></button>
        <button class="sheet-opt" id="smGoalOff" type="button"><span>取消每日时长目标</span><span>✕</span></button>
      `,
      (body) => {
        body.querySelector("#smDone")?.addEventListener("click", async () => {
          ctx.closeSheet();
          await ctx.runWrite(() => ctx.store.overrideSmallTasks(true), "已标记今日零碎待办完成");
        });
        body.querySelector("#smUndone")?.addEventListener("click", async () => {
          ctx.closeSheet();
          await ctx.runWrite(() => ctx.store.overrideSmallTasks(false), "已标记零碎待办未完成");
        });
        body.querySelector("#smAuto")?.addEventListener("click", async () => {
          ctx.closeSheet();
          await ctx.runWrite(() => ctx.store.overrideSmallTasks(null), "已恢复自动判定");
        });
        body.querySelector("#smGoal30")?.addEventListener("click", async () => {
          ctx.closeSheet();
          await ctx.runWrite(
            () => ctx.store.patchSettings({ small_tasks_daily_goal_secs: 1800 }),
            "零碎待办每日目标已设为 30 分钟",
          );
        });
        body.querySelector("#smGoalOff")?.addEventListener("click", async () => {
          ctx.closeSheet();
          await ctx.runWrite(
            () => ctx.store.patchSettings({ small_tasks_daily_goal_secs: null }),
            "已取消零碎待办每日目标",
          );
        });
      },
    );
  });

  container.querySelectorAll<HTMLButtonElement>("[data-tc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      void ctx.completeTaskWithConflict(btn.dataset.tc!, false);
    });
  });

  container.querySelectorAll<HTMLButtonElement>("[data-tm]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const t = findTaskById(snap, btn.dataset.tm!);
      if (t) ctx.openTaskEditor({ task: t });
    });
  });

  container.querySelectorAll<HTMLButtonElement>("[data-tb]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!ctx.canWrite()) return;
      const t = findTaskById(snap, btn.dataset.tb!);
      if (!t) return;
      if (t.paused_snapshot) {
        const brief = fmtTimerStateBrief(t.paused_snapshot.timer_state);
        ctx.openSheet(
          "继续上次进度？",
          `
            <button class="sheet-opt" id="trResume" type="button"><span>继续上次进度（${esc(brief)}）</span><span>→</span></button>
            <button class="sheet-opt" id="trFresh" type="button"><span>重新开始计时</span><span>→</span></button>
          `,
          (body) => {
            body.querySelector("#trResume")?.addEventListener("click", () => {
              ctx.closeSheet();
              void ctx.runWrite(
                () => ctx.store.switchToTask(t.id, { resume_paused: true }),
                `已恢复：${t.title}`,
              );
            });
            body.querySelector("#trFresh")?.addEventListener("click", () => {
              ctx.closeSheet();
              void ctx.runWrite(
                () => ctx.store.switchToTask(t.id, { resume_paused: false }),
                `已开始：${t.title}`,
              );
            });
          },
        );
        return;
      }
      void ctx.runWrite(() => ctx.store.switchToTask(t.id), `已开始：${t.title}`);
    });
  });

  // Pinned Home Strip
  container.querySelectorAll<HTMLButtonElement>("[data-pin-cl]").forEach((b) => {
    b.addEventListener("click", () => ctx.openChecklistDetail(b.dataset.pinCl!));
  });
  container.querySelectorAll<HTMLButtonElement>("[data-pin-sc]").forEach((b) => {
    b.addEventListener("click", () => void openExternalUri(b.dataset.pinSc!));
  });
  container.querySelectorAll<HTMLButtonElement>("[data-pin-nf]").forEach((b) => {
    b.addEventListener("click", () => {
      const fid = b.dataset.pinNf!;
      const folder = snap.note_folders.find((f) => f.id === fid);
      const folderNotes = snap.notes.filter((n) => n.folder_id === fid);
      ctx.openSheet(
        folder?.name ?? "笔记目录",
        `
          <div class="card-list glass" style="margin-bottom:12px;">
            ${
              folderNotes.length
                ? folderNotes
                    .map(
                      (n) => `
                  <div class="task-row">
                    <button class="task-body" data-pnote="${esc(n.id)}" type="button">
                      <div class="task-name">${esc(n.title)}</div>
                      <div class="task-sub">${esc(n.content.slice(0, 60))}</div>
                    </button>
                  </div>
                `,
                    )
                    .join("")
                : `<div class="empty-row">该目录暂无笔记</div>`
            }
          </div>
          <button class="btn-fill" id="pnoteNew" type="button" style="width:100%;">+ 新建笔记</button>
        `,
        (body) => {
          body.querySelectorAll<HTMLButtonElement>("[data-pnote]").forEach((nb) => {
            nb.addEventListener("click", () => {
              const note = snap.notes.find((x) => x.id === nb.dataset.pnote);
              if (note) ctx.openNoteEditor(note);
            });
          });
          body.querySelector("#pnoteNew")?.addEventListener("click", () => {
            ctx.openNoteEditor();
          });
        },
      );
    });
  });
}

function renderInlineHeroChecklist(cl: ChecklistView, snap: SnapshotResponse): string {
  const doneCount = cl.items.filter((i) => i.checked).length;
  const rows = cl.items
    .map((item) => {
      const sc = item.shortcut_id ? snap.shortcuts.find((s) => s.id === item.shortcut_id) : null;
      const subCl = item.sub_checklist_id
        ? snap.checklists.find((c) => c.checklist.id === item.sub_checklist_id) ?? null
        : null;
      const subOpen = subCl ? expandedSubChecklists.has(subCl.checklist.id) : false;
      const subDone = subCl ? subCl.items.filter((x) => x.checked).length : 0;

      return `
        <div class="hcl-item">
          <button class="chk ${item.checked ? "is-done" : ""}" data-hcl-chk="${esc(item.id)}" data-hcl-done="${item.checked ? "1" : "0"}" type="button" data-w="1">${item.checked ? "✓" : ""}</button>
          <span class="hcl-title ${item.checked ? "is-done" : ""}">${esc(item.title)}</span>
          ${sc ? `<button class="chip-btn" data-hcl-sc="${esc(sc.uri)}" type="button" style="height:22px; padding:0 7px; font-size:11px;">↗ ${esc(sc.name)}</button>` : ""}
          ${
            subCl
              ? `<button class="chip-btn ${subOpen ? "is-on" : ""}" data-hcl-sub="${esc(subCl.checklist.id)}" type="button" style="height:22px; padding:0 8px; font-size:11px;">${subDone}/${subCl.items.length} ${subOpen ? "⌃" : "⌄"}</button>`
              : ""
          }
        </div>
        ${
          subCl && subOpen
            ? `
          <div class="hcl-sub-list">
            ${
              subCl.items.length
                ? subCl.items
                    .map(
                      (si) => `
                  <div class="hcl-item hcl-item--sub">
                    <button class="chk ${si.checked ? "is-done" : ""}" data-hcl-chk="${esc(si.id)}" data-hcl-done="${si.checked ? "1" : "0"}" type="button" data-w="1">${si.checked ? "✓" : ""}</button>
                    <span class="hcl-title ${si.checked ? "is-done" : ""}">${esc(si.title)}</span>
                  </div>
                `,
                    )
                    .join("")
                : `<div class="sec-sub" style="padding:4px 0;">子清单为空</div>`
            }
          </div>
        `
            : ""
        }
      `;
    })
    .join("");

  return `
    <div class="hero-inline-panel hero-cl-panel">
      <div class="hcl-head">
        <span class="hero-focus-eyebrow">清单 · ${esc(cl.checklist.name)} (${doneCount}/${cl.items.length})</span>
        <button class="chip-btn" id="hClManage" type="button" style="height:22px; padding:0 8px; font-size:11px;">编辑</button>
      </div>
      <div class="hcl-list">
        ${cl.items.length ? rows : `<div class="sec-sub" style="padding:4px 0;">清单暂无条目，点「编辑」添加</div>`}
      </div>
    </div>
  `;
}

function openStartTimeAdjustSheet(
  snap: SnapshotResponse,
  clockOffsetMs: number,
  ctx: UiContext,
): void {
  const active = snap.active.interval;
  const tz = snap.settings.timezone;
  const startDateIso = civilDateOfMs(active.time_ms, tz);
  const startHHMM = fmtHHMM(active.time_ms, tz);

  ctx.openSheet(
    "调整本段开始时间",
    `
      <div class="sec-sub" style="margin:-6px 0 12px;">
        忘记及时切换？向前微调开始时刻，上一段活动会自动无缝衔接（保持 24/7 无空隙）。
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:14px;">
        <button class="btn-glass" data-shift="-5" type="button">−5 分钟</button>
        <button class="btn-glass" data-shift="-10" type="button">−10 分钟</button>
        <button class="btn-glass" data-shift="-15" type="button">−15 分钟</button>
        <button class="btn-glass" data-shift="-30" type="button">−30 分钟</button>
        <button class="btn-glass" data-shift="5" type="button">+5 分钟</button>
      </div>
      <div class="field">
        <label class="field-label" for="adjStartTime">指定开始时刻（${esc(startDateIso)}）</label>
        <div class="field-row">
          <input class="inp" id="adjStartTime" type="time" value="${esc(startHHMM)}" style="flex:1;" />
          <button class="btn-fill" id="adjStartSave" type="button">应用</button>
        </div>
      </div>
    `,
    (body) => {
      const applyMs = async (targetMs: number) => {
        const nowEst = estimateServerNowMs(clockOffsetMs);
        const clamped = Math.min(targetMs, nowEst);
        const ok = await ctx.runWrite(
          () => ctx.store.updateInterval(active.id, { time_ms: clamped }),
          `已调整开始时间为 ${fmtHHMM(clamped, tz)}`,
        );
        if (ok) ctx.closeSheet();
      };

      body.querySelectorAll<HTMLButtonElement>("[data-shift]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const mins = Number(btn.dataset.shift) || 0;
          void applyMs(active.time_ms + mins * 60_000);
        });
      });

      body.querySelector("#adjStartSave")?.addEventListener("click", () => {
        const val = body.querySelector<HTMLInputElement>("#adjStartTime")!.value;
        const [hh, mm] = val.split(":").map(Number);
        if (Number.isNaN(hh) || Number.isNaN(mm)) return;
        const targetMs = logicalDayStartMs(startDateIso, tz, hh * 3600 + mm * 60);
        void applyMs(targetMs);
      });
    },
  );
}

function renderGoalTile(gv: GoalView, idx: number, snap: SnapshotResponse): string {
  const g = gv.goal;
  const p = gv.progress;
  const color = resolveGoalColor(g.color, idx);
  const active = snap.active.interval.target;
  const isNow = active.kind === "goal" && active.goal_id === g.id;
  const isManualCounter = g.goal_type?.kind === "counter" && Boolean(g.goal_type.manual);

  let meta = "";
  let pct: number | null = null;
  if (g.goal_type === null) {
    meta = p.total_secs > 0 ? `累计 ${fmtMins(Math.round(p.total_secs / 60))}` : "无目标限制";
  } else if (g.goal_type.kind === "timer") {
    const doneMins = Math.round(p.total_secs / 60);
    const targetMins = Math.max(1, Math.round(g.goal_type.seconds / 60));
    pct = Math.min(100, Math.round((p.total_secs / g.goal_type.seconds) * 100));
    meta = `${fmtMins(doneMins)} / ${fmtMins(targetMins)}`;
  } else if (g.goal_type.kind === "counter") {
    const cur = p.counter_value ?? p.launch_count;
    pct = Math.min(100, Math.round((cur / g.goal_type.count) * 100));
    meta = `${cur}/${g.goal_type.count} ${g.goal_type.manual ? "计次" : "次"}`;
  } else {
    const chk = p.checklist_checked ?? 0;
    const tot = p.checklist_total ?? 0;
    pct = tot > 0 ? Math.min(100, Math.round((chk / tot) * 100)) : 0;
    meta = `清单 ${chk}/${tot}`;
  }

  const stateClass = isNow
    ? "is-now"
    : !p.active_today
      ? "is-inactive"
      : p.completed
        ? "is-done"
        : "is-pending";

  return `
    <div class="goal-tile glass ${stateClass} ${p.completed && !isNow ? "zen-hide" : ""}" data-tile="${esc(g.id)}" role="button" tabindex="0" data-w="1">
      <span class="tile-accent-bar" style="background:${color};"></span>
      <div class="tile-inner">
        <div class="tile-top">
          <span class="tile-name">${esc(g.name)}</span>
          ${
            !p.active_today && !p.completed
              ? `<button class="badge" data-gm="${esc(g.id)}" type="button" style="border:none; cursor:pointer;">非今日</button>`
              : p.completed
                ? `<button class="badge badge--jade" data-gm="${esc(g.id)}" type="button" style="border:none; cursor:pointer;">完成</button>`
                : `<button class="tile-more zen-hide" data-gm="${esc(g.id)}" type="button" aria-label="目标选项">⋯</button>`
          }
        </div>
        <div>
          <div class="tile-meta-row zen-hide">
            <span class="tile-meta">${esc(meta)}</span>
            ${
              isManualCounter
                ? `<button class="tile-inc-btn" data-gc-inc="${esc(g.id)}" type="button" data-w="1" title="计数 +1">+1</button>`
                : ""
            }
          </div>
          ${
            pct !== null
              ? `<div class="mac-track zen-hide"><span class="mac-fill" style="width:${pct}%; background:${color};"></span></div>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}
