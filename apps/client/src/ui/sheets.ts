import { openExternalUri } from "../platform/config";
import type {
  Goal,
  GoalType,
  Note,
  Period,
  Repeating,
  RepeatingRule,
  Shortcut,
  Task,
  TaskQueue,
  TimerType,
  Weekday,
} from "../types/inpace";
import type { UiContext } from "./context";
import { ALL_WEEKDAYS, PALETTE, WEEKDAY_LABELS, esc, resolveGoalColor } from "./format";

export function openGoalEditorSheet(ctx: UiContext, existing?: Goal): void {
  if (!ctx.canWrite()) return;
  const snap = ctx.store.getState().snapshot;
  const goals = snap?.goals.map((g) => g.goal) ?? [];
  const checklists = snap?.checklists ?? [];

  let selectedColor = resolveGoalColor(existing?.color, goals.length);
  const goalTypeKind = existing?.goal_type?.kind ?? "none";
  const goalTimerMins =
    existing?.goal_type?.kind === "timer" ? Math.round(existing.goal_type.seconds / 60) : 60;
  const goalCount = existing?.goal_type?.kind === "counter" ? existing.goal_type.count : 1;

  const timerKind = existing?.timer_type.kind ?? "fixed_timer";
  const fixedMins =
    existing?.timer_type.kind === "fixed_timer"
      ? Math.round(existing.timer_type.seconds / 60)
      : 25;
  const daytimeVal =
    existing?.timer_type.kind === "daytime"
      ? `${String(Math.floor(existing.timer_type.seconds_of_day / 3600)).padStart(2, "0")}:${String(
          Math.floor((existing.timer_type.seconds_of_day % 3600) / 60),
        ).padStart(2, "0")}`
      : "22:00";

  const periodKind = existing?.period.kind ?? "days_of_week";
  const selectedDays = new Set<Weekday>(
    existing?.period.kind === "days_of_week" ? existing.period.days : ALL_WEEKDAYS,
  );
  const hintsStr = existing?.timer_hints?.length
    ? existing.timer_hints.map((s) => Math.round(s / 60)).join(", ")
    : "15, 25, 45, 60";
  const pomodoroMins = existing?.pomodoro_secs ? Math.round(existing.pomodoro_secs / 60) : "";

  const parentOptions = goals
    .filter((g) => g.id !== existing?.id)
    .map(
      (g) =>
        `<option value="${esc(g.id)}" ${existing?.parent_id === g.id ? "selected" : ""}>${esc(g.name)}</option>`,
    )
    .join("");

  const checklistOptions = checklists
    .map(
      (c) =>
        `<option value="${esc(c.checklist.id)}" ${
          existing?.checklist_id === c.checklist.id ? "selected" : ""
        }>${esc(c.checklist.name)}</option>`,
    )
    .join("");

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
              `<button type="button" class="swatch ${c.hex.toLowerCase() === selectedColor.toLowerCase() ? "is-sel" : ""}" data-col="${c.hex}" style="background:${c.hex};" title="${c.name}"></button>`,
          ).join("")}
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="gType">目标判定方式</label>
        <select class="sel" id="gType">
          <option value="none" ${goalTypeKind === "none" ? "selected" : ""}>无目标（常显已完成）</option>
          <option value="timer" ${goalTypeKind === "timer" ? "selected" : ""}>累计时长达标</option>
          <option value="counter" ${goalTypeKind === "counter" ? "selected" : ""}>当日启动次数达标</option>
          <option value="checklist" ${goalTypeKind === "checklist" ? "selected" : ""}>关联清单全部勾选</option>
        </select>
      </div>

      <div class="field" id="gTypeTimerBox" style="display:${goalTypeKind === "timer" ? "flex" : "none"};">
        <label class="field-label" for="gTypeMins">目标时长（分钟）</label>
        <input class="inp" id="gTypeMins" type="number" min="1" value="${goalTimerMins}" />
      </div>

      <div class="field" id="gTypeCountBox" style="display:${goalTypeKind === "counter" ? "flex" : "none"};">
        <label class="field-label" for="gTypeCnt">目标次数（1 次即点开即完成）</label>
        <input class="inp" id="gTypeCnt" type="number" min="1" value="${goalCount}" />
      </div>

      <div class="field">
        <label class="field-label" for="gTimerType">默认计时策略</label>
        <select class="sel" id="gTimerType">
          <option value="fixed_timer" ${timerKind === "fixed_timer" ? "selected" : ""}>固定倒计时 (FixedTimer)</option>
          <option value="rest_of_goal" ${timerKind === "rest_of_goal" ? "selected" : ""}>剩余目标倒计时 (RestOfGoal)</option>
          <option value="timer_picker" ${timerKind === "timer_picker" ? "selected" : ""}>每次选择时长 (TimerPicker)</option>
          <option value="stopwatch_zero" ${timerKind === "stopwatch_zero" ? "selected" : ""}>从零正计时 (StopwatchZero)</option>
          <option value="stopwatch_daily" ${timerKind === "stopwatch_daily" ? "selected" : ""}>当日累计正计时 (StopwatchDaily)</option>
          <option value="daytime" ${timerKind === "daytime" ? "selected" : ""}>倒计时到指定时刻 (Daytime)</option>
        </select>
      </div>

      <div class="field" id="gFixedBox" style="display:${timerKind === "fixed_timer" ? "flex" : "none"};">
        <label class="field-label" for="gFixedMins">倒计时时长（分钟）</label>
        <input class="inp" id="gFixedMins" type="number" min="1" value="${fixedMins}" />
      </div>

      <div class="field" id="gHintsBox" style="display:${timerKind === "timer_picker" ? "flex" : "none"};">
        <label class="field-label" for="gHints">快捷时长选项（分钟，逗号分隔）</label>
        <input class="inp" id="gHints" value="${esc(hintsStr)}" />
      </div>

      <div class="field" id="gDaytimeBox" style="display:${timerKind === "daytime" ? "flex" : "none"};">
        <label class="field-label" for="gDaytime">截止时刻 (HH:MM)</label>
        <input class="inp" id="gDaytime" type="time" value="${esc(daytimeVal)}" />
      </div>

      <div class="field">
        <label class="field-label" for="gPeriod">目标周期</label>
        <select class="sel" id="gPeriod">
          <option value="days_of_week" ${periodKind === "days_of_week" ? "selected" : ""}>按星期重复</option>
          <option value="weekly" ${periodKind === "weekly" ? "selected" : ""}>按周累计 (Weekly)</option>
        </select>
      </div>

      <div class="field" id="gDaysBox" style="display:${periodKind === "days_of_week" ? "flex" : "none"};">
        <span class="field-label">生效星期</span>
        <div class="pill-pick" id="gDays">
          ${ALL_WEEKDAYS.map(
            (wd) =>
              `<button type="button" class="chip-btn ${selectedDays.has(wd) ? "is-on" : ""}" data-wd="${wd}">周${WEEKDAY_LABELS[wd]}</button>`,
          ).join("")}
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="gPomo">专属休息时长（分钟，留空用全局默认）</label>
        <input class="inp" id="gPomo" type="number" min="1" placeholder="如：5" value="${esc(pomodoroMins)}" />
      </div>

      <div class="field">
        <label class="field-label" for="gChecklist">关联清单（可选）</label>
        <select class="sel" id="gChecklist">
          <option value="">不关联</option>
          ${checklistOptions}
        </select>
      </div>

      <div class="field">
        <label class="field-label" for="gParent">父级目标（可选，支持子目标汇总）</label>
        <select class="sel" id="gParent">
          <option value="">无父级</option>
          ${parentOptions}
        </select>
      </div>

      <div class="set-row" style="padding:10px 2px; border:none;">
        <span>计时期间保持屏幕常亮</span>
        <button type="button" class="sw ${existing?.keep_screen_on ? "is-on" : ""}" id="gKeepOn"></button>
      </div>
      ${
        existing
          ? `
        <div class="set-row" style="padding:10px 2px; border:none;">
          <span>在主页隐藏该目标</span>
          <button type="button" class="sw ${existing.hidden ? "is-on" : ""}" id="gHidden"></button>
        </div>
      `
          : ""
      }

      <div style="display:flex; gap:8px; margin-top:12px;">
        ${
          existing
            ? `<button class="btn-glass" id="gDel" type="button" style="color:#ffd2d2; border-color:var(--rose-border);">删除</button>`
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

      const gType = body.querySelector<HTMLSelectElement>("#gType")!;
      gType.addEventListener("change", () => {
        (body.querySelector("#gTypeTimerBox") as HTMLElement).style.display =
          gType.value === "timer" ? "flex" : "none";
        (body.querySelector("#gTypeCountBox") as HTMLElement).style.display =
          gType.value === "counter" ? "flex" : "none";
      });

      const gTimerType = body.querySelector<HTMLSelectElement>("#gTimerType")!;
      gTimerType.addEventListener("change", () => {
        (body.querySelector("#gFixedBox") as HTMLElement).style.display =
          gTimerType.value === "fixed_timer" ? "flex" : "none";
        (body.querySelector("#gHintsBox") as HTMLElement).style.display =
          gTimerType.value === "timer_picker" ? "flex" : "none";
        (body.querySelector("#gDaytimeBox") as HTMLElement).style.display =
          gTimerType.value === "daytime" ? "flex" : "none";
      });

      const gPeriod = body.querySelector<HTMLSelectElement>("#gPeriod")!;
      gPeriod.addEventListener("change", () => {
        (body.querySelector("#gDaysBox") as HTMLElement).style.display =
          gPeriod.value === "days_of_week" ? "flex" : "none";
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

      body.querySelector("#gDel")?.addEventListener("click", async () => {
        if (!existing) return;
        const ok = await ctx.runWrite(() => ctx.store.deleteGoal(existing.id), "目标已删除");
        if (ok) ctx.closeSheet();
      });

      body.querySelector("#gSave")?.addEventListener("click", async () => {
        const name = body.querySelector<HTMLInputElement>("#gName")!.value.trim();
        if (!name) {
          ctx.toast("请输入目标名称");
          return;
        }

        let goal_type: GoalType | null = null;
        if (gType.value === "timer") {
          const mins = Math.max(1, Number(body.querySelector<HTMLInputElement>("#gTypeMins")!.value) || 60);
          goal_type = { kind: "timer", seconds: mins * 60 };
        } else if (gType.value === "counter") {
          const cnt = Math.max(1, Number(body.querySelector<HTMLInputElement>("#gTypeCnt")!.value) || 1);
          goal_type = { kind: "counter", count: cnt };
        } else if (gType.value === "checklist") {
          goal_type = { kind: "checklist" };
        }

        let timer_type: TimerType = { kind: "stopwatch_zero" };
        if (gTimerType.value === "fixed_timer") {
          const mins = Math.max(1, Number(body.querySelector<HTMLInputElement>("#gFixedMins")!.value) || 25);
          timer_type = { kind: "fixed_timer", seconds: mins * 60 };
        } else if (gTimerType.value === "rest_of_goal") {
          timer_type = { kind: "rest_of_goal" };
        } else if (gTimerType.value === "timer_picker") {
          timer_type = { kind: "timer_picker" };
        } else if (gTimerType.value === "stopwatch_daily") {
          timer_type = { kind: "stopwatch_daily" };
        } else if (gTimerType.value === "daytime") {
          const [hh, mm] = (body.querySelector<HTMLInputElement>("#gDaytime")!.value || "22:00")
            .split(":")
            .map(Number);
          timer_type = { kind: "daytime", seconds_of_day: ((hh || 0) * 3600 + (mm || 0) * 60) % 86400 };
        }

        const period: Period =
          gPeriod.value === "weekly"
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
        const checklist_id = body.querySelector<HTMLSelectElement>("#gChecklist")!.value || null;
        const parent_id = body.querySelector<HTMLSelectElement>("#gParent")!.value || null;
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

  const queue = existing?.queue ?? opts.defaultQueue ?? { kind: "today" };
  const qKind = queue.kind;
  const folderName = queue.kind === "folder" ? queue.name : "";
  const isImp = existing ? existing.is_important : (opts.defaultImportant ?? true);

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

      <div class="set-row" style="padding:8px 2px; border:none;">
        <div>
          <div style="font-size:13.5px;">重要任务（直接上主页按钮）</div>
          <div class="sec-sub">${isCal ? "关闭后归入「零碎待办」并记住手动覆盖" : "关闭后自动归入「零碎待办」"}</div>
        </div>
        <button type="button" class="sw ${isImp ? "is-on" : ""}" id="tImp"></button>
      </div>

      ${
        !isCal
          ? `
        <div class="field">
          <label class="field-label" for="tQueue">队列</label>
          <select class="sel" id="tQueue">
            <option value="today" ${qKind === "today" ? "selected" : ""}>今天 (TODAY)</option>
            <option value="tomorrow" ${qKind === "tomorrow" ? "selected" : ""}>明天 (TOMORROW)</option>
            <option value="someday" ${qKind === "someday" ? "selected" : ""}>将来 (SOMEDAY)</option>
            <option value="folder" ${qKind === "folder" ? "selected" : ""}>自定义文件夹</option>
          </select>
        </div>
        <div class="field" id="tFolderBox" style="display:${qKind === "folder" ? "flex" : "none"};">
          <label class="field-label" for="tFolder">文件夹名称</label>
          <input class="inp" id="tFolder" placeholder="如：阅读清单、工作" value="${esc(folderName)}" />
        </div>
      `
          : ""
      }

      <div class="field">
        <label class="field-label" for="tDue">截止日期（可选）</label>
        <input class="inp" id="tDue" type="date" value="${esc(existing?.due_date ?? "")}" />
      </div>

      <div class="field">
        <label class="field-label" for="tShortcut">挂载快捷方式（可选）</label>
        <select class="sel" id="tShortcut">
          <option value="">不挂载</option>
          ${shortcuts
            .map(
              (s) =>
                `<option value="${esc(s.id)}" ${existing?.shortcut_id === s.id ? "selected" : ""}>${esc(s.name)}</option>`,
            )
            .join("")}
        </select>
      </div>

      ${
        isCal && existing?.importance_override !== null
          ? `<button class="sheet-opt" id="tResetImp" type="button"><span>恢复按日历优先级自动分流</span><span>↻</span></button>`
          : ""
      }

      <div style="display:flex; gap:8px; margin-top:12px;">
        ${
          existing
            ? `<button class="btn-glass" id="tDel" type="button" style="color:#ffd2d2; border-color:var(--rose-border);">${
                isCal ? "忽略" : "删除"
              }</button>`
            : ""
        }
        <button class="btn-fill" id="tSave" type="button" style="flex:1;">${existing ? "保存" : "创建任务"}</button>
      </div>
    `,
    (body) => {
      const impBtn = body.querySelector<HTMLButtonElement>("#tImp")!;
      impBtn.addEventListener("click", () => impBtn.classList.toggle("is-on"));

      const qSel = body.querySelector<HTMLSelectElement>("#tQueue");
      qSel?.addEventListener("change", () => {
        const box = body.querySelector<HTMLElement>("#tFolderBox");
        if (box) box.style.display = qSel.value === "folder" ? "flex" : "none";
      });

      body.querySelector("#tResetImp")?.addEventListener("click", async () => {
        if (!existing) return;
        const ok = await ctx.runWrite(
          () => ctx.store.updateTask(existing.id, { clear_importance_override: true }),
          "已恢复按日历优先级分流",
        );
        if (ok) ctx.closeSheet();
      });

      body.querySelector("#tDel")?.addEventListener("click", async () => {
        if (!existing) return;
        const ok = isCal
          ? await ctx.runWrite(() => ctx.store.dismissTask(existing.id, true), "已忽略该任务")
          : await ctx.runWrite(() => ctx.store.deleteTask(existing.id), "任务已删除");
        if (ok) ctx.closeSheet();
      });

      body.querySelector("#tSave")?.addEventListener("click", async () => {
        const title = body.querySelector<HTMLInputElement>("#tTitle")!.value.trim();
        if (!title) {
          ctx.toast("请输入任务标题");
          return;
        }
        const notes = body.querySelector<HTMLTextAreaElement>("#tNotes")!.value.trim();
        const is_important = impBtn.classList.contains("is-on");
        const due_date = body.querySelector<HTMLInputElement>("#tDue")!.value.trim() || null;
        const shortcut_id = body.querySelector<HTMLSelectElement>("#tShortcut")!.value || null;

        let nextQueue: TaskQueue = { kind: "today" };
        if (qSel) {
          if (qSel.value === "tomorrow") nextQueue = { kind: "tomorrow" };
          else if (qSel.value === "someday") nextQueue = { kind: "someday" };
          else if (qSel.value === "folder") {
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
  const snap = ctx.store.getState().snapshot;
  const view = snap?.checklists.find((c) => c.checklist.id === checklistId);
  if (!view) {
    ctx.toast("清单不存在");
    return;
  }
  const shortcuts = snap?.shortcuts ?? [];
  const otherChecklists = (snap?.checklists ?? []).filter((c) => c.checklist.id !== checklistId);

  ctx.openSheet(
    `${view.checklist.name}${view.checklist.reset_at_day_start ? " · 每日重置" : ""}`,
    `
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
                      <button class="chk ${it.checked ? "is-done" : ""}" data-ci="${esc(it.id)}" type="button" data-w="1">${
                        it.checked ? "✓" : ""
                      }</button>
                      <div class="task-body" style="cursor:default;">
                        <div class="task-name ${it.checked ? "is-done" : ""}">${esc(it.title)}</div>
                        ${
                          sc || sub
                            ? `<div class="task-sub">
                                ${sub ? `<button class="chip-btn" data-sub="${esc(sub.checklist.id)}" type="button" style="height:22px; font-size:10.5px;">子清单：${esc(sub.checklist.name)}</button>` : ""}
                                ${sc ? `<button class="chip-btn is-on" data-uri="${esc(sc.uri)}" type="button" style="height:22px; font-size:10.5px;">↗ ${esc(sc.name)}</button>` : ""}
                              </div>`
                            : ""
                        }
                      </div>
                      <button class="tile-more" data-cdel="${esc(it.id)}" type="button" data-w="1" title="删除项">×</button>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">清单暂无条目</div>`
        }
      </div>

      <div class="field-row" style="margin-bottom:12px;">
        <input class="inp" id="ciNew" placeholder="新增清单条目..." style="flex:1;" />
        <button class="btn-fill" id="ciAdd" type="button" data-w="1">添加</button>
      </div>

      <div style="display:flex; gap:8px;">
        <button class="chip-btn ${view.checklist.reset_at_day_start ? "is-on" : ""}" id="clReset" type="button" data-w="1" style="flex:1; height:34px;">每日重置：${
          view.checklist.reset_at_day_start ? "开" : "关"
        }</button>
        <button class="chip-btn ${view.checklist.on_home ? "is-on" : ""}" id="clHome" type="button" data-w="1" style="flex:1; height:34px;">主页快捷：${
          view.checklist.on_home ? "开" : "关"
        }</button>
        <button class="chip-btn chip-btn--danger" id="clDel" type="button" data-w="1" style="height:34px;">删除</button>
      </div>
    `,
    (body) => {
      body.querySelectorAll<HTMLButtonElement>("[data-ci]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const item = view.items.find((i) => i.id === btn.dataset.ci);
          if (!item) return;
          const ok = await ctx.runWrite(() => ctx.store.toggleChecklistItem(item.id, !item.checked));
          if (ok) openChecklistDetailSheet(ctx, checklistId);
        });
      });

      body.querySelectorAll<HTMLButtonElement>("[data-cdel]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.cdel!;
          const ok = await ctx.runWrite(() => ctx.store.deleteChecklistItem(id), "已删除条目");
          if (ok) openChecklistDetailSheet(ctx, checklistId);
        });
      });

      body.querySelectorAll<HTMLButtonElement>("[data-sub]").forEach((btn) => {
        btn.addEventListener("click", () => openChecklistDetailSheet(ctx, btn.dataset.sub!));
      });

      body.querySelectorAll<HTMLButtonElement>("[data-uri]").forEach((btn) => {
        btn.addEventListener("click", () => void openExternalUri(btn.dataset.uri!));
      });

      const addNow = async () => {
        const input = body.querySelector<HTMLInputElement>("#ciNew")!;
        const title = input.value.trim();
        if (!title) return;
        const ok = await ctx.runWrite(() =>
          ctx.store.createChecklistItem(checklistId, {
            title,
            sort_order: view.items.length,
          }),
        );
        if (ok) openChecklistDetailSheet(ctx, checklistId);
      };
      body.querySelector("#ciAdd")?.addEventListener("click", () => void addNow());
      body.querySelector("#ciNew")?.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Enter") void addNow();
      });

      body.querySelector("#clReset")?.addEventListener("click", async () => {
        const ok = await ctx.runWrite(
          () =>
            ctx.store.updateChecklist(checklistId, {
              reset_at_day_start: !view.checklist.reset_at_day_start,
            }),
          "已更新重置规则",
        );
        if (ok) openChecklistDetailSheet(ctx, checklistId);
      });

      body.querySelector("#clHome")?.addEventListener("click", async () => {
        const ok = await ctx.runWrite(
          () => ctx.store.updateChecklist(checklistId, { on_home: !view.checklist.on_home }),
          "已更新主页显示",
        );
        if (ok) openChecklistDetailSheet(ctx, checklistId);
      });

      body.querySelector("#clDel")?.addEventListener("click", async () => {
        const ok = await ctx.runWrite(() => ctx.store.deleteChecklist(checklistId), "清单已删除");
        if (ok) ctx.closeSheet();
      });
    },
  );
}

export function openRepeatingEditorSheet(ctx: UiContext, existing?: Repeating): void {
  if (!ctx.canWrite()) return;
  const snap = ctx.store.getState().snapshot;
  const todayIso = snap?.logical_date ?? new Date().toISOString().slice(0, 10);

  const ruleKind = existing?.rule.kind ?? "days_of_week";
  const intervalDays = existing?.rule.kind === "every_n_days" ? existing.rule.interval_days : 3;
  const anchorDate = existing?.rule.kind === "every_n_days" ? existing.rule.anchor_date : todayIso;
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
        <label class="field-label" for="rKind">重复规则</label>
        <select class="sel" id="rKind">
          <option value="days_of_week" ${ruleKind === "days_of_week" ? "selected" : ""}>按星期重复</option>
          <option value="every_n_days" ${ruleKind === "every_n_days" ? "selected" : ""}>每 N 天</option>
          <option value="days_of_month" ${ruleKind === "days_of_month" ? "selected" : ""}>每月指定日期</option>
          <option value="days_of_year" ${ruleKind === "days_of_year" ? "selected" : ""}>每年指定月日</option>
        </select>
      </div>

      <div class="field" id="rDowBox" style="display:${ruleKind === "days_of_week" ? "flex" : "none"};">
        <span class="field-label">选择星期</span>
        <div class="pill-pick">
          ${ALL_WEEKDAYS.map(
            (wd) =>
              `<button type="button" class="chip-btn ${selectedDays.has(wd) ? "is-on" : ""}" data-rwd="${wd}">周${WEEKDAY_LABELS[wd]}</button>`,
          ).join("")}
        </div>
      </div>

      <div class="field" id="rEveryBox" style="display:${ruleKind === "every_n_days" ? "flex" : "none"};">
        <label class="field-label" for="rEveryN">每隔天数 & 起始锚点日</label>
        <div class="field-row">
          <input class="inp" id="rEveryN" type="number" min="1" value="${intervalDays}" style="width:90px;" />
          <input class="inp" id="rAnchor" type="date" value="${esc(anchorDate)}" style="flex:1;" />
        </div>
      </div>

      <div class="field" id="rDomBox" style="display:${ruleKind === "days_of_month" ? "flex" : "none"};">
        <label class="field-label" for="rDom">每月日期（1-31，逗号分隔）</label>
        <input class="inp" id="rDom" value="${esc(monthDaysStr)}" />
      </div>

      <div class="field" id="rDoyBox" style="display:${ruleKind === "days_of_year" ? "flex" : "none"};">
        <label class="field-label" for="rDoy">每年月-日（如 1-1, 10-1）</label>
        <input class="inp" id="rDoy" value="${esc(yearDatesStr)}" />
      </div>

      <div class="set-row" style="padding:8px 2px; border:none;">
        <div>
          <div style="font-size:13.5px;">命中后作为主页重要任务</div>
          <div class="sec-sub">关闭则自动进入「零碎待办」</div>
        </div>
        <button type="button" class="sw ${existing?.is_important ? "is-on" : ""}" id="rImp"></button>
      </div>

      <div style="display:flex; gap:8px; margin-top:12px;">
        ${
          existing
            ? `<button class="btn-glass" id="rDel" type="button" style="color:#ffd2d2; border-color:var(--rose-border);">删除</button>`
            : ""
        }
        <button class="btn-fill" id="rSave" type="button" style="flex:1;">${existing ? "保存" : "创建"}</button>
      </div>
    `,
    (body) => {
      const rKind = body.querySelector<HTMLSelectElement>("#rKind")!;
      rKind.addEventListener("change", () => {
        (body.querySelector("#rDowBox") as HTMLElement).style.display =
          rKind.value === "days_of_week" ? "flex" : "none";
        (body.querySelector("#rEveryBox") as HTMLElement).style.display =
          rKind.value === "every_n_days" ? "flex" : "none";
        (body.querySelector("#rDomBox") as HTMLElement).style.display =
          rKind.value === "days_of_month" ? "flex" : "none";
        (body.querySelector("#rDoyBox") as HTMLElement).style.display =
          rKind.value === "days_of_year" ? "flex" : "none";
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

      body.querySelector("#rDel")?.addEventListener("click", async () => {
        if (!existing) return;
        const ok = await ctx.runWrite(() => ctx.store.deleteRepeating(existing.id), "已删除重复任务");
        if (ok) ctx.closeSheet();
      });

      body.querySelector("#rSave")?.addEventListener("click", async () => {
        const title = body.querySelector<HTMLInputElement>("#rTitle")!.value.trim();
        if (!title) {
          ctx.toast("请输入任务标题");
          return;
        }
        let rule: RepeatingRule;
        if (rKind.value === "every_n_days") {
          const n = Math.max(1, Number(body.querySelector<HTMLInputElement>("#rEveryN")!.value) || 1);
          const anchor = body.querySelector<HTMLInputElement>("#rAnchor")!.value || todayIso;
          rule = { kind: "every_n_days", interval_days: n, anchor_date: anchor };
        } else if (rKind.value === "days_of_month") {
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
        } else if (rKind.value === "days_of_year") {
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
  ctx.openSheet(
    existing ? "编辑笔记" : "新建笔记",
    `
      <div class="field">
        <label class="field-label" for="nTitle">标题</label>
        <input class="inp" id="nTitle" placeholder="笔记标题" value="${esc(existing?.title ?? "")}" />
      </div>
      <div class="field">
        <label class="field-label" for="nFolder">目录（可选）</label>
        <select class="sel" id="nFolder">
          <option value="">无目录</option>
          ${folders
            .map(
              (f) =>
                `<option value="${esc(f.id)}" ${existing?.folder_id === f.id ? "selected" : ""}>${esc(f.name)}</option>`,
            )
            .join("")}
        </select>
      </div>
      <div class="field">
        <label class="field-label" for="nBody">内容</label>
        <textarea class="txt" id="nBody" style="min-height:130px;" placeholder="记录此刻想法...">${esc(existing?.content ?? "")}</textarea>
      </div>
      <div class="set-row" style="padding:8px 2px; border:none;">
        <span>置顶笔记</span>
        <button type="button" class="sw ${existing?.pinned ? "is-on" : ""}" id="nPin"></button>
      </div>
      <div style="display:flex; gap:8px; margin-top:12px;">
        ${
          existing
            ? `<button class="btn-glass" id="nDel" type="button" style="color:#ffd2d2; border-color:var(--rose-border);">删除</button>`
            : ""
        }
        <button class="btn-fill" id="nSave" type="button" style="flex:1;">保存</button>
      </div>
    `,
    (body) => {
      const pinBtn = body.querySelector<HTMLButtonElement>("#nPin")!;
      pinBtn.addEventListener("click", () => pinBtn.classList.toggle("is-on"));

      body.querySelector("#nDel")?.addEventListener("click", async () => {
        if (!existing) return;
        const ok = await ctx.runWrite(() => ctx.store.deleteNote(existing.id), "笔记已删除");
        if (ok) ctx.closeSheet();
      });

      body.querySelector("#nSave")?.addEventListener("click", async () => {
        const title = body.querySelector<HTMLInputElement>("#nTitle")!.value.trim();
        if (!title) {
          ctx.toast("请输入标题");
          return;
        }
        const content = body.querySelector<HTMLTextAreaElement>("#nBody")!.value;
        const folder_id = body.querySelector<HTMLSelectElement>("#nFolder")!.value || null;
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
        <input class="inp" id="scUri" placeholder="https://... 或 obsidian://..." value="${esc(existing?.uri ?? "")}" />
      </div>
      <div class="field">
        <span class="field-label">标记色</span>
        <div class="swatch-row">
          ${PALETTE.map(
            (c) =>
              `<button type="button" class="swatch ${c.hex.toLowerCase() === color.toLowerCase() ? "is-sel" : ""}" data-scol="${c.hex}" style="background:${c.hex};"></button>`,
          ).join("")}
        </div>
      </div>
      <div class="set-row" style="padding:8px 2px; border:none;">
        <span>显示在主页快捷栏</span>
        <button type="button" class="sw ${existing?.on_home ? "is-on" : ""}" id="scHome"></button>
      </div>
      <div style="display:flex; gap:8px; margin-top:12px;">
        ${
          existing
            ? `<button class="btn-glass" id="scDel" type="button" style="color:#ffd2d2; border-color:var(--rose-border);">删除</button>`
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

      body.querySelector("#scDel")?.addEventListener("click", async () => {
        if (!existing) return;
        const ok = await ctx.runWrite(() => ctx.store.deleteShortcut(existing.id), "已删除快捷方式");
        if (ok) ctx.closeSheet();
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
