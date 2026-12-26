import type { Repeating, SnapshotResponse, TaskView } from "../types/inpace";
import type { TasksSegment, UiContext } from "./context";
import {
  COLOR_JADE,
  COLOR_MIST,
  COLOR_REST,
  COLOR_SAND,
  addDaysIso,
  esc,
  fmtRelativeDayLabel,
  fmtRepeatingRule,
  fmtSecsCompact,
  fmtShortMonthDay,
  fmtTaskSchedule,
  markerMatchesDate,
  repeatingMatchesDate,
  taskCalendarDate,
} from "./format";

export type CalendarViewMode = "7d" | "month" | "year";

const WK_SHORT = ["日", "一", "二", "三", "四", "五", "六"];

function taskSortKey(tv: TaskView, tz: string, todayIso: string): string {
  const d = taskCalendarDate(tv.task, tz, todayIso) ?? "9999-99-99";
  const ts = tv.task.start_at_ms ?? tv.task.due_at_ms ?? Number.MAX_SAFE_INTEGER;
  const tsStr = String(ts).padStart(16, "0");
  return `${d}_${tsStr}_${tv.task.is_important ? "0" : "1"}_${tv.task.title}`;
}

export function buildCentered7Days(centerIso: string): string[] {
  const out: string[] = [];
  for (let offset = -3; offset <= 3; offset++) {
    out.push(addDaysIso(centerIso, offset));
  }
  return out;
}

export class TasksController {
  calMode: CalendarViewMode = "7d";
  weekCenterIso: string | null = null;
  calYear: number | null = null;
  calMonth: number | null = null; // 1..12
  selectedDateIso: string | null = null;
  private quickQueueChoice: "today" | "tomorrow" | "someday" | null = null;

  private resolveQuickQueue(snap: SnapshotResponse): "today" | "tomorrow" | "someday" {
    if (this.quickQueueChoice) return this.quickQueueChoice;
    const k = snap.settings.default_quick_task_queue?.kind;
    if (k === "today" || k === "someday" || k === "tomorrow") return k;
    return "tomorrow";
  }

  private renderQuickCaptureBar(snap: SnapshotResponse, isImportantDefault: boolean): string {
    const q = this.resolveQuickQueue(snap);
    const qLabel = q === "today" ? "今天" : q === "someday" ? "将来" : "明天";
    return `
      <div class="quick-bar glass">
        <input class="quick-inp" id="tQuickInp" placeholder="${
          isImportantDefault ? "随手记一条任务，回车即存..." : "脑子里闪过一件事？回车丢进列表..."
        }" autocomplete="off" />
        <button class="chip-btn is-on" id="tQuickQueue" type="button" title="点击切换默认队列">${qLabel}</button>
        <button class="btn-fill quick-go" id="tQuickGo" type="button" data-w="1">记下</button>
      </div>
    `;
  }

  private bindQuickCapture(
    container: HTMLElement,
    snap: SnapshotResponse,
    ctx: UiContext,
    isImportantDefault: boolean,
  ): void {
    const inp = container.querySelector<HTMLInputElement>("#tQuickInp");
    const qBtn = container.querySelector<HTMLButtonElement>("#tQuickQueue");
    const goBtn = container.querySelector<HTMLButtonElement>("#tQuickGo");
    if (!inp || !qBtn || !goBtn) return;

    qBtn.addEventListener("click", () => {
      const cur = this.resolveQuickQueue(snap);
      const next = cur === "tomorrow" ? "today" : cur === "today" ? "someday" : "tomorrow";
      this.quickQueueChoice = next;
      qBtn.textContent = next === "today" ? "今天" : next === "someday" ? "将来" : "明天";
    });

    const submit = async () => {
      const title = inp.value.trim();
      if (!title) return;
      const q = this.resolveQuickQueue(snap);
      const queue =
        q === "today"
          ? ({ kind: "today" } as const)
          : q === "someday"
            ? ({ kind: "someday" } as const)
            : ({ kind: "tomorrow" } as const);
      inp.value = "";
      const ok = await ctx.runWrite(() =>
        ctx.store.createTask({
          title,
          queue,
          is_important: isImportantDefault,
        }),
      );
      if (!ok) {
        const curInp = container.querySelector<HTMLInputElement>("#tQuickInp");
        if (curInp && !curInp.value) {
          curInp.value = title;
        }
      }
    };

    goBtn.addEventListener("click", () => void submit());
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      }
    });
  }

  private ensureDateDefaults(snap: SnapshotResponse): void {
    if (!this.selectedDateIso) {
      this.selectedDateIso = snap.logical_date;
    }
    if (!this.weekCenterIso) {
      this.weekCenterIso = snap.logical_date;
    }
    if (this.calYear === null || this.calMonth === null) {
      const [y, m] = snap.logical_date.split("-").map(Number);
      this.calYear = y || new Date().getFullYear();
      this.calMonth = m || new Date().getMonth() + 1;
    }
  }

  private jumpToDate(isoDate: string): void {
    const [y, m] = isoDate.split("-").map(Number);
    if (y && m) {
      this.calYear = y;
      this.calMonth = m;
    }
    this.selectedDateIso = isoDate;
    this.weekCenterIso = isoDate;
  }

  render(container: HTMLElement, segment: TasksSegment, ctx: UiContext): void {
    const snap = ctx.store.getState().snapshot;
    if (!snap) {
      container.innerHTML = `<div class="card-list glass"><div class="empty-row">正在加载待办...</div></div>`;
      return;
    }

    // Preserve active Brain-Dump input value & caret across silent background reconciles.
    const prevQuick = container.querySelector<HTMLInputElement>("#tQuickInp");
    const savedQuickVal = prevQuick?.value ?? "";
    const wasQuickFocused =
      typeof document !== "undefined" && prevQuick !== null && document.activeElement === prevQuick;
    const savedSelStart = wasQuickFocused ? prevQuick.selectionStart : null;
    const savedSelEnd = wasQuickFocused ? prevQuick.selectionEnd : null;

    this.ensureDateDefaults(snap);

    if (segment === "calendar") {
      this.renderCalendar(container, snap, ctx);
    } else if (segment === "small") {
      this.renderSmallTasks(container, snap, ctx);
    } else if (segment === "all") {
      this.renderAllTasks(container, snap, ctx);
    } else {
      this.renderRepeatings(container, snap, ctx);
    }

    if (savedQuickVal || wasQuickFocused) {
      const nextQuick = container.querySelector<HTMLInputElement>("#tQuickInp");
      if (nextQuick) {
        if (savedQuickVal) nextQuick.value = savedQuickVal;
        if (wasQuickFocused) {
          nextQuick.focus({ preventScroll: true });
          if (savedSelStart !== null && savedSelEnd !== null) {
            try {
              nextQuick.setSelectionRange(savedSelStart, savedSelEnd);
            } catch {
              // Ignore selection range errors on unsupported inputs.
            }
          }
        }
      }
    }
  }

  private renderSmallTasks(container: HTMLElement, snap: SnapshotResponse, ctx: UiContext): void {
    const tz = snap.settings.timezone;
    const todayIso = snap.logical_date;
    const list = snap.small_tasks;

    const upcomingCalSmall = snap.other_tasks
      .filter(
        (tv) =>
          tv.task.status === "open" &&
          !tv.task.is_important &&
          tv.task.source.kind === "calendar",
      )
      .sort((a, b) => taskSortKey(a, tz, todayIso).localeCompare(taskSortKey(b, tz, todayIso)));

    const renderSmallRow = (tv: TaskView) => {
      const t = tv.task;
      const sched = fmtTaskSchedule(t, tz, todayIso);
      const isFocused =
        snap.active.interval.target.kind === "small_tasks" &&
        (ctx.getFocusedSmallTaskId() === t.id ||
          (!ctx.getFocusedSmallTaskId() && snap.active.interval.note.trim() === t.title));
      return `
        <div class="task-row ${isFocused ? "is-now" : ""}">
          <button class="chk" data-sc="${esc(t.id)}" type="button" data-w="1" aria-label="完成"></button>
          <button class="task-body" data-se="${esc(t.id)}" type="button">
            <div class="task-name">${esc(t.title)}</div>
            <div class="task-sub">
              ${sched ? `<span>${esc(sched)}</span>` : ""}
              ${t.source.kind === "calendar" ? `<span class="badge badge--mist">日历</span>` : ""}
              ${isFocused ? `<span class="badge badge--jade">当前处理</span>` : ""}
            </div>
          </button>
          <button class="chip-btn" data-sgo="${esc(t.id)}" type="button" data-w="1" style="height:26px; padding:0 9px;" title="处理该项">▶</button>
          <button class="chip-btn" data-sp="${esc(t.id)}" type="button" data-w="1" style="height:26px; padding:0 9px;">置顶</button>
        </div>
      `;
    };

    container.innerHTML = `
      ${this.renderQuickCaptureBar(snap, false)}
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <button class="btn-glass" id="tStartSmall" type="button" data-w="1">选择一项开始计时</button>
        <button class="btn-glass" id="tAddSmall" type="button" data-w="1" style="padding:7px 12px; font-size:12px;">+ 详细新建</button>
      </div>
      <div class="card-list glass">
        ${list.length ? list.map(renderSmallRow).join("") : `<div class="empty-row">今日零碎待办已清空</div>`}
      </div>
      ${
        upcomingCalSmall.length
          ? `
        <div class="sec-title">
          <span>即将到来的日历零碎事项 (${upcomingCalSmall.length})</span>
          <button class="chip-btn" id="tJumpCal" type="button" style="height:24px; padding:0 9px;">日历查看</button>
        </div>
        <div class="card-list glass">
          ${upcomingCalSmall.map(renderSmallRow).join("")}
        </div>
      `
          : ""
      }
    `;

    this.bindQuickCapture(container, snap, ctx, false);

    const combined = [...list, ...upcomingCalSmall];

    container.querySelector("#tStartSmall")?.addEventListener("click", () => {
      if (combined.length > 0) {
        ctx.openSmallTaskPicker({ switchIfNotActive: true, jumpHome: true });
      } else {
        void ctx.runWrite(() => ctx.store.switchToSmallTasks());
        ctx.switchTab("home");
      }
    });

    container.querySelector("#tAddSmall")?.addEventListener("click", () => {
      ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: false });
    });

    container.querySelector("#tJumpCal")?.addEventListener("click", () => {
      const firstDate = taskCalendarDate(upcomingCalSmall[0].task, tz, todayIso);
      if (firstDate) {
        this.jumpToDate(firstDate);
      }
      ctx.switchTasksSegment("calendar");
    });

    container.querySelectorAll<HTMLButtonElement>("[data-sc]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.sc!;
        await ctx.completeTaskWithConflict(id, false);
        if (ctx.getFocusedSmallTaskId() === id) {
          ctx.setFocusedSmallTaskId(null);
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-sgo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void ctx.startSmallTaskFocus(btn.dataset.sgo!, true);
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-sp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.sp!;
        void ctx.runWrite(() => ctx.store.updateTask(id, { is_important: true }));
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-se]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tv = combined.find((x) => x.task.id === btn.dataset.se);
        if (tv) ctx.openTaskEditor({ task: tv.task });
      });
    });
  }

  private renderCalendar(container: HTMLElement, snap: SnapshotResponse, ctx: UiContext): void {
    const tz = snap.settings.timezone;
    const todayIso = snap.logical_date;
    const year = this.calYear!;
    const month = this.calMonth!;
    const selIso = this.selectedDateIso!;
    const centerIso = this.weekCenterIso!;

    const allTasks: TaskView[] = [...snap.home_tasks, ...snap.small_tasks, ...snap.other_tasks];
    const tasksByDate = new Map<string, TaskView[]>();
    const undatedCalendarTasks: TaskView[] = [];

    for (const tv of allTasks) {
      if (tv.task.status === "dismissed") continue;
      const iso = taskCalendarDate(tv.task, tz, todayIso);
      if (iso) {
        const arr = tasksByDate.get(iso) ?? [];
        arr.push(tv);
        tasksByDate.set(iso, arr);
      } else if (tv.task.status === "open" && tv.task.source.kind === "calendar") {
        undatedCalendarTasks.push(tv);
      }
    }

    for (const arr of tasksByDate.values()) {
      arr.sort((a, b) => {
        if (a.task.status !== b.task.status) {
          return a.task.status === "open" ? -1 : 1;
        }
        return taskSortKey(a, tz, todayIso).localeCompare(taskSortKey(b, tz, todayIso));
      });
    }

    const enabledRepeatings = snap.repeatings.filter((r) => r.enabled);
    const getDayDots = (iso: string): string[] => {
      const dayTasks = tasksByDate.get(iso) ?? [];
      const hasMarker = snap.calendar_markers.some((m) => markerMatchesDate(m, iso, tz));
      const hasFutureRep =
        iso > todayIso && enabledRepeatings.some((r) => repeatingMatchesDate(r, iso));

      const openTasks = dayTasks.filter((tv) => tv.task.status === "open");
      const dots: string[] = [];
      if (openTasks.some((tv) => tv.task.is_important)) {
        dots.push(COLOR_JADE);
      }
      if (openTasks.some((tv) => tv.task.source.kind === "calendar")) {
        dots.push(COLOR_MIST);
      }
      if (
        openTasks.some((tv) => !tv.task.is_important && tv.task.source.kind === "local") ||
        hasMarker ||
        hasFutureRep
      ) {
        dots.push(COLOR_SAND);
      }
      if (dots.length === 0 && dayTasks.length > 0) {
        dots.push(COLOR_REST);
      }
      return dots.slice(0, 3);
    };

    const [todayY, todayM] = todayIso.split("-").map(Number);
    const showTodayBtn =
      (this.calMode === "7d" && (centerIso !== todayIso || selIso !== todayIso)) ||
      (this.calMode === "month" && (year !== todayY || month !== todayM || selIso !== todayIso)) ||
      (this.calMode === "year" && year !== todayY);
    const calEnabled = Boolean(ctx.store.getState().calendarStatus?.enabled);

    let navTitle = "";
    let calBodyHtml = "";

    if (this.calMode === "7d") {
      const days7 = buildCentered7Days(centerIso);
      const firstIso = days7[0];
      const lastIso = days7[days7.length - 1];
      navTitle = `${fmtShortMonthDay(firstIso, todayIso)} – ${fmtShortMonthDay(lastIso, todayIso)}`;

      const pills = days7
        .map((iso) => {
          const [y, m, d] = iso.split("-").map(Number);
          const wkIdx = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
          const isToday = iso === todayIso;
          const isSel = iso === selIso;
          const wkLabel = isToday ? "今" : WK_SHORT[wkIdx];
          const showMonthTag = d === 1 && iso !== firstIso;
          const dots = getDayDots(iso);
          const dotsHtml = dots.length
            ? `<span class="cal-dots">${dots.map((c) => `<i style="background:${c};"></i>`).join("")}</span>`
            : `<span class="cal-dots"></span>`;
          return `
            <button class="cal-day-pill ${isSel ? "is-sel" : ""} ${isToday ? "is-today" : ""}" data-cd="${iso}" type="button">
              <span class="cal-day-wk">${wkLabel}</span>
              <span class="cal-day-num">${d}</span>
              ${showMonthTag ? `<span class="cal-day-mon">${m}月</span>` : ""}
              ${dotsHtml}
            </button>
          `;
        })
        .join("");

      calBodyHtml = `
        <div class="cal-week-strip">${pills}</div>
        <div class="cal-legend">
          <span><i style="background:${COLOR_JADE};"></i>重点任务</span>
          <span><i style="background:${COLOR_MIST};"></i>日历同步</span>
          <span><i style="background:${COLOR_SAND};"></i>零碎 / 节假日 / 重复</span>
        </div>
      `;
    } else if (this.calMode === "month") {
      navTitle = `${year} 年 ${month} 月`;
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
      let cells = "";
      for (let i = 0; i < firstWeekday; i++) {
        cells += `<div class="cal-cell is-blank"></div>`;
      }
      for (let d = 1; d <= daysInMonth; d++) {
        const iso = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        const dots = getDayDots(iso);
        const dotsHtml = dots.length
          ? `<span class="cal-dots">${dots.map((c) => `<i style="background:${c};"></i>`).join("")}</span>`
          : `<span class="cal-dots"></span>`;
        const selClass = iso === selIso ? "is-sel" : "";
        const todayClass = iso === todayIso ? "is-today" : "";
        cells += `<button class="cal-cell ${selClass} ${todayClass}" data-cd="${iso}" type="button"><span>${d}</span>${dotsHtml}</button>`;
      }
      calBodyHtml = `
        <div class="cal-wk"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
        <div class="cal-days">${cells}</div>
        <div class="cal-legend">
          <span><i style="background:${COLOR_JADE};"></i>重点任务</span>
          <span><i style="background:${COLOR_MIST};"></i>日历同步</span>
          <span><i style="background:${COLOR_SAND};"></i>零碎 / 节假日 / 重复</span>
        </div>
      `;
    } else {
      navTitle = `${year} 年`;
      let monthsHtml = "";
      for (let m = 1; m <= 12; m++) {
        const daysInM = new Date(Date.UTC(year, m, 0)).getUTCDate();
        const firstWk = new Date(Date.UTC(year, m - 1, 1)).getUTCDay();
        let openInMonth = 0;
        let miniCells = "";
        for (let i = 0; i < firstWk; i++) {
          miniCells += `<span class="cal-mini-dot is-blank"></span>`;
        }
        for (let d = 1; d <= daysInM; d++) {
          const iso = `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
          const list = tasksByDate.get(iso) ?? [];
          const openCnt = list.filter((tv) => tv.task.status === "open").length;
          openInMonth += openCnt;
          const dots = getDayDots(iso);
          const isToday = iso === todayIso;
          const bg = isToday
            ? COLOR_JADE
            : dots.length > 0
              ? dots[0]
              : "rgba(208, 245, 228, 0.14)";
          miniCells += `<span class="cal-mini-dot ${isToday ? "is-today" : ""} ${dots.length ? "has-item" : ""}" style="background:${bg};"></span>`;
        }
        const isCurrentMonth = year === todayY && m === todayM;
        const isSelectedMonth = m === month;
        monthsHtml += `
          <button class="cal-month-card ${isSelectedMonth ? "is-sel" : ""} ${isCurrentMonth ? "is-curr" : ""}" data-ym="${m}" type="button">
            <div class="cal-month-head">
              <span>${m}月</span>
              ${openInMonth > 0 ? `<span class="cal-month-cnt">${openInMonth}</span>` : ""}
            </div>
            <div class="cal-mini-grid">${miniCells}</div>
          </button>
        `;
      }
      calBodyHtml = `
        <div class="cal-year-grid">${monthsHtml}</div>
        <div class="cal-legend">
          <span><i style="background:${COLOR_JADE};"></i>重点 / 今天</span>
          <span><i style="background:${COLOR_MIST};"></i>日历同步</span>
          <span><i style="background:${COLOR_SAND};"></i>零碎 / 节假日</span>
        </div>
      `;
    }

    const renderDayTaskRow = (tv: TaskView, showDateRef?: string) => {
      const t = tv.task;
      const done = t.status === "completed";
      const sched = fmtTaskSchedule(t, tz, showDateRef);
      const isCal = t.source.kind === "calendar";
      return `
        <div class="task-row">
          <button class="chk ${done ? "is-done" : ""}" data-cal-chk="${esc(t.id)}" data-cal-done="${done ? "1" : "0"}" type="button" data-w="1" aria-label="${done ? "恢复" : "完成"}">${done ? "✓" : ""}</button>
          <button class="task-body" data-cal-edit="${esc(t.id)}" type="button">
            <div class="task-name ${done ? "is-done" : ""}">${esc(t.title)}</div>
            <div class="task-sub">
              ${sched ? `<span>${esc(sched)}</span>` : ""}
              ${isCal ? `<span class="badge badge--mist">日历</span>` : ""}
              <span>${t.is_important ? "主页重点" : "零碎待办"}</span>
              ${tv.tracked_secs_total > 0 ? `<span class="badge badge--jade">已记 ${fmtSecsCompact(tv.tracked_secs_total)}</span>` : ""}
            </div>
          </button>
          ${
            !done
              ? `<button class="chip-btn" data-cal-go="${esc(t.id)}" type="button" data-w="1" style="height:26px; padding:0 9px;" title="开始计时">▶</button>`
              : ""
          }
        </div>
      `;
    };

    let detailSectionHtml = "";
    if (this.calMode === "year") {
      const yearPrefix = `${year}-`;
      const yearTasks: TaskView[] = [];
      for (const [iso, arr] of tasksByDate.entries()) {
        if (iso.startsWith(yearPrefix)) {
          for (const tv of arr) {
            if (tv.task.status === "open") yearTasks.push(tv);
          }
        }
      }
      yearTasks.sort((a, b) => taskSortKey(a, tz, todayIso).localeCompare(taskSortKey(b, tz, todayIso)));

      detailSectionHtml = `
        <div class="card-list glass">
          <div class="set-row">
            <div>
              <span style="font-weight:600;">${year} 年待办排期</span>
              <span class="sec-sub" style="margin-left:6px;">${yearTasks.length} 项待完成 · 点击月份查看月历</span>
            </div>
          </div>
          ${
            yearTasks.length
              ? yearTasks.slice(0, 40).map((tv) => renderDayTaskRow(tv, todayIso)).join("")
              : `<div class="empty-row">${year} 年暂无已安排日期的待办</div>`
          }
        </div>
      `;
    } else {
      const selTasks = tasksByDate.get(selIso) ?? [];
      const selOpenCount = selTasks.filter((tv) => tv.task.status === "open").length;
      const selMarkers = snap.calendar_markers.filter((m) => markerMatchesDate(m, selIso, tz));
      const selRepeatings: Repeating[] =
        selIso > todayIso
          ? enabledRepeatings.filter((r) => repeatingMatchesDate(r, selIso))
          : [];

      detailSectionHtml = `
        <div class="card-list glass">
          <div class="set-row">
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px; min-width:0;">
              <span style="font-weight:600;">${esc(fmtRelativeDayLabel(selIso, todayIso))}</span>
              <span class="sec-sub">${selOpenCount} 项待办</span>
              ${selMarkers.map((m) => `<span class="badge badge--sand">${esc(m.title)}</span>`).join("")}
            </div>
            <button class="chip-btn is-on" id="tCalAdd" type="button" data-w="1" style="height:26px;">+ 新建</button>
          </div>
          ${
            selTasks.length
              ? selTasks.map((tv) => renderDayTaskRow(tv, selIso)).join("")
              : !selRepeatings.length
                ? `<div class="empty-row">该日暂无安排的任务或日程</div>`
                : ""
          }
          ${selRepeatings
            .map(
              (r) => `
            <div class="task-row">
              <span class="tile-dot" style="background:${COLOR_SAND}; margin:0 7px;"></span>
              <button class="task-body" data-cal-rep="${esc(r.id)}" type="button">
                <div class="task-name">${esc(r.title)}</div>
                <div class="task-sub">
                  <span class="badge badge--sand">重复规则预计生成</span>
                  <span>${esc(fmtRepeatingRule(r.rule))}</span>
                </div>
              </button>
            </div>
          `,
            )
            .join("")}
        </div>
      `;
    }

    container.innerHTML = `
      <div class="tl-sheet glass" style="gap:10px;">
        <div class="cal-mode-bar">
          <div class="cal-mode-seg" id="tCalModeSeg">
            <button class="${this.calMode === "7d" ? "is-active" : ""}" data-cm="7d" type="button">7天</button>
            <button class="${this.calMode === "month" ? "is-active" : ""}" data-cm="month" type="button">按月</button>
            <button class="${this.calMode === "year" ? "is-active" : ""}" data-cm="year" type="button">按年</button>
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            ${showTodayBtn ? `<button class="chip-btn is-on" id="tCalToday" type="button" style="height:25px; padding:0 9px;">回今天</button>` : ""}
            ${calEnabled ? `<button class="chip-btn" id="tCalSync" type="button" data-w="1" style="height:25px; padding:0 9px;">同步</button>` : ""}
          </div>
        </div>

        <div class="cal-nav-row">
          <button class="chip-btn" id="tCalPrev" type="button" style="height:26px; padding:0 10px;">‹</button>
          <span style="font-size:13.5px; font-weight:600;">${esc(navTitle)}</span>
          <button class="chip-btn" id="tCalNext" type="button" style="height:26px; padding:0 10px;">›</button>
        </div>

        ${calBodyHtml}
      </div>

      ${detailSectionHtml}

      ${
        undatedCalendarTasks.length
          ? `
        <div class="sec-title"><span>未指定日期的日历待办 (${undatedCalendarTasks.length})</span></div>
        <div class="card-list glass">
          ${undatedCalendarTasks.map((tv) => renderDayTaskRow(tv, todayIso)).join("")}
        </div>
      `
          : ""
      }
    `;

    // Mode switching (`7d` | `month` | `year`)
    container.querySelectorAll<HTMLButtonElement>("[data-cm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.dataset.cm as CalendarViewMode;
        if (nextMode === this.calMode) return;
        this.calMode = nextMode;
        if (nextMode === "7d") {
          this.weekCenterIso = this.selectedDateIso ?? todayIso;
        } else {
          const [sy, sm] = (this.selectedDateIso ?? todayIso).split("-").map(Number);
          if (sy && sm) {
            this.calYear = sy;
            this.calMonth = sm;
          }
        }
        this.render(container, "calendar", ctx);
      });
    });

    container.querySelector("#tCalPrev")?.addEventListener("click", () => {
      if (this.calMode === "7d") {
        const nextCenter = addDaysIso(centerIso, -7);
        this.jumpToDate(nextCenter);
      } else if (this.calMode === "month") {
        if (month === 1) {
          this.calYear = year - 1;
          this.calMonth = 12;
        } else {
          this.calMonth = month - 1;
        }
      } else {
        this.calYear = year - 1;
      }
      this.render(container, "calendar", ctx);
    });

    container.querySelector("#tCalNext")?.addEventListener("click", () => {
      if (this.calMode === "7d") {
        const nextCenter = addDaysIso(centerIso, 7);
        this.jumpToDate(nextCenter);
      } else if (this.calMode === "month") {
        if (month === 12) {
          this.calYear = year + 1;
          this.calMonth = 1;
        } else {
          this.calMonth = month + 1;
        }
      } else {
        this.calYear = year + 1;
      }
      this.render(container, "calendar", ctx);
    });

    container.querySelector("#tCalToday")?.addEventListener("click", () => {
      this.jumpToDate(todayIso);
      this.render(container, "calendar", ctx);
    });

    container.querySelector("#tCalSync")?.addEventListener("click", async () => {
      const res = await ctx.runWrite(() => ctx.store.syncCalendarNow());
      if (res) {
        ctx.toast(res.changed ? "日历已同步并更新" : "日历已是最新");
      }
    });

    container.querySelectorAll<HTMLButtonElement>("[data-cd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const iso = btn.dataset.cd!;
        this.selectedDateIso = iso;
        const [sy, sm] = iso.split("-").map(Number);
        if (sy && sm) {
          this.calYear = sy;
          this.calMonth = sm;
        }
        this.render(container, "calendar", ctx);
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-ym]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetMonth = Number(btn.dataset.ym);
        this.calMonth = targetMonth;
        if (year === todayY && targetMonth === todayM) {
          this.selectedDateIso = todayIso;
        } else {
          const prefix = `${year}-${String(targetMonth).padStart(2, "0")}-`;
          const firstBusyDay = Array.from(tasksByDate.keys())
            .filter((k) => k.startsWith(prefix))
            .sort()[0];
          this.selectedDateIso = firstBusyDay ?? `${prefix}01`;
        }
        this.weekCenterIso = this.selectedDateIso;
        this.calMode = "month";
        this.render(container, "calendar", ctx);
      });
    });

    container.querySelector("#tCalAdd")?.addEventListener("click", () => {
      const tomorrowIso = addDaysIso(todayIso, 1);
      const defaultQueue =
        selIso <= todayIso
          ? ({ kind: "today" } as const)
          : selIso === tomorrowIso
            ? ({ kind: "tomorrow" } as const)
            : ({ kind: "someday" } as const);
      ctx.openTaskEditor({
        defaultQueue,
        defaultImportant: true,
        defaultDueDate: selIso,
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-cal-chk]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.calChk!;
        const isDone = btn.dataset.calDone === "1";
        if (isDone) {
          await ctx.reopenTaskWithConflict(id);
        } else {
          await ctx.completeTaskWithConflict(id, false);
          if (ctx.getFocusedSmallTaskId() === id) {
            ctx.setFocusedSmallTaskId(null);
          }
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-cal-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tv = allTasks.find((x) => x.task.id === btn.dataset.calEdit);
        if (tv) ctx.openTaskEditor({ task: tv.task });
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-cal-go]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tv = allTasks.find((x) => x.task.id === btn.dataset.calGo);
        if (!tv) return;
        if (tv.task.is_important) {
          void ctx.runWrite(
            () => ctx.store.switchToTask(tv.task.id),
            `已切入：${tv.task.title}`,
          );
          ctx.switchTab("home");
        } else {
          void ctx.startSmallTaskFocus(tv.task.id, true);
        }
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-cal-rep]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rep = snap.repeatings.find((r) => r.id === btn.dataset.calRep);
        if (rep) ctx.openRepeatingEditor(rep);
      });
    });
  }

  private renderAllTasks(container: HTMLElement, snap: SnapshotResponse, ctx: UiContext): void {
    const tz = snap.settings.timezone;
    const todayIso = snap.logical_date;
    const todayOpen = [...snap.home_tasks, ...snap.small_tasks];

    // Partition ALL open tasks in `other_tasks` so future calendar tasks (e.g. Dec 28) are always visible!
    const upcomingScheduled: TaskView[] = [];
    const tomorrowOpen: TaskView[] = [];
    const somedayOpen: TaskView[] = [];
    const folderMap = new Map<string, TaskView[]>();

    for (const tv of snap.other_tasks) {
      if (tv.task.status !== "open") continue;
      const calDate = taskCalendarDate(tv.task, tz, todayIso);
      const isFutureCalendarOrDated =
        tv.task.source.kind === "calendar" ||
        (calDate !== null && calDate > addDaysIso(todayIso, 1));

      if (isFutureCalendarOrDated) {
        upcomingScheduled.push(tv);
      } else if (tv.task.queue.kind === "tomorrow") {
        tomorrowOpen.push(tv);
      } else if (tv.task.queue.kind === "someday") {
        somedayOpen.push(tv);
      } else if (tv.task.queue.kind === "folder") {
        const name = tv.task.queue.name;
        const arr = folderMap.get(name) ?? [];
        arr.push(tv);
        folderMap.set(name, arr);
      } else {
        upcomingScheduled.push(tv);
      }
    }

    upcomingScheduled.sort((a, b) =>
      taskSortKey(a, tz, todayIso).localeCompare(taskSortKey(b, tz, todayIso)),
    );

    const finished = snap.other_tasks.filter((tv) => tv.task.status !== "open");
    const calEnabled = Boolean(ctx.store.getState().calendarStatus?.enabled);

    const renderGroup = (
      title: string,
      items: TaskView[],
      showEmpty = false,
      quickMove?: { to: "today" | "tomorrow"; label: string },
    ) => {
      if (!items.length && !showEmpty) return "";
      return `
        <div class="sec-title"><span>${esc(title)} (${items.length})</span></div>
        <div class="card-list glass">
          ${
            items.length
              ? items
                  .map((tv) => {
                    const t = tv.task;
                    const sched = fmtTaskSchedule(t, tz, todayIso);
                    const canMove = quickMove && t.source.kind === "local";
                    return `
                      <div class="task-row">
                        <button class="chk" data-ac="${esc(t.id)}" type="button" data-w="1"></button>
                        <button class="task-body" data-ae="${esc(t.id)}" type="button">
                          <div class="task-name">${esc(t.title)}</div>
                          <div class="task-sub">
                            <span>${t.is_important ? "主页重点" : "零碎待办"}</span>
                            ${sched ? `<span>· ${esc(sched)}</span>` : ""}
                            ${t.source.kind === "calendar" ? `<span class="badge badge--mist">日历</span>` : ""}
                            ${tv.tracked_secs_total > 0 ? `<span class="badge badge--jade">已记 ${fmtSecsCompact(tv.tracked_secs_total)}</span>` : ""}
                          </div>
                        </button>
                        ${
                          canMove
                            ? `<button class="chip-btn" data-mv="${esc(t.id)}" data-mv-to="${quickMove.to}" type="button" data-w="1" style="height:26px; padding:0 9px; flex-shrink:0;">${quickMove.label}</button>`
                            : ""
                        }
                      </div>
                    `;
                  })
                  .join("")
              : `<div class="empty-row">暂无</div>`
          }
        </div>
      `;
    };

    const folderBlocks = Array.from(folderMap.entries())
      .map(([name, items]) => renderGroup(`文件夹 · ${name}`, items, false, { to: "today", label: "→ 今天" }))
      .join("");

    container.innerHTML = `
      ${this.renderQuickCaptureBar(snap, false)}
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <div>
          ${calEnabled ? `<button class="btn-glass" id="allSyncCal" type="button" data-w="1" style="padding:7px 12px; font-size:12px;">↻ 同步日历</button>` : ""}
        </div>
        <button class="btn-glass" id="addT" type="button" data-w="1" style="padding:7px 12px; font-size:12px;">+ 详细新建</button>
      </div>
      ${renderGroup("今天", todayOpen, true, { to: "tomorrow", label: "→ 明天" })}
      ${renderGroup("即将到来 / 日程排期", upcomingScheduled)}
      ${renderGroup("明天", tomorrowOpen, true, { to: "today", label: "→ 今天" })}
      ${renderGroup("将来 (SOMEDAY)", somedayOpen, false, { to: "today", label: "→ 今天" })}
      ${folderBlocks}
      <div class="sec-title"><span>已完成 / 已忽略 (${finished.length})</span></div>
      <div class="card-list glass">
        ${
          finished.length
            ? finished
                .slice(0, 30)
                .map((tv) => {
                  const t = tv.task;
                  const sched = fmtTaskSchedule(t, tz, todayIso);
                  return `
                    <div class="task-row">
                      <button class="task-body" data-ae="${esc(t.id)}" type="button">
                        <div class="task-name is-done">${esc(t.title)}</div>
                        <div class="task-sub">
                          <span>${t.status === "dismissed" ? "已忽略" : "已完成"}</span>
                          ${sched ? `<span>· ${esc(sched)}</span>` : ""}
                          ${t.source.kind === "calendar" ? `<span class="badge badge--mist">日历</span>` : ""}
                          ${tv.tracked_secs_total > 0 ? `<span>· 累计 ${fmtSecsCompact(tv.tracked_secs_total)}</span>` : ""}
                        </div>
                      </button>
                      <button class="chip-btn" data-re="${esc(t.id)}" type="button" data-w="1">恢复</button>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">暂无已完成任务</div>`
        }
      </div>
    `;

    this.bindQuickCapture(container, snap, ctx, false);

    const allTasks = [...todayOpen, ...snap.other_tasks];
    container.querySelector("#allSyncCal")?.addEventListener("click", async () => {
      const res = await ctx.runWrite(() => ctx.store.syncCalendarNow());
      if (res) {
        ctx.toast(res.changed ? "日历已同步并更新任务" : "日历已是最新");
      }
    });
    container.querySelector("#addT")?.addEventListener("click", () => {
      ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: true });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-ac]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void ctx.completeTaskWithConflict(btn.dataset.ac!, false);
      });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-mv]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.mv!;
        const to = btn.dataset.mvTo === "today" ? "today" : "tomorrow";
        void ctx.runWrite(() => ctx.store.updateTask(id, { queue: { kind: to } }));
      });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-ae]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tv = allTasks.find((x) => x.task.id === btn.dataset.ae);
        if (tv) ctx.openTaskEditor({ task: tv.task });
      });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-re]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void ctx.reopenTaskWithConflict(btn.dataset.re!);
      });
    });
  }

  private renderRepeatings(container: HTMLElement, snap: SnapshotResponse, ctx: UiContext): void {
    container.innerHTML = `
      <div style="display:flex; justify-content:flex-end;">
        <button class="btn-fill" id="addRep" type="button" data-w="1" style="padding:8px 14px; font-size:12px;">+ 新建重复任务</button>
      </div>
      <div class="card-list glass">
        ${
          snap.repeatings.length
            ? snap.repeatings
                .map(
                  (r) => `
              <div class="set-row">
                <button class="task-body" data-rped="${esc(r.id)}" type="button">
                  <div style="font-size:14px; font-weight:500;">${esc(r.title)}</div>
                  <div class="sec-sub">${esc(fmtRepeatingRule(r.rule))} · ${r.is_important ? "上主页" : "进零碎待办"}</div>
                </button>
                <button class="sw ${r.enabled ? "is-on" : ""}" data-rp="${esc(r.id)}" type="button" data-w="1" aria-label="开关"></button>
              </div>
            `,
                )
                .join("")
            : `<div class="empty-row">暂无重复任务规则</div>`
        }
      </div>
    `;

    container.querySelector("#addRep")?.addEventListener("click", () => ctx.openRepeatingEditor());
    container.querySelectorAll<HTMLButtonElement>("[data-rped]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = snap.repeatings.find((x) => x.id === btn.dataset.rped);
        if (r) ctx.openRepeatingEditor(r);
      });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-rp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = snap.repeatings.find((x) => x.id === btn.dataset.rp);
        if (!r) return;
        void ctx.runWrite(
          () => ctx.store.updateRepeating(r.id, { enabled: !r.enabled }),
          r.enabled ? "已停用重复规则" : "已启用重复规则",
        );
      });
    });
  }
}
