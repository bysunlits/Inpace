import { openExternalUri } from "../platform/config";
import { formatDuration } from "../timer/clock";
import type { GoalView, ProjectedTimer, SnapshotResponse } from "../types/inpace";
import type { UiContext } from "./context";
import {
  COLOR_SAGE,
  describeIntervalTarget,
  describePausedTarget,
  esc,
  findTaskById,
  fmtLogicalDateCn,
  fmtMins,
  fmtSecsCompact,
  fmtTaskSchedule,
  fmtTimerStateBrief,
  resolveGoalColor,
} from "./format";
import { icon } from "./icons";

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
  const snap = ctx.store.getState().snapshot;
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
    ? snap.goals.find((g) => g.goal.id === activeGoalId)
    : null;
  const activeGoalChecklist = activeGoal?.goal.checklist_id
    ? snap.checklists.find((c) => c.checklist.id === activeGoal.goal.checklist_id)
    : null;

  const pausedSummary =
    active.target.kind === "break"
      ? (() => {
          const pt = describePausedTarget(active.target.paused.target, snap);
          return `${pt.title} · ${fmtTimerStateBrief(active.target.paused.timer_state)}`;
        })()
      : null;

  const heroClass = isBreak ? "hero--break" : digits.isOverdue ? "hero--over" : "hero--run";
  const heroStateText = isBreak
    ? "休息中"
    : digits.isOverdue
      ? "已超时，继续计时中"
      : isFree
        ? "自由时间"
        : "正在进行";

  const visibleGoals = snap.goals.filter((g) => !g.goal.hidden);
  const pinnedChecklists = snap.checklists.filter((c) => c.checklist.on_home);
  const pinnedShortcuts = snap.shortcuts.filter((s) => s.on_home);
  const pinnedFolders = snap.note_folders.filter((f) => f.on_home);
  const hasPinnedStrip =
    pinnedChecklists.length > 0 || pinnedShortcuts.length > 0 || pinnedFolders.length > 0;

  container.innerHTML = `
    <div class="top-bar">
      <div class="date-note zen-hide">
        <span>${esc(fmtLogicalDateCn(snap.logical_date))}</span>
        ${markerBadges}
      </div>
      <button class="chip-btn chip-btn--sm ${snap.settings.zen_mode ? "is-on" : ""}" id="zenBtn" type="button" data-w="1">极简</button>
    </div>

    <div class="hero glass ${heroClass}" id="heroCard">
      <div class="hero-head">
        <span class="hero-state"><span class="pulse"></span>${heroStateText}</span>
        ${
          !isFree
            ? `<button class="chip-btn chip-btn--sm" id="hFree" type="button" data-w="1">自由时间</button>`
            : ""
        }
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
          <button class="btn-glass btn-glass--sm" id="hTaskDone" type="button" data-w="1">勾完并切回自由时间</button>
          ${
            activeTaskShortcut
              ? `<button class="chip-btn chip-btn--sm is-on" id="hTaskShortcut" type="button">${icon("externalLink", 12)}<span>${esc(activeTaskShortcut.name)}</span></button>`
              : ""
          }
        </div>
      `
          : activeGoalChecklist
            ? `
        <div class="hero-bar">
          <button class="btn-glass btn-glass--sm" id="hGoalCl" type="button">
            ${icon("checkSquare", 14)}
            <span>清单：${esc(activeGoalChecklist.checklist.name)} (${activeGoalChecklist.items.filter((i) => i.checked).length}/${activeGoalChecklist.items.length})</span>
          </button>
        </div>
      `
            : ""
      }

      <button class="note-line" id="hNote" type="button" data-w="1">
        ${icon("edit", 13)}
        <span>${active.note ? esc(active.note) : "添加备注..."}</span>
      </button>

      ${
        active.target.kind === "small_tasks"
          ? `
        <div class="hero-inline-panel">
          ${
            snap.small_tasks.length
              ? snap.small_tasks
                  .map(
                    (tv) => `
                  <div class="inline-item">
                    <button class="chk" data-ism="${esc(tv.task.id)}" type="button" data-w="1" aria-label="完成零碎待办"></button>
                    <span style="font-size:13px; flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(tv.task.title)}</span>
                    ${tv.task.source.kind === "calendar" ? `<span class="badge">日历</span>` : ""}
                  </div>
                `,
                  )
                  .join("")
              : `<span style="font-size:12px; color:var(--ink-3);">零碎待办已清空</span>`
          }
          <div>
            <button class="chip-btn chip-btn--sm" id="hAddSmall" type="button" data-w="1">${icon("plus", 13)}<span>记一条零碎待办</span></button>
          </div>
        </div>
      `
          : ""
      }
    </div>

    <div class="sec-title">
      <span>切换活动</span>
      <div class="sec-actions zen-hide">
        <span class="sec-sub">点卡片直接开始</span>
        <button class="chip-btn chip-btn--sm" id="homeAddGoal" type="button" data-w="1">${icon("plus", 12)}<span>目标</span></button>
      </div>
    </div>

    <div class="tile-grid" id="goalTiles">
      ${visibleGoals.map((gv, idx) => renderGoalTile(gv, idx, snap)).join("")}
      <div class="goal-tile glass ${isFree ? "is-now" : ""}" data-tile="sys_free" role="button" tabindex="0" data-w="1">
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

    <div class="sec-title">
      <span>今日任务</span>
      <div class="sec-actions zen-hide">
        <span class="sec-sub">勾选完成 · 点标题计时</span>
        <button class="chip-btn chip-btn--sm" id="homeAddTask" type="button" data-w="1">${icon("plus", 12)}<span>任务</span></button>
      </div>
    </div>

    <div class="card-list glass" id="homeTasks">
      ${snap.home_tasks
        .map((tv) => {
          const t = tv.task;
          const isNow = active.target.kind === "task" && active.target.task_id === t.id;
          const sched = fmtTaskSchedule(t, tz);
          const sc = t.shortcut_id ? snap.shortcuts.find((s) => s.id === t.shortcut_id) : null;
          return `
            <div class="task-row ${isNow ? "is-now" : ""}">
              <button class="chk" data-tc="${esc(t.id)}" type="button" data-w="1" aria-label="完成任务"></button>
              <button class="task-body" data-tb="${esc(t.id)}" type="button" data-w="1">
                <div class="task-name"><span class="task-name-text">${esc(t.title)}</span></div>
                <div class="task-sub zen-hide">
                  ${sched ? `<span>${esc(sched)}</span>` : ""}
                  ${t.source.kind === "calendar" ? `<span class="badge">日历</span>` : ""}
                  ${t.paused_snapshot ? `<span class="badge badge--mist">${esc(fmtTimerStateBrief(t.paused_snapshot.timer_state))}</span>` : ""}
                  ${tv.tracked_secs_total > 0 ? `<span class="badge badge--jade">已记 ${fmtSecsCompact(tv.tracked_secs_total)}</span>` : ""}
                  ${sc ? `<span class="badge">${icon("externalLink", 11)}<span>${esc(sc.name)}</span></span>` : ""}
                </div>
              </button>
              <button class="tile-more zen-hide" data-tm="${esc(t.id)}" type="button" data-w="1" aria-label="编辑任务">${icon("moreHoriz", 16)}</button>
            </div>
          `;
        })
        .join("")}
      <div class="task-row ${active.target.kind === "small_tasks" ? "is-now" : ""}">
        <span class="chk chk--static">${icon("list", 13)}</span>
        <button class="task-body" id="homeSmallTasksRow" type="button" data-w="1">
          <div class="task-name"><span class="task-name-text">零碎待办</span></div>
          <div class="task-sub zen-hide">
            <span>${snap.small_tasks.length} 项待处理 · 点击切入并展开勾选</span>
            ${snap.builtin.small_tasks_secs_today > 0 ? `<span class="badge">今日 ${fmtMins(Math.round(snap.builtin.small_tasks_secs_today / 60))}</span>` : ""}
          </div>
        </button>
        <span class="badge">${snap.small_tasks.length} 项</span>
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
            ${icon("checkSquare", 14)}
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
            ${icon("folder", 14)}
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

  container.querySelector("#hGoalCl")?.addEventListener("click", () => {
    if (activeGoalChecklist) ctx.openChecklistDetail(activeGoalChecklist.checklist.id);
  });

  container.querySelector("#hNote")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSheet(
      "此刻备注",
      `
        <textarea class="txt" id="activeNoteEd" placeholder="记录这一段在做什么...">${esc(active.note)}</textarea>
        <button class="btn-fill" id="activeNoteSv" type="button" style="width:100%; margin-top:12px;">保存备注</button>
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
    btn.addEventListener("click", () => {
      void ctx.completeTaskWithConflict(btn.dataset.ism!, false);
    });
  });

  container.querySelector("#hAddSmall")?.addEventListener("click", () => {
    ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: false });
  });

  container.querySelector("#homeAddGoal")?.addEventListener("click", () => ctx.openGoalEditor());
  container.querySelector("#homeAddTask")?.addEventListener("click", () => {
    ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: true });
  });

  // Goal Tiles
  container.querySelectorAll<HTMLElement>("[data-tile]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-gm]")) return;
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
            <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:14px;">
              ${hintMins.map((m) => `<button class="btn-glass" data-pm="${m}" type="button">${m} 分钟</button>`).join("")}
            </div>
            <div class="field-row">
              <input class="inp" id="cmInp" type="number" inputmode="numeric" value="30" min="1" style="flex:1;" />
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
      ctx.openSheet(
        gv.goal.name,
        `
          <button class="sheet-opt" id="gmDone" type="button"><span>标记为已完成</span>${icon("check", 16)}</button>
          <button class="sheet-opt" id="gmUndone" type="button"><span>标记为未完成</span>${icon("circle", 16)}</button>
          <button class="sheet-opt" id="gmAuto" type="button"><span>恢复自动统计</span>${icon("rotateCcw", 16)}</button>
          ${
            gv.goal.checklist_id
              ? `<button class="sheet-opt" id="gmCl" type="button"><span>打开关联清单</span>${icon("checkSquare", 16)}</button>`
              : ""
          }
          <button class="sheet-opt" id="gmEdit" type="button"><span>编辑目标设置</span>${icon("edit", 16)}</button>
        `,
        (body) => {
          body.querySelector("#gmDone")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.overrideGoal(gv.goal.id, true), "已手动标记完成");
          });
          body.querySelector("#gmUndone")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.overrideGoal(gv.goal.id, false), "已标记未完成");
          });
          body.querySelector("#gmAuto")?.addEventListener("click", async () => {
            ctx.closeSheet();
            await ctx.runWrite(() => ctx.store.overrideGoal(gv.goal.id, null), "已恢复自动统计");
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
    void ctx.runWrite(() => ctx.store.switchToSmallTasks(), "已切入：零碎待办");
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
            <button class="sheet-opt" id="trResume" type="button"><span>继续上次进度（${esc(brief)}）</span>${icon("arrowRight", 16)}</button>
            <button class="sheet-opt" id="trFresh" type="button"><span>重新开始计时</span>${icon("arrowRight", 16)}</button>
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
                      <div class="task-name"><span class="task-name-text">${esc(n.title)}</span></div>
                      <div class="task-sub">${esc(n.content.slice(0, 60))}</div>
                    </button>
                    <span class="sec-sub">${icon("chevronRight", 15)}</span>
                  </div>
                `,
                    )
                    .join("")
                : `<div class="empty-row">该目录暂无笔记</div>`
            }
          </div>
          <div style="display:flex; gap:8px;">
            ${folder ? `<button class="btn-glass" id="pnoteEditFolder" type="button">${icon("edit", 14)}<span>编辑目录</span></button>` : ""}
            <button class="btn-fill" id="pnoteNew" type="button" style="flex:1;">${icon("plus", 15)}<span>新建笔记</span></button>
          </div>
        `,
        (body) => {
          body.querySelectorAll<HTMLButtonElement>("[data-pnote]").forEach((nb) => {
            nb.addEventListener("click", () => {
              const note = snap.notes.find((x) => x.id === nb.dataset.pnote);
              if (note) ctx.openNoteEditor(note);
            });
          });
          body.querySelector("#pnoteEditFolder")?.addEventListener("click", () => {
            if (folder) ctx.openNoteFolderEditor(folder);
          });
          body.querySelector("#pnoteNew")?.addEventListener("click", () => {
            ctx.openNoteEditor();
          });
        },
      );
    });
  });
}

function renderGoalTile(gv: GoalView, idx: number, snap: SnapshotResponse): string {
  const g = gv.goal;
  const p = gv.progress;
  const color = resolveGoalColor(g.color, idx);
  const active = snap.active.interval.target;
  const isNow = active.kind === "goal" && active.goal_id === g.id;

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
    pct = Math.min(100, Math.round((p.launch_count / g.goal_type.count) * 100));
    meta = `${p.launch_count}/${g.goal_type.count} 次`;
  } else {
    const chk = p.checklist_checked ?? 0;
    const tot = p.checklist_total ?? 0;
    pct = tot > 0 ? Math.min(100, Math.round((chk / tot) * 100)) : 0;
    meta = `清单 ${chk}/${tot}`;
  }

  return `
    <div class="goal-tile glass ${isNow ? "is-now" : ""} ${p.completed && !isNow ? "zen-hide" : ""}" data-tile="${esc(g.id)}" role="button" tabindex="0" data-w="1">
      <span class="tile-accent-bar" style="background:${color};"></span>
      <div class="tile-inner">
        <div class="tile-top">
          <span class="tile-name">${esc(g.name)}</span>
          ${
            p.completed
              ? `<button class="badge badge--jade badge-btn" data-gm="${esc(g.id)}" type="button">完成</button>`
              : `<button class="tile-more zen-hide" data-gm="${esc(g.id)}" type="button" aria-label="目标选项">${icon("moreHoriz", 16)}</button>`
          }
        </div>
        <div>
          <div class="tile-meta zen-hide">${esc(meta)}</div>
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
