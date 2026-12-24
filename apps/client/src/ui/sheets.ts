import { openExternalUri } from "../platform/config";
import type {
  Goal,
  GoalType,
  Note,
  NoteFolder,
  Period,
  Repeating,
  RepeatingRule,
  Shortcut,
  Task,
  TaskQueue,
  TimerType,
  Weekday,
} from "../types/inpace";
import type { SelectOption, UiContext } from "./context";
import { ALL_WEEKDAYS, PALETTE, WEEKDAY_LABELS, esc, resolveGoalColor } from "./format";
import { icon } from "./icons";
import {
  renderGlassDateButton,
  renderGlassSelectButton,
  renderGlassTimeButton,
  updateGlassDateButton,
  updateGlassSelectButton,
  updateGlassTimeButton,
} from "./pickers";

const GOAL_TYPE_OPTIONS: SelectOption[] = [
  { value: "none", label: "无目标", sub: "常显已完成，自由记录累计时长" },
  { value: "timer", label: "累计时长达标", sub: "达到每日或每周目标时长即完成" },
  { value: "counter", label: "当日启动次数达标", sub: "按打开次数判定完成（1 次即点开完成）" },
  { value: "checklist", label: "关联清单全部勾选", sub: "清单全部勾完后自动完成目标" },
];

const GOAL_TIMER_OPTIONS: SelectOption[] = [
  { value: "fixed_timer", label: "固定倒计时", sub: "FixedTimer · 每次固定时长倒计时" },
  { value: "rest_of_goal", label: "剩余目标倒计时", sub: "RestOfGoal · 倒计时剩余未达标时长" },
  { value: "timer_picker", label: "每次选择时长", sub: "TimerPicker · 启动时弹出时长选择" },
  { value: "stopwatch_zero", label: "从零正计时", sub: "StopwatchZero · 每次从 00:00 正向计时" },
  { value: "stopwatch_daily", label: "当日累计正计时", sub: "StopwatchDaily · 接着今日已累计时长" },
  { value: "daytime", label: "倒计时到指定时刻", sub: "Daytime · 倒计时至目标截止时刻" },
];

const GOAL_PERIOD_OPTIONS: SelectOption[] = [
  { value: "days_of_week", label: "按星期重复", sub: "在选中的星期按逻辑日独立计算" },
  { value: "weekly", label: "按周累计", sub: "Weekly · 整周共享累计进度" },
];

const TASK_QUEUE_OPTIONS: SelectOption[] = [
  { value: "today", label: "今天 (TODAY)", sub: "今日处理队列" },
  { value: "tomorrow", label: "明天 (TOMORROW)", sub: "次日翻日自动提升到今天" },
  { value: "someday", label: "将来 (SOMEDAY)", sub: "暂不排期的远期待办" },
  { value: "folder", label: "自定义文件夹", sub: "按自定义主题归类存放" },
];

const REPEATING_KIND_OPTIONS: SelectOption[] = [
  { value: "days_of_week", label: "按星期重复", sub: "每周指定星期自动生成" },
  { value: "every_n_days", label: "每 N 天", sub: "按固定天数间隔与锚点日循环" },
  { value: "days_of_month", label: "每月指定日期", sub: "如每月 1 日、15 日" },
  { value: "days_of_year", label: "每年指定月日", sub: "如每年 1-1、10-1" },
];

export function openGoalEditorSheet(ctx: UiContext, existing?: Goal): void {
  if (!ctx.canWrite()) return;
  const snap = ctx.store.getState().snapshot;
  const goals = snap?.goals.map((g) => g.goal) ?? [];
  const checklists = snap?.checklists ?? [];

  let selectedColor = resolveGoalColor(existing?.color, goals.length);
  let goalTypeVal: string = existing?.goal_type?.kind ?? "none";
  const goalTimerMins =
    existing?.goal_type?.kind === "timer" ? Math.round(existing.goal_type.seconds / 60) : 60;
  const goalCount = existing?.goal_type?.kind === "counter" ? existing.goal_type.count : 1;

  let timerKindVal: string = existing?.timer_type.kind ?? "fixed_timer";
  const fixedMins =
    existing?.timer_type.kind === "fixed_timer"
      ? Math.round(existing.timer_type.seconds / 60)
      : 25;
  let daytimeVal =
    existing?.timer_type.kind === "daytime"
      ? `${String(Math.floor(existing.timer_type.seconds_of_day / 3600)).padStart(2, "0")}:${String(
          Math.floor((existing.timer_type.seconds_of_day % 3600) / 60),
        ).padStart(2, "0")}`
      : "22:00";

  let periodKindVal: string = existing?.period.kind ?? "days_of_week";
  const selectedDays = new Set<Weekday>(
    existing?.period.kind === "days_of_week" ? existing.period.days : ALL_WEEKDAYS,
  );
  const hintsStr = existing?.timer_hints?.length
    ? existing.timer_hints.map((s) => Math.round(s / 60)).join(", ")
    : "15, 25, 45, 60";
  const pomodoroMins = existing?.pomodoro_secs ? Math.round(existing.pomodoro_secs / 60) : "";

  let checklistIdVal = existing?.checklist_id ?? "";
  let parentIdVal = existing?.parent_id ?? "";

  const checklistOptions: SelectOption[] = [
    { value: "", label: "不关联" },
    ...checklists.map((c) => ({
      value: c.checklist.id,
      label: c.checklist.name,
      sub: `${c.items.length} 条目${c.checklist.reset_at_day_start ? " · 每日重置" : ""}`,
    })),
  ];

  const parentOptions: SelectOption[] = [
    { value: "", label: "无父级" },
    ...goals
      .filter((g) => g.id !== existing?.id)
      .map((g) => ({
        value: g.id,
        label: g.name,
      })),
  ];

  ctx.openSheet(
    existing ? `编辑目标 · ${existing.name}` : "新建周期目标",
    `
      <div class="field">
        <label class="field-label" for="gName">目标名称</label>
        <input class="inp" id="gName" placeholder="如：学习算法、深度开发、户外快走" value="${esc(existing?.name ?? "")}" />
      </div>

      <div class="field">
        <span class="field-label">主题色</span>
        <div class="swatch-row" id="gColors">
          ${PALETTE.map(
            (c) =>
              `<button type="button" class="swatch ${c.hex.toLowerCase() === selectedColor.toLowerCase() ? "is-sel" : ""}" data-col="${c.hex}" style="background:${c.hex};" title="${c.name}" aria-label="${c.name}"></button>`,
          ).join("")}
        </div>
      </div>

      <div class="field">
        <span class="field-label">目标判定方式</span>
        ${renderGlassSelectButton({ id: "gTypeBtn", options: GOAL_TYPE_OPTIONS, value: goalTypeVal, ariaLabel: "目标判定方式" })}
      </div>

      <div class="field" id="gTypeTimerBox" style="display:${goalTypeVal === "timer" ? "flex" : "none"};">
        <label class="field-label" for="gTypeMins">目标时长（分钟）</label>
        <input class="inp" id="gTypeMins" type="number" inputmode="numeric" min="1" value="${goalTimerMins}" />
      </div>

      <div class="field" id="gTypeCountBox" style="display:${goalTypeVal === "counter" ? "flex" : "none"};">
        <label class="field-label" for="gTypeCnt">目标次数（1 次即点开即完成）</label>
        <input class="inp" id="gTypeCnt" type="number" inputmode="numeric" min="1" value="${goalCount}" />
      </div>

      <div class="field">
        <span class="field-label">默认计时策略</span>
        ${renderGlassSelectButton({ id: "gTimerTypeBtn", options: GOAL_TIMER_OPTIONS, value: timerKindVal, ariaLabel: "默认计时策略" })}
      </div>

      <div class="field" id="gFixedBox" style="display:${timerKindVal === "fixed_timer" ? "flex" : "none"};">
        <label class="field-label" for="gFixedMins">倒计时时长（分钟）</label>
        <input class="inp" id="gFixedMins" type="number" inputmode="numeric" min="1" value="${fixedMins}" />
      </div>

      <div class="field" id="gHintsBox" style="display:${timerKindVal === "timer_picker" ? "flex" : "none"};">
        <label class="field-label" for="gHints">快捷时长选项（分钟，逗号分隔）</label>
        <input class="inp" id="gHints" value="${esc(hintsStr)}" />
      </div>

      <div class="field" id="gDaytimeBox" style="display:${timerKindVal === "daytime" ? "flex" : "none"};">
        <span class="field-label">截止时刻 (HH:MM)</span>
        ${renderGlassTimeButton({ id: "gDaytimeBtn", value: daytimeVal })}
      </div>

      <div class="field">
        <span class="field-label">目标周期</span>
        ${renderGlassSelectButton({ id: "gPeriodBtn", options: GOAL_PERIOD_OPTIONS, value: periodKindVal, ariaLabel: "目标周期" })}
      </div>

      <div class="field" id="gDaysBox" style="display:${periodKindVal === "days_of_week" ? "flex" : "none"};">
        <span class="field-label">生效星期</span>
        <div class="pill-pick" id="gDays">
          ${ALL_WEEKDAYS.map(
            (wd) =>
              `<button type="button" class="chip-btn chip-btn--sm ${selectedDays.has(wd) ? "is-on" : ""}" data-wd="${wd}">周${WEEKDAY_LABELS[wd]}</button>`,
          ).join("")}
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="gPomo">专属休息时长（分钟，留空用全局默认）</label>
        <input class="inp" id="gPomo" type="number" inputmode="numeric" min="1" placeholder="如：5" value="${esc(pomodoroMins)}" />
      </div>

      <div class="field">
        <span class="field-label">关联清单（可选）</span>
        ${renderGlassSelectButton({ id: "gChecklistBtn", options: checklistOptions, value: checklistIdVal, ariaLabel: "关联清单" })}
      </div>

      <div class="field">
        <span class="field-label">父级目标（可选，支持子目标汇总）</span>
        ${renderGlassSelectButton({ id: "gParentBtn", options: parentOptions, value: parentIdVal, ariaLabel: "父级目标" })}
      </div>

      <div class="set-row set-row--plain">
        <span class="set-label">计时期间保持屏幕常亮</span>
        <button type="button" class="sw ${existing?.keep_screen_on ? "is-on" : ""}" id="gKeepOn" aria-label="保持屏幕常亮"></button>
      </div>
      ${
        existing
          ? `
        <div class="set-row set-row--plain">
          <span class="set-label">在主页隐藏该目标</span>
          <button type="button" class="sw ${existing.hidden ? "is-on" : ""}" id="gHidden" aria-label="隐藏该目标"></button>
        </div>
      `
          : ""
      }

      <div style="display:flex; gap:10px; margin-top:14px;">
        ${
          existing
            ? `<button class="btn-glass btn-glass--danger" id="gDel" type="button">${icon("trash", 15)}<span>删除</span></button>`
            : ""
        }
        <button class="btn-fill" id="gSave" type="button" style="flex:1;">${existing ? "保存更改" : "创建目标"}</button>
      </div>
    `,
    (body) => {
      body.querySelectorAll<HTMLButtonElement>("[data-col]").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedColor = btn.dataset.col || selectedColor;
          body.querySelectorAll("[data-col]").forEach((b) => b.classList.toggle("is-sel", b === btn));
        });
      });

      const gTypeBtn = body.querySelector<HTMLButtonElement>("#gTypeBtn");
      gTypeBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "目标判定方式",
          value: goalTypeVal,
          options: GOAL_TYPE_OPTIONS,
          onSelect: (val) => {
            goalTypeVal = val;
            updateGlassSelectButton(gTypeBtn, GOAL_TYPE_OPTIONS, val);
            (body.querySelector("#gTypeTimerBox") as HTMLElement).style.display =
              val === "timer" ? "flex" : "none";
            (body.querySelector("#gTypeCountBox") as HTMLElement).style.display =
              val === "counter" ? "flex" : "none";
          },
        });
      });

      const gTimerTypeBtn = body.querySelector<HTMLButtonElement>("#gTimerTypeBtn");
      gTimerTypeBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "默认计时策略",
          value: timerKindVal,
          options: GOAL_TIMER_OPTIONS,
          onSelect: (val) => {
            timerKindVal = val;
            updateGlassSelectButton(gTimerTypeBtn, GOAL_TIMER_OPTIONS, val);
            (body.querySelector("#gFixedBox") as HTMLElement).style.display =
              val === "fixed_timer" ? "flex" : "none";
            (body.querySelector("#gHintsBox") as HTMLElement).style.display =
              val === "timer_picker" ? "flex" : "none";
            (body.querySelector("#gDaytimeBox") as HTMLElement).style.display =
              val === "daytime" ? "flex" : "none";
          },
        });
      });

      const gDaytimeBtn = body.querySelector<HTMLButtonElement>("#gDaytimeBtn");
      gDaytimeBtn?.addEventListener("click", () => {
        ctx.openTimePicker({
          title: "选择截止时刻",
          value: daytimeVal,
          onSelect: (hhmm) => {
            daytimeVal = hhmm;
            updateGlassTimeButton(gDaytimeBtn, hhmm);
          },
        });
      });

      const gPeriodBtn = body.querySelector<HTMLButtonElement>("#gPeriodBtn");
      gPeriodBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "目标周期",
          value: periodKindVal,
          options: GOAL_PERIOD_OPTIONS,
          onSelect: (val) => {
            periodKindVal = val;
            updateGlassSelectButton(gPeriodBtn, GOAL_PERIOD_OPTIONS, val);
            (body.querySelector("#gDaysBox") as HTMLElement).style.display =
              val === "days_of_week" ? "flex" : "none";
          },
        });
      });

      const gChecklistBtn = body.querySelector<HTMLButtonElement>("#gChecklistBtn");
      gChecklistBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "关联清单",
          value: checklistIdVal,
          options: checklistOptions,
          onSelect: (val) => {
            checklistIdVal = val;
            updateGlassSelectButton(gChecklistBtn, checklistOptions, val);
          },
        });
      });

      const gParentBtn = body.querySelector<HTMLButtonElement>("#gParentBtn");
      gParentBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "父级目标",
          value: parentIdVal,
          options: parentOptions,
          onSelect: (val) => {
            parentIdVal = val;
            updateGlassSelectButton(gParentBtn, parentOptions, val);
          },
        });
      });

      body.querySelectorAll<HTMLButtonElement>("[data-wd]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const wd = btn.dataset.wd as Weekday;
          if (selectedDays.has(wd)) {
            if (selectedDays.size > 1) selectedDays.delete(wd);
          } else {
            selectedDays.add(wd);
          }
          btn.classList.toggle("is-on", selectedDays.has(wd));
        });
      });

      const keepBtn = body.querySelector<HTMLButtonElement>("#gKeepOn")!;
      keepBtn.addEventListener("click", () => keepBtn.classList.toggle("is-on"));

      const hiddenBtn = body.querySelector<HTMLButtonElement>("#gHidden");
      hiddenBtn?.addEventListener("click", () => hiddenBtn.classList.toggle("is-on"));

      body.querySelector("#gDel")?.addEventListener("click", () => {
        if (!existing) return;
        ctx.openConfirm({
          title: "删除目标",
          message: `确定删除周期目标「${existing.name}」吗？历史时间轴记录会保留，但目标配置无法撤销。`,
          confirmLabel: "删除目标",
          onConfirm: async () => {
            const ok = await ctx.runWrite(() => ctx.store.deleteGoal(existing.id), "目标已删除");
            if (ok) ctx.closeAllSheets();
          },
        });
      });

      body.querySelector("#gSave")?.addEventListener("click", async () => {
        const name = body.querySelector<HTMLInputElement>("#gName")!.value.trim();
        if (!name) {
          ctx.toast("请输入目标名称");
          return;
        }

        let goal_type: GoalType | null = null;
        if (goalTypeVal === "timer") {
          const mins = Math.max(1, Number(body.querySelector<HTMLInputElement>("#gTypeMins")!.value) || 60);
          goal_type = { kind: "timer", seconds: mins * 60 };
        } else if (goalTypeVal === "counter") {
          const cnt = Math.max(1, Number(body.querySelector<HTMLInputElement>("#gTypeCnt")!.value) || 1);
          goal_type = { kind: "counter", count: cnt };
        } else if (goalTypeVal === "checklist") {
          goal_type = { kind: "checklist" };
        }

        let timer_type: TimerType = { kind: "stopwatch_zero" };
        if (timerKindVal === "fixed_timer") {
          const mins = Math.max(1, Number(body.querySelector<HTMLInputElement>("#gFixedMins")!.value) || 25);
          timer_type = { kind: "fixed_timer", seconds: mins * 60 };
        } else if (timerKindVal === "rest_of_goal") {
          timer_type = { kind: "rest_of_goal" };
        } else if (timerKindVal === "timer_picker") {
          timer_type = { kind: "timer_picker" };
        } else if (timerKindVal === "stopwatch_daily") {
          timer_type = { kind: "stopwatch_daily" };
        } else if (timerKindVal === "daytime") {
          const [hh, mm] = (daytimeVal || "22:00").split(":").map(Number);
          timer_type = { kind: "daytime", seconds_of_day: ((hh || 0) * 3600 + (mm || 0) * 60) % 86400 };
        }

        const period: Period =
          periodKindVal === "weekly"
            ? { kind: "weekly" }
            : { kind: "days_of_week", days: ALL_WEEKDAYS.filter((d) => selectedDays.has(d)) };

        const hintsRaw = body.querySelector<HTMLInputElement>("#gHints")!.value;
        const timer_hints = hintsRaw
          .split(/[,，\s]+/)
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n) && n > 0)
          .map((m) => Math.round(m) * 60);

        const pomoRaw = body.querySelector<HTMLInputElement>("#gPomo")!.value.trim();
        const pomodoro_secs = pomoRaw && Number(pomoRaw) > 0 ? Math.round(Number(pomoRaw)) * 60 : null;
        const checklist_id = checklistIdVal || null;
        const parent_id = parentIdVal || null;
        const keep_screen_on = keepBtn.classList.contains("is-on");

        if (existing) {
          const hidden = hiddenBtn ? hiddenBtn.classList.contains("is-on") : existing.hidden;
          const ok = await ctx.runWrite(
            () =>
              ctx.store.updateGoal(existing.id, {
                name,
                color: selectedColor,
                goal_type,
                timer_type,
                period,
                timer_hints,
                pomodoro_secs,
                checklist_id,
                parent_id,
                keep_screen_on,
                hidden,
              }),
            "目标已更新",
          );
          if (ok) ctx.closeSheet();
        } else {
          const ok = await ctx.runWrite(
            () =>
              ctx.store.createGoal({
                name,
                color: selectedColor,
                home_sort: goals.length,
                goal_type,
                timer_type,
                period,
                timer_hints,
                pomodoro_secs,
                checklist_id,
                parent_id,
                keep_screen_on,
              }),
            `已创建目标「${name}」`,
          );
          if (ok) ctx.closeSheet();
        }
      });
    },
  );
}

export function openTaskEditorSheet(
  ctx: UiContext,
  opts: { task?: Task; defaultQueue?: TaskQueue; defaultImportant?: boolean } = {},
): void {
  if (!ctx.canWrite()) return;
  const existing = opts.task;
  const isCal = existing?.source.kind === "calendar";
  const snap = ctx.store.getState().snapshot;
  const shortcuts = snap?.shortcuts ?? [];
  const todayIso = snap?.logical_date ?? new Date().toISOString().slice(0, 10);

  const queue = existing?.queue ?? opts.defaultQueue ?? { kind: "today" };
  let queueKindVal: string = queue.kind;
  const folderName = queue.kind === "folder" ? queue.name : "";
  const isImp = existing ? existing.is_important : (opts.defaultImportant ?? true);
  let dueDateVal: string | null = existing?.due_date ?? null;
  let shortcutIdVal = existing?.shortcut_id ?? "";

  const shortcutOptions: SelectOption[] = [
    { value: "", label: "不挂载" },
    ...shortcuts.map((s) => ({
      value: s.id,
      label: s.name,
      sub: s.uri,
    })),
  ];

  ctx.openSheet(
    existing ? "编辑任务" : "新建任务",
    `
      <div class="field">
        <label class="field-label" for="tTitle">任务标题</label>
        <input class="inp" id="tTitle" placeholder="要完成的具体事项..." value="${esc(existing?.title ?? "")}" />
      </div>

      <div class="field">
        <label class="field-label" for="tNotes">备注</label>
        <textarea class="txt" id="tNotes" placeholder="补充细节或链接...">${esc(existing?.notes ?? "")}</textarea>
      </div>

      <div class="set-row set-row--plain">
        <div class="set-label">
          <div style="font-size:13.5px;">重要任务（直接上主页按钮）</div>
          <div class="sec-sub">${isCal ? "关闭后归入「零碎待办」并记住手动覆盖" : "关闭后自动归入「零碎待办」"}</div>
        </div>
        <button type="button" class="sw ${isImp ? "is-on" : ""}" id="tImp" aria-label="重要任务"></button>
      </div>

      ${
        !isCal
          ? `
        <div class="field">
          <span class="field-label">队列</span>
          ${renderGlassSelectButton({ id: "tQueueBtn", options: TASK_QUEUE_OPTIONS, value: queueKindVal, ariaLabel: "队列" })}
        </div>
        <div class="field" id="tFolderBox" style="display:${queueKindVal === "folder" ? "flex" : "none"};">
          <label class="field-label" for="tFolder">文件夹名称</label>
          <input class="inp" id="tFolder" placeholder="如：阅读清单、工作" value="${esc(folderName)}" />
        </div>
      `
          : ""
      }

      <div class="field">
        <span class="field-label">截止日期（可选）</span>
        ${renderGlassDateButton({
          id: "tDueBtn",
          clearId: "tDueClear",
          value: dueDateVal,
          placeholder: "未设置截止日期",
          allowClear: true,
        })}
      </div>

      <div class="field">
        <span class="field-label">挂载快捷方式（可选）</span>
        ${renderGlassSelectButton({ id: "tShortcutBtn", options: shortcutOptions, value: shortcutIdVal, ariaLabel: "挂载快捷方式" })}
      </div>

      ${
        isCal && existing?.importance_override !== null
          ? `<button class="sheet-opt" id="tResetImp" type="button"><span>恢复按日历优先级自动分流</span>${icon("rotateCcw", 15)}</button>`
          : ""
      }

      <div style="display:flex; gap:10px; margin-top:14px;">
        ${
          existing
            ? `<button class="btn-glass btn-glass--danger" id="tDel" type="button">${icon("trash", 15)}<span>${
                isCal ? "忽略" : "删除"
              }</span></button>`
            : ""
        }
        <button class="btn-fill" id="tSave" type="button" style="flex:1;">${existing ? "保存" : "创建任务"}</button>
      </div>
    `,
    (body) => {
      const impBtn = body.querySelector<HTMLButtonElement>("#tImp")!;
      impBtn.addEventListener("click", () => impBtn.classList.toggle("is-on"));

      const qBtn = body.querySelector<HTMLButtonElement>("#tQueueBtn");
      qBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "选择任务队列",
          value: queueKindVal,
          options: TASK_QUEUE_OPTIONS,
          onSelect: (val) => {
            queueKindVal = val;
            updateGlassSelectButton(qBtn, TASK_QUEUE_OPTIONS, val);
            const box = body.querySelector<HTMLElement>("#tFolderBox");
            if (box) box.style.display = val === "folder" ? "flex" : "none";
          },
        });
      });

      const dueBtn = body.querySelector<HTMLButtonElement>("#tDueBtn");
      const dueClearBtn = body.querySelector<HTMLButtonElement>("#tDueClear");
      dueBtn?.addEventListener("click", () => {
        ctx.openDatePicker({
          title: "选择截止日期",
          value: dueDateVal,
          todayIso,
          allowClear: true,
          onSelect: (iso) => {
            dueDateVal = iso;
            updateGlassDateButton(dueBtn, dueClearBtn, iso, "未设置截止日期");
          },
        });
      });
      dueClearBtn?.addEventListener("click", () => {
        dueDateVal = null;
        updateGlassDateButton(dueBtn, dueClearBtn, null, "未设置截止日期");
      });

      const scBtn = body.querySelector<HTMLButtonElement>("#tShortcutBtn");
      scBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "挂载快捷方式",
          value: shortcutIdVal,
          options: shortcutOptions,
          onSelect: (val) => {
            shortcutIdVal = val;
            updateGlassSelectButton(scBtn, shortcutOptions, val);
          },
        });
      });

      body.querySelector("#tResetImp")?.addEventListener("click", async () => {
        if (!existing) return;
        const ok = await ctx.runWrite(
          () => ctx.store.updateTask(existing.id, { clear_importance_override: true }),
          "已恢复按日历优先级分流",
        );
        if (ok) ctx.closeSheet();
      });

      body.querySelector("#tDel")?.addEventListener("click", () => {
        if (!existing) return;
        ctx.openConfirm({
          title: isCal ? "忽略日历任务" : "删除任务",
          message: isCal
            ? `确定忽略来自日历的任务「${existing.title}」吗？后续可在全部任务中恢复。`
            : `确定永久删除任务「${existing.title}」吗？此操作无法撤销。`,
          confirmLabel: isCal ? "确认忽略" : "确认删除",
          onConfirm: async () => {
            const ok = isCal
              ? await ctx.runWrite(() => ctx.store.dismissTask(existing.id, true), "已忽略该任务")
              : await ctx.runWrite(() => ctx.store.deleteTask(existing.id), "任务已删除");
            if (ok) ctx.closeAllSheets();
          },
        });
      });

      body.querySelector("#tSave")?.addEventListener("click", async () => {
        const title = body.querySelector<HTMLInputElement>("#tTitle")!.value.trim();
        if (!title) {
          ctx.toast("请输入任务标题");
          return;
        }
        const notes = body.querySelector<HTMLTextAreaElement>("#tNotes")!.value.trim();
        const is_important = impBtn.classList.contains("is-on");
        const due_date = dueDateVal;
        const shortcut_id = shortcutIdVal || null;

        let nextQueue: TaskQueue = { kind: "today" };
        if (!isCal) {
          if (queueKindVal === "tomorrow") nextQueue = { kind: "tomorrow" };
          else if (queueKindVal === "someday") nextQueue = { kind: "someday" };
          else if (queueKindVal === "folder") {
            const fname = body.querySelector<HTMLInputElement>("#tFolder")!.value.trim() || "未分类";
            nextQueue = { kind: "folder", name: fname };
          }
        }

        if (existing) {
          const ok = await ctx.runWrite(
            () =>
              ctx.store.updateTask(existing.id, {
                title,
                notes,
                is_important,
                due_date,
                shortcut_id,
                ...(isCal ? {} : { queue: nextQueue }),
              }),
            "任务已更新",
          );
          if (ok) ctx.closeSheet();
        } else {
          const ok = await ctx.runWrite(
            () =>
              ctx.store.createTask({
                title,
                notes,
                is_important,
                due_date,
                shortcut_id,
                queue: nextQueue,
              }),
            is_important ? "已添加到今日主页任务" : "已添加到零碎待办",
          );
          if (ok) ctx.closeSheet();
        }
      });
    },
  );
}

export function openChecklistDetailSheet(ctx: UiContext, checklistId: string): void {
  const initialSnap = ctx.store.getState().snapshot;
  const initialView = initialSnap?.checklists.find((c) => c.checklist.id === checklistId);
  if (!initialView) {
    ctx.toast("清单不存在");
    return;
  }

  let newShortcutId = "";
  let newSubChecklistId = "";
  let showExtraAttach = false;

  ctx.openSheet(
    `${initialView.checklist.name}${initialView.checklist.reset_at_day_start ? " · 每日重置" : ""}`,
    `<div id="clItemsSlot"></div>
     <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:12px;">
       <div class="field-row">
         <input class="inp" id="ciNew" placeholder="新增清单条目..." style="flex:1;" />
         <button class="btn-fill btn-fill--sm" id="ciAdd" type="button" data-w="1">添加</button>
       </div>
       <div style="display:flex; justify-content:flex-end;">
         <button class="chip-btn chip-btn--sm" id="ciToggleAttach" type="button">附加子清单 / 快捷方式</button>
       </div>
       <div id="ciAttachPanel" style="display:none; flex-direction:column; gap:8px; padding:10px; border-radius:14px; background:rgba(4,16,17,0.42); border:1px solid var(--border);"></div>
     </div>
     <div id="clFooterSlot"></div>`,
    (body) => {
      const itemsSlot = body.querySelector<HTMLElement>("#clItemsSlot")!;
      const attachPanel = body.querySelector<HTMLElement>("#ciAttachPanel")!;
      const toggleAttachBtn = body.querySelector<HTMLButtonElement>("#ciToggleAttach")!;
      const footerSlot = body.querySelector<HTMLElement>("#clFooterSlot")!;
      const newInput = body.querySelector<HTMLInputElement>("#ciNew")!;

      const renderAttachControls = () => {
        const snap = ctx.store.getState().snapshot;
        const shortcuts = snap?.shortcuts ?? [];
        const otherChecklists = (snap?.checklists ?? []).filter(
          (c) => c.checklist.id !== checklistId,
        );

        const scOptions: SelectOption[] = [
          { value: "", label: "不关联快捷方式" },
          ...shortcuts.map((s) => ({ value: s.id, label: s.name, sub: s.uri })),
        ];
        const subOptions: SelectOption[] = [
          { value: "", label: "不关联子清单" },
          ...otherChecklists.map((c) => ({
            value: c.checklist.id,
            label: c.checklist.name,
            sub: `${c.items.length} 条目`,
          })),
        ];

        attachPanel.style.display = showExtraAttach ? "flex" : "none";
        toggleAttachBtn.classList.toggle("is-on", showExtraAttach || Boolean(newShortcutId || newSubChecklistId));

        attachPanel.innerHTML = `
          <div class="field" style="margin-bottom:0;">
            <span class="field-label">新条目关联快捷方式（可选）</span>
            ${renderGlassSelectButton({ id: "ciScBtn", options: scOptions, value: newShortcutId })}
          </div>
          <div class="field" style="margin-bottom:0;">
            <span class="field-label">新条目关联子清单（可选）</span>
            ${renderGlassSelectButton({ id: "ciSubBtn", options: subOptions, value: newSubChecklistId })}
          </div>
        `;

        const scBtn = attachPanel.querySelector<HTMLButtonElement>("#ciScBtn");
        scBtn?.addEventListener("click", () => {
          ctx.openSelectPicker({
            title: "新条目关联快捷方式",
            value: newShortcutId,
            options: scOptions,
            onSelect: (val) => {
              newShortcutId = val;
              updateGlassSelectButton(scBtn, scOptions, val);
              toggleAttachBtn.classList.toggle("is-on", showExtraAttach || Boolean(newShortcutId || newSubChecklistId));
            },
          });
        });

        const subBtn = attachPanel.querySelector<HTMLButtonElement>("#ciSubBtn");
        subBtn?.addEventListener("click", () => {
          ctx.openSelectPicker({
            title: "新条目关联子清单",
            value: newSubChecklistId,
            options: subOptions,
            onSelect: (val) => {
              newSubChecklistId = val;
              updateGlassSelectButton(subBtn, subOptions, val);
              toggleAttachBtn.classList.toggle("is-on", showExtraAttach || Boolean(newShortcutId || newSubChecklistId));
            },
          });
        });
      };

      const renderDynamic = () => {
        const snap = ctx.store.getState().snapshot;
        const view = snap?.checklists.find((c) => c.checklist.id === checklistId);
        if (!view) {
          ctx.closeSheet();
          return;
        }
        const shortcuts = snap?.shortcuts ?? [];
        const otherChecklists = (snap?.checklists ?? []).filter(
          (c) => c.checklist.id !== checklistId,
        );

        const scrollContainer = body.closest<HTMLElement>(".sheet-scroll");
        const prevScroll = scrollContainer ? scrollContainer.scrollTop : 0;

        itemsSlot.innerHTML = `
          <div class="card-list glass" style="margin-bottom:12px;">
            ${
              view.items.length
                ? view.items
                    .map((it) => {
                      const sc = it.shortcut_id
                        ? shortcuts.find((s) => s.id === it.shortcut_id)
                        : null;
                      const sub = it.sub_checklist_id
                        ? otherChecklists.find((c) => c.checklist.id === it.sub_checklist_id)
                        : null;
                      return `
                        <div class="task-row">
                          <button class="chk ${it.checked ? "is-done" : ""}" data-ci="${esc(it.id)}" type="button" data-w="1" aria-label="${it.checked ? "取消勾选" : "勾选完成"}">${
                            it.checked ? icon("check", 13, 2.4) : ""
                          }</button>
                          <div class="task-body" style="cursor:default;">
                            <div class="task-name ${it.checked ? "is-done" : ""}"><span class="task-name-text">${esc(it.title)}</span></div>
                            ${
                              sc || sub
                                ? `<div class="task-sub">
                                    ${sub ? `<button class="chip-btn chip-btn--sm" data-sub="${esc(sub.checklist.id)}" type="button">${icon("checkSquare", 12)}<span>${esc(sub.checklist.name)}</span></button>` : ""}
                                    ${sc ? `<button class="chip-btn chip-btn--sm is-on" data-uri="${esc(sc.uri)}" type="button">${icon("externalLink", 12)}<span>${esc(sc.name)}</span></button>` : ""}
                                  </div>`
                                : ""
                            }
                          </div>
                          <button class="tile-more" data-cdel="${esc(it.id)}" type="button" data-w="1" aria-label="删除条目">${icon("x", 15)}</button>
                        </div>
                      `;
                    })
                    .join("")
                : `<div class="empty-row">清单暂无条目</div>`
            }
          </div>
        `;

        footerSlot.innerHTML = `
          <div style="display:flex; gap:8px;">
            <button class="chip-btn ${view.checklist.reset_at_day_start ? "is-on" : ""}" id="clReset" type="button" data-w="1" style="flex:1;">每日重置：${
              view.checklist.reset_at_day_start ? "开" : "关"
            }</button>
            <button class="chip-btn ${view.checklist.on_home ? "is-on" : ""}" id="clHome" type="button" data-w="1" style="flex:1;">主页快捷：${
              view.checklist.on_home ? "开" : "关"
            }</button>
            <button class="chip-btn chip-btn--danger" id="clDel" type="button" data-w="1" aria-label="删除清单">${icon("trash", 14)}<span>删除</span></button>
          </div>
        `;

        itemsSlot.querySelectorAll<HTMLButtonElement>("[data-ci]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const item = view.items.find((i) => i.id === btn.dataset.ci);
            if (!item) return;
            const ok = await ctx.runWrite(() => ctx.store.toggleChecklistItem(item.id, !item.checked));
            if (ok) renderDynamic();
          });
        });

        itemsSlot.querySelectorAll<HTMLButtonElement>("[data-cdel]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const id = btn.dataset.cdel!;
            const ok = await ctx.runWrite(() => ctx.store.deleteChecklistItem(id), "已删除条目");
            if (ok) renderDynamic();
          });
        });

        itemsSlot.querySelectorAll<HTMLButtonElement>("[data-sub]").forEach((btn) => {
          btn.addEventListener("click", () => openChecklistDetailSheet(ctx, btn.dataset.sub!));
        });

        itemsSlot.querySelectorAll<HTMLButtonElement>("[data-uri]").forEach((btn) => {
          btn.addEventListener("click", () => void openExternalUri(btn.dataset.uri!));
        });

        footerSlot.querySelector("#clReset")?.addEventListener("click", async () => {
          const ok = await ctx.runWrite(
            () =>
              ctx.store.updateChecklist(checklistId, {
                reset_at_day_start: !view.checklist.reset_at_day_start,
              }),
            "已更新重置规则",
          );
          if (ok) renderDynamic();
        });

        footerSlot.querySelector("#clHome")?.addEventListener("click", async () => {
          const ok = await ctx.runWrite(
            () => ctx.store.updateChecklist(checklistId, { on_home: !view.checklist.on_home }),
            "已更新主页显示",
          );
          if (ok) renderDynamic();
        });

        footerSlot.querySelector("#clDel")?.addEventListener("click", () => {
          ctx.openConfirm({
            title: "删除清单",
            message: `确定删除清单「${view.checklist.name}」及其全部 ${view.items.length} 个条目吗？`,
            confirmLabel: "删除清单",
            onConfirm: async () => {
              const ok = await ctx.runWrite(
                () => ctx.store.deleteChecklist(checklistId),
                "清单已删除",
              );
              if (ok) ctx.closeAllSheets();
            },
          });
        });

        if (scrollContainer) {
          scrollContainer.scrollTop = prevScroll;
        }
      };

      toggleAttachBtn.addEventListener("click", () => {
        showExtraAttach = !showExtraAttach;
        renderAttachControls();
      });

      const addNow = async () => {
        const title = newInput.value.trim();
        if (!title) return;
        const currentView = ctx.store
          .getState()
          .snapshot?.checklists.find((c) => c.checklist.id === checklistId);
        const ok = await ctx.runWrite(() =>
          ctx.store.createChecklistItem(checklistId, {
            title,
            sort_order: currentView ? currentView.items.length : 0,
            shortcut_id: newShortcutId || null,
            sub_checklist_id: newSubChecklistId || null,
          }),
        );
        if (ok) {
          newInput.value = "";
          newShortcutId = "";
          newSubChecklistId = "";
          showExtraAttach = false;
          renderAttachControls();
          renderDynamic();
        }
      };

      body.querySelector("#ciAdd")?.addEventListener("click", () => void addNow());
      newInput.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Enter") void addNow();
      });

      renderAttachControls();
      renderDynamic();
    },
  );
}

export function openRepeatingEditorSheet(ctx: UiContext, existing?: Repeating): void {
  if (!ctx.canWrite()) return;
  const snap = ctx.store.getState().snapshot;
  const todayIso = snap?.logical_date ?? new Date().toISOString().slice(0, 10);

  let ruleKindVal: string = existing?.rule.kind ?? "days_of_week";
  const intervalDays = existing?.rule.kind === "every_n_days" ? existing.rule.interval_days : 3;
  let anchorDateVal = existing?.rule.kind === "every_n_days" ? existing.rule.anchor_date : todayIso;
  const selectedDays = new Set<Weekday>(
    existing?.rule.kind === "days_of_week" ? existing.rule.days : ["mon", "wed", "fri"],
  );
  const monthDaysStr =
    existing?.rule.kind === "days_of_month" ? existing.rule.days.join(", ") : "1, 15";
  const yearDatesStr =
    existing?.rule.kind === "days_of_year"
      ? existing.rule.dates.map((d) => `${d.month}-${d.day}`).join(", ")
      : "1-1";

  ctx.openSheet(
    existing ? "编辑重复任务" : "新建重复任务",
    `
      <div class="field">
        <label class="field-label" for="rTitle">任务标题</label>
        <input class="inp" id="rTitle" placeholder="如：数据库冷备演练" value="${esc(existing?.title ?? "")}" />
      </div>

      <div class="field">
        <span class="field-label">重复规则</span>
        ${renderGlassSelectButton({ id: "rKindBtn", options: REPEATING_KIND_OPTIONS, value: ruleKindVal, ariaLabel: "重复规则" })}
      </div>

      <div class="field" id="rDowBox" style="display:${ruleKindVal === "days_of_week" ? "flex" : "none"};">
        <span class="field-label">选择星期</span>
        <div class="pill-pick">
          ${ALL_WEEKDAYS.map(
            (wd) =>
              `<button type="button" class="chip-btn chip-btn--sm ${selectedDays.has(wd) ? "is-on" : ""}" data-rwd="${wd}">周${WEEKDAY_LABELS[wd]}</button>`,
          ).join("")}
        </div>
      </div>

      <div class="field" id="rEveryBox" style="display:${ruleKindVal === "every_n_days" ? "flex" : "none"};">
        <span class="field-label">每隔天数 & 起始锚点日</span>
        <div class="field-row">
          <input class="inp" id="rEveryN" type="number" inputmode="numeric" min="1" value="${intervalDays}" style="width:88px; flex-shrink:0;" />
          <div style="flex:1; min-width:0;">
            ${renderGlassDateButton({ id: "rAnchorBtn", value: anchorDateVal, placeholder: "起始日期", allowClear: false })}
          </div>
        </div>
      </div>

      <div class="field" id="rDomBox" style="display:${ruleKindVal === "days_of_month" ? "flex" : "none"};">
        <label class="field-label" for="rDom">每月日期（1-31，逗号分隔）</label>
        <input class="inp" id="rDom" value="${esc(monthDaysStr)}" />
      </div>

      <div class="field" id="rDoyBox" style="display:${ruleKindVal === "days_of_year" ? "flex" : "none"};">
        <label class="field-label" for="rDoy">每年月-日（如 1-1, 10-1）</label>
        <input class="inp" id="rDoy" value="${esc(yearDatesStr)}" />
      </div>

      <div class="set-row set-row--plain">
        <div class="set-label">
          <div style="font-size:13.5px;">命中后作为主页重要任务</div>
          <div class="sec-sub">关闭则自动进入「零碎待办」</div>
        </div>
        <button type="button" class="sw ${existing?.is_important ? "is-on" : ""}" id="rImp" aria-label="作为主页重要任务"></button>
      </div>

      <div style="display:flex; gap:10px; margin-top:14px;">
        ${
          existing
            ? `<button class="btn-glass btn-glass--danger" id="rDel" type="button">${icon("trash", 15)}<span>删除</span></button>`
            : ""
        }
        <button class="btn-fill" id="rSave" type="button" style="flex:1;">${existing ? "保存" : "创建"}</button>
      </div>
    `,
    (body) => {
      const rKindBtn = body.querySelector<HTMLButtonElement>("#rKindBtn");
      rKindBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "重复规则",
          value: ruleKindVal,
          options: REPEATING_KIND_OPTIONS,
          onSelect: (val) => {
            ruleKindVal = val;
            updateGlassSelectButton(rKindBtn, REPEATING_KIND_OPTIONS, val);
            (body.querySelector("#rDowBox") as HTMLElement).style.display =
              val === "days_of_week" ? "flex" : "none";
            (body.querySelector("#rEveryBox") as HTMLElement).style.display =
              val === "every_n_days" ? "flex" : "none";
            (body.querySelector("#rDomBox") as HTMLElement).style.display =
              val === "days_of_month" ? "flex" : "none";
            (body.querySelector("#rDoyBox") as HTMLElement).style.display =
              val === "days_of_year" ? "flex" : "none";
          },
        });
      });

      const rAnchorBtn = body.querySelector<HTMLButtonElement>("#rAnchorBtn");
      rAnchorBtn?.addEventListener("click", () => {
        ctx.openDatePicker({
          title: "选择起始锚点日",
          value: anchorDateVal,
          todayIso,
          allowClear: false,
          onSelect: (iso) => {
            if (!iso) return;
            anchorDateVal = iso;
            updateGlassDateButton(rAnchorBtn, null, iso, "起始日期");
          },
        });
      });

      body.querySelectorAll<HTMLButtonElement>("[data-rwd]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const wd = btn.dataset.rwd as Weekday;
          if (selectedDays.has(wd)) {
            if (selectedDays.size > 1) selectedDays.delete(wd);
          } else {
            selectedDays.add(wd);
          }
          btn.classList.toggle("is-on", selectedDays.has(wd));
        });
      });

      const impBtn = body.querySelector<HTMLButtonElement>("#rImp")!;
      impBtn.addEventListener("click", () => impBtn.classList.toggle("is-on"));

      body.querySelector("#rDel")?.addEventListener("click", () => {
        if (!existing) return;
        ctx.openConfirm({
          title: "删除重复任务",
          message: `确定删除重复规则「${existing.title}」吗？后续不再自动生成该任务。`,
          confirmLabel: "删除规则",
          onConfirm: async () => {
            const ok = await ctx.runWrite(
              () => ctx.store.deleteRepeating(existing.id),
              "已删除重复任务",
            );
            if (ok) ctx.closeAllSheets();
          },
        });
      });

      body.querySelector("#rSave")?.addEventListener("click", async () => {
        const title = body.querySelector<HTMLInputElement>("#rTitle")!.value.trim();
        if (!title) {
          ctx.toast("请输入任务标题");
          return;
        }
        let rule: RepeatingRule;
        if (ruleKindVal === "every_n_days") {
          const n = Math.max(1, Number(body.querySelector<HTMLInputElement>("#rEveryN")!.value) || 1);
          rule = { kind: "every_n_days", interval_days: n, anchor_date: anchorDateVal || todayIso };
        } else if (ruleKindVal === "days_of_month") {
          const days = body
            .querySelector<HTMLInputElement>("#rDom")!
            .value.split(/[,，\s]+/)
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isInteger(n) && n >= 1 && n <= 31);
          if (!days.length) {
            ctx.toast("请输入有效的每月日期（1-31）");
            return;
          }
          rule = { kind: "days_of_month", days };
        } else if (ruleKindVal === "days_of_year") {
          const dates = body
            .querySelector<HTMLInputElement>("#rDoy")!
            .value.split(/[,，\s]+/)
            .map((s) => {
              const [m, d] = s.split(/[-/]/).map(Number);
              return { month: m, day: d };
            })
            .filter((x) => x.month >= 1 && x.month <= 12 && x.day >= 1 && x.day <= 31);
          if (!dates.length) {
            ctx.toast("请输入有效的月-日，如 1-1");
            return;
          }
          rule = { kind: "days_of_year", dates };
        } else {
          rule = { kind: "days_of_week", days: ALL_WEEKDAYS.filter((d) => selectedDays.has(d)) };
        }

        const is_important = impBtn.classList.contains("is-on");
        if (existing) {
          const ok = await ctx.runWrite(
            () => ctx.store.updateRepeating(existing.id, { title, rule, is_important }),
            "已更新重复任务",
          );
          if (ok) ctx.closeSheet();
        } else {
          const ok = await ctx.runWrite(
            () => ctx.store.createRepeating({ title, rule, is_important, enabled: true }),
            "已新建重复任务",
          );
          if (ok) ctx.closeSheet();
        }
      });
    },
  );
}

export function openNoteEditorSheet(ctx: UiContext, existing?: Note): void {
  if (!ctx.canWrite()) return;
  const folders = ctx.store.getState().snapshot?.note_folders ?? [];
  let folderIdVal = existing?.folder_id ?? "";

  const folderOptions: SelectOption[] = [
    { value: "", label: "无目录" },
    ...folders.map((f) => ({
      value: f.id,
      label: f.name,
      sub: f.on_home ? "已固定在主页快捷栏" : undefined,
    })),
  ];

  ctx.openSheet(
    existing ? "编辑笔记" : "新建笔记",
    `
      <div class="field">
        <label class="field-label" for="nTitle">标题</label>
        <input class="inp" id="nTitle" placeholder="笔记标题" value="${esc(existing?.title ?? "")}" />
      </div>
      <div class="field">
        <span class="field-label">目录（可选）</span>
        ${renderGlassSelectButton({ id: "nFolderBtn", options: folderOptions, value: folderIdVal, ariaLabel: "笔记目录" })}
      </div>
      <div class="field">
        <label class="field-label" for="nBody">内容</label>
        <textarea class="txt" id="nBody" style="min-height:136px;" placeholder="记录此刻想法...">${esc(existing?.content ?? "")}</textarea>
      </div>
      <div class="set-row set-row--plain">
        <span class="set-label">置顶笔记</span>
        <button type="button" class="sw ${existing?.pinned ? "is-on" : ""}" id="nPin" aria-label="置顶笔记"></button>
      </div>
      <div style="display:flex; gap:10px; margin-top:14px;">
        ${
          existing
            ? `<button class="btn-glass btn-glass--danger" id="nDel" type="button">${icon("trash", 15)}<span>删除</span></button>`
            : ""
        }
        <button class="btn-fill" id="nSave" type="button" style="flex:1;">保存</button>
      </div>
    `,
    (body) => {
      const folderBtn = body.querySelector<HTMLButtonElement>("#nFolderBtn");
      folderBtn?.addEventListener("click", () => {
        ctx.openSelectPicker({
          title: "选择笔记目录",
          value: folderIdVal,
          options: folderOptions,
          onSelect: (val) => {
            folderIdVal = val;
            updateGlassSelectButton(folderBtn, folderOptions, val);
          },
        });
      });

      const pinBtn = body.querySelector<HTMLButtonElement>("#nPin")!;
      pinBtn.addEventListener("click", () => pinBtn.classList.toggle("is-on"));

      body.querySelector("#nDel")?.addEventListener("click", () => {
        if (!existing) return;
        ctx.openConfirm({
          title: "删除笔记",
          message: `确定永久删除笔记「${existing.title}」吗？此操作无法撤销。`,
          confirmLabel: "删除笔记",
          onConfirm: async () => {
            const ok = await ctx.runWrite(() => ctx.store.deleteNote(existing.id), "笔记已删除");
            if (ok) ctx.closeAllSheets();
          },
        });
      });

      body.querySelector("#nSave")?.addEventListener("click", async () => {
        const title = body.querySelector<HTMLInputElement>("#nTitle")!.value.trim();
        if (!title) {
          ctx.toast("请输入标题");
          return;
        }
        const content = body.querySelector<HTMLTextAreaElement>("#nBody")!.value;
        const folder_id = folderIdVal || null;
        const pinned = pinBtn.classList.contains("is-on");

        if (existing) {
          const ok = await ctx.runWrite(
            () => ctx.store.updateNote(existing.id, { title, content, folder_id, pinned }),
            "笔记已保存",
          );
          if (ok) ctx.closeSheet();
        } else {
          const ok = await ctx.runWrite(
            () => ctx.store.createNote({ title, content, folder_id, pinned }),
            "笔记已创建",
          );
          if (ok) ctx.closeSheet();
        }
      });
    },
  );
}

export function openNoteFolderEditorSheet(ctx: UiContext, existing?: NoteFolder): void {
  if (!ctx.canWrite()) return;
  ctx.openSheet(
    existing ? "编辑笔记目录" : "新建笔记目录",
    `
      <div class="field">
        <label class="field-label" for="nfName">目录名称</label>
        <input class="inp" id="nfName" placeholder="如：灵感、咖啡、周报" value="${esc(existing?.name ?? "")}" />
      </div>
      <div class="set-row set-row--plain">
        <span class="set-label">显示在主页快捷栏</span>
        <button type="button" class="sw ${existing?.on_home ? "is-on" : ""}" id="nfHome" aria-label="显示在主页快捷栏"></button>
      </div>
      <div style="display:flex; gap:10px; margin-top:14px;">
        ${
          existing
            ? `<button class="btn-glass btn-glass--danger" id="nfDel" type="button">${icon("trash", 15)}<span>删除</span></button>`
            : ""
        }
        <button class="btn-fill" id="nfSave" type="button" style="flex:1;">${existing ? "保存目录" : "创建目录"}</button>
      </div>
    `,
    (body) => {
      const hBtn = body.querySelector<HTMLButtonElement>("#nfHome")!;
      hBtn.addEventListener("click", () => hBtn.classList.toggle("is-on"));

      body.querySelector("#nfDel")?.addEventListener("click", () => {
        if (!existing) return;
        ctx.openConfirm({
          title: "删除笔记目录",
          message: `确定删除目录「${existing.name}」吗？目录下的笔记会被保留并移至无目录。`,
          confirmLabel: "删除目录",
          onConfirm: async () => {
            const ok = await ctx.runWrite(
              () => ctx.store.deleteNoteFolder(existing.id),
              "已删除笔记目录",
            );
            if (ok) ctx.closeAllSheets();
          },
        });
      });

      body.querySelector("#nfSave")?.addEventListener("click", async () => {
        const name = body.querySelector<HTMLInputElement>("#nfName")!.value.trim();
        if (!name) {
          ctx.toast("请输入目录名称");
          return;
        }
        const on_home = hBtn.classList.contains("is-on");
        if (existing) {
          const ok = await ctx.runWrite(
            () => ctx.store.updateNoteFolder(existing.id, { name, on_home }),
            "已更新笔记目录",
          );
          if (ok) ctx.closeSheet();
        } else {
          const ok = await ctx.runWrite(
            () => ctx.store.createNoteFolder({ name, on_home }),
            "已新建笔记目录",
          );
          if (ok) ctx.closeSheet();
        }
      });
    },
  );
}

export function openShortcutEditorSheet(ctx: UiContext, existing?: Shortcut): void {
  if (!ctx.canWrite()) return;
  let color = existing?.color || PALETTE[0].hex;
  ctx.openSheet(
    existing ? "编辑快捷方式" : "新建快捷方式",
    `
      <div class="field">
        <label class="field-label" for="scName">名称</label>
        <input class="inp" id="scName" placeholder="如：Obsidian、日历、歌单" value="${esc(existing?.name ?? "")}" />
      </div>
      <div class="field">
        <label class="field-label" for="scUri">应用 URI 或网址</label>
        <input class="inp" id="scUri" type="url" inputmode="url" placeholder="https://... 或 obsidian://..." value="${esc(existing?.uri ?? "")}" />
      </div>
      <div class="field">
        <span class="field-label">标记色</span>
        <div class="swatch-row">
          ${PALETTE.map(
            (c) =>
              `<button type="button" class="swatch ${c.hex.toLowerCase() === color.toLowerCase() ? "is-sel" : ""}" data-scol="${c.hex}" style="background:${c.hex};" aria-label="${c.name}"></button>`,
          ).join("")}
        </div>
      </div>
      <div class="set-row set-row--plain">
        <span class="set-label">显示在主页快捷栏</span>
        <button type="button" class="sw ${existing?.on_home ? "is-on" : ""}" id="scHome" aria-label="显示在主页快捷栏"></button>
      </div>
      <div style="display:flex; gap:10px; margin-top:14px;">
        ${
          existing
            ? `<button class="btn-glass btn-glass--danger" id="scDel" type="button">${icon("trash", 15)}<span>删除</span></button>`
            : ""
        }
        <button class="btn-fill" id="scSave" type="button" style="flex:1;">保存</button>
      </div>
    `,
    (body) => {
      body.querySelectorAll<HTMLButtonElement>("[data-scol]").forEach((btn) => {
        btn.addEventListener("click", () => {
          color = btn.dataset.scol || color;
          body.querySelectorAll("[data-scol]").forEach((b) => b.classList.toggle("is-sel", b === btn));
        });
      });
      const homeBtn = body.querySelector<HTMLButtonElement>("#scHome")!;
      homeBtn.addEventListener("click", () => homeBtn.classList.toggle("is-on"));

      body.querySelector("#scDel")?.addEventListener("click", () => {
        if (!existing) return;
        ctx.openConfirm({
          title: "删除快捷方式",
          message: `确定删除快捷方式「${existing.name}」吗？`,
          confirmLabel: "删除快捷方式",
          onConfirm: async () => {
            const ok = await ctx.runWrite(
              () => ctx.store.deleteShortcut(existing.id),
              "已删除快捷方式",
            );
            if (ok) ctx.closeAllSheets();
          },
        });
      });

      body.querySelector("#scSave")?.addEventListener("click", async () => {
        const name = body.querySelector<HTMLInputElement>("#scName")!.value.trim();
        const uri = body.querySelector<HTMLInputElement>("#scUri")!.value.trim();
        if (!name || !uri) {
          ctx.toast("请填写名称和 URI");
          return;
        }
        const on_home = homeBtn.classList.contains("is-on");
        if (existing) {
          const ok = await ctx.runWrite(
            () => ctx.store.updateShortcut(existing.id, { name, uri, color, on_home }),
            "快捷方式已更新",
          );
          if (ok) ctx.closeSheet();
        } else {
          const ok = await ctx.runWrite(
            () => ctx.store.createShortcut({ name, uri, color, on_home }),
            "已添加快捷方式",
          );
          if (ok) ctx.closeSheet();
        }
      });
    },
  );
}
