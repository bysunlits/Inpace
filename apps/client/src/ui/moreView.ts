import { isTauri } from "@tauri-apps/api/core";
import { openExternalUri } from "../platform/config";
import type { DefaultTaskTimer } from "../types/inpace";
import type { MoreSegment, SelectOption, UiContext } from "./context";
import { esc, fmtHHMM, fmtMins, resolveGoalColor } from "./format";
import { icon } from "./icons";
import { renderGlassSelectButton } from "./pickers";

const OFFSET_OPTIONS: SelectOption[] = [
  { value: "0", label: "00:00", sub: "自然日 00:00 – 23:59" },
  { value: "7200", label: "02:00", sub: "02:00 – 次日 01:59" },
  { value: "10800", label: "03:00", sub: "03:00 – 次日 02:59" },
  { value: "14400", label: "04:00", sub: "04:00 – 次日 03:59（推荐夜猫子）" },
  { value: "18000", label: "05:00", sub: "05:00 – 次日 04:59" },
  { value: "21600", label: "06:00", sub: "06:00 – 次日 05:59" },
];

const BASE_TIMEZONES = [
  { value: "Asia/Shanghai", label: "Asia/Shanghai", sub: "中国标准时间 (UTC+8)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo", sub: "日本标准时间 (UTC+9)" },
  { value: "UTC", label: "UTC", sub: "协调世界时 (UTC+0)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles", sub: "太平洋时间 (PT)" },
  { value: "America/New_York", label: "America/New_York", sub: "美东时间 (ET)" },
  { value: "Europe/London", label: "Europe/London", sub: "伦敦时间 (GMT/BST)" },
];

const BREAK_OPTIONS: SelectOption[] = [
  { value: "180", label: "3 分钟", sub: "短休恢复" },
  { value: "300", label: "5 分钟", sub: "经典番茄休息" },
  { value: "600", label: "10 分钟", sub: "中场放松" },
  { value: "900", label: "15 分钟", sub: "深度长休" },
];

const TASK_TIMER_OPTIONS: SelectOption[] = [
  { value: "stopwatch", label: "正计时", sub: "从 00:00 正向记录投入时长" },
  { value: "fixed:1500", label: "倒计时 25 分钟", sub: "经典番茄倒计时，到点转超时" },
  { value: "fixed:2700", label: "倒计时 45 分钟", sub: "深度专注块倒计时" },
];

const SMALL_TIMER_OPTIONS: SelectOption[] = [
  { value: "stopwatch", label: "正计时", sub: "逐项勾选，自然累计时长" },
  { value: "fixed:900", label: "倒计时 15 分钟", sub: "限定 15 分钟速清杂务" },
  { value: "fixed:1500", label: "倒计时 25 分钟", sub: "限定 25 分钟批处理待办" },
];

const CAL_THRESHOLD_OPTIONS: SelectOption[] = [
  { value: "3", label: "仅高优先 (≥ 3)", sub: "仅 Priority ≥ 3 的日历日程自动上主页" },
  { value: "2", label: "普通及以上 (≥ 2)", sub: "普通与高优先日程上主页，低优先进零碎待办" },
  { value: "1", label: "低及以上 (≥ 1)", sub: "全部带优先级的日程上主页" },
];

async function copyTextReliable(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below for non-HTTPS WebViews.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function renderMoreView(
  container: HTMLElement,
  segment: MoreSegment,
  ctx: UiContext,
): void {
  const st = ctx.store.getState();
  const snap = st.snapshot;
  if (!snap) {
    container.innerHTML = `
      <div class="card-list glass">
        <div class="set-row">
          <span>服务器连接</span>
          <button class="chip-btn chip-btn--sm is-on" id="mSetupNoSnap" type="button">配置连接</button>
        </div>
      </div>
    `;
    container.querySelector("#mSetupNoSnap")?.addEventListener("click", () => {
      ctx.openConnectionSetup();
    });
    return;
  }

  if (segment === "tools") {
    container.innerHTML = `
      <div class="sec-title">
        <span>清单 (${snap.checklists.length})</span>
        <button class="chip-btn chip-btn--sm" id="mAddCl" type="button" data-w="1">${icon("plus", 12)}<span>新建</span></button>
      </div>
      <div class="card-list glass">
        ${
          snap.checklists.length
            ? snap.checklists
                .map((cv) => {
                  const done = cv.items.filter((i) => i.checked).length;
                  return `
                    <div class="task-row">
                      <button class="task-body" data-open-cl="${esc(cv.checklist.id)}" type="button">
                        <div class="task-name"><span class="task-name-text">${esc(cv.checklist.name)}</span></div>
                        <div class="task-sub">
                          <span>已完成 ${done}/${cv.items.length}</span>
                          ${cv.checklist.reset_at_day_start ? `<span class="badge">每日重置</span>` : ""}
                          ${cv.checklist.on_home ? `<span class="badge badge--jade">主页</span>` : ""}
                        </div>
                      </button>
                      <span class="sec-sub">${icon("chevronRight", 15)}</span>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">暂无清单</div>`
        }
      </div>

      <div class="sec-title">
        <span>快捷方式 (${snap.shortcuts.length})</span>
        <button class="chip-btn chip-btn--sm" id="mAddSc" type="button" data-w="1">${icon("plus", 12)}<span>新建</span></button>
      </div>
      <div class="card-list glass">
        ${
          snap.shortcuts.length
            ? snap.shortcuts
                .map(
                  (sc) => `
              <div class="task-row">
                <span class="tile-dot" style="background:${resolveGoalColor(sc.color)};"></span>
                <button class="task-body" data-run-sc="${esc(sc.uri)}" type="button">
                  <div class="task-name"><span class="task-name-text">${esc(sc.name)}</span></div>
                  <div class="task-sub">${esc(sc.uri)}</div>
                </button>
                <button class="tile-more" data-edit-sc="${esc(sc.id)}" type="button" data-w="1" aria-label="编辑快捷方式">${icon("moreHoriz", 16)}</button>
              </div>
            `,
                )
                .join("")
            : `<div class="empty-row">暂无外部 URI 快捷方式</div>`
        }
      </div>

      <div class="sec-title">
        <span>笔记与目录 (${snap.notes.length})</span>
        <div class="sec-actions">
          <button class="chip-btn chip-btn--sm" id="mAddNf" type="button" data-w="1">${icon("plus", 12)}<span>目录</span></button>
          <button class="chip-btn chip-btn--sm" id="mAddNote" type="button" data-w="1">${icon("plus", 12)}<span>笔记</span></button>
        </div>
      </div>
      ${
        snap.note_folders.length
          ? `
        <div class="pin-strip">
          ${snap.note_folders
            .map((nf) => {
              const cnt = snap.notes.filter((n) => n.folder_id === nf.id).length;
              return `
                <button class="pin-pill glass" data-edit-nf="${esc(nf.id)}" type="button" data-w="1">
                  ${icon("folder", 14)}
                  <span>${esc(nf.name)}</span>
                  <span class="sec-sub">${cnt}</span>
                </button>
              `;
            })
            .join("")}
        </div>
      `
          : ""
      }
      <div class="card-list glass">
        ${
          snap.notes.length
            ? snap.notes
                .map((n) => {
                  const folder = n.folder_id
                    ? snap.note_folders.find((f) => f.id === n.folder_id)
                    : null;
                  return `
                    <div class="task-row">
                      <button class="task-body" data-edit-note="${esc(n.id)}" type="button">
                        <div class="task-name">
                          ${n.pinned ? `<span style="color:var(--sand);">${icon("star", 13)}</span>` : ""}
                          <span class="task-name-text">${esc(n.title)}</span>
                        </div>
                        <div class="task-sub">
                          ${folder ? `<span class="badge">${esc(folder.name)}</span>` : ""}
                          <span>${esc(n.content.slice(0, 50) || "无内容")}</span>
                        </div>
                      </button>
                      <span class="sec-sub">${icon("chevronRight", 15)}</span>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">暂无笔记</div>`
        }
      </div>
    `;

    container.querySelector("#mAddCl")?.addEventListener("click", () => {
      if (!ctx.canWrite()) return;
      ctx.openSheet(
        "新建清单",
        `
          <div class="field">
            <label class="field-label" for="ncName">清单名称</label>
            <input class="inp" id="ncName" placeholder="如：晨间启动清单" />
          </div>
          <div class="set-row set-row--plain">
            <span class="set-label">每日换日自动重置勾选</span>
            <button type="button" class="sw is-on" id="ncReset" aria-label="每日换日重置"></button>
          </div>
          <div class="set-row set-row--plain">
            <span class="set-label">在主页底部显示快捷入口</span>
            <button type="button" class="sw" id="ncHome" aria-label="主页快捷入口"></button>
          </div>
          <button class="btn-fill" id="ncSave" type="button" style="width:100%; margin-top:14px;">创建清单</button>
        `,
        (body) => {
          const rBtn = body.querySelector<HTMLButtonElement>("#ncReset")!;
          const hBtn = body.querySelector<HTMLButtonElement>("#ncHome")!;
          rBtn.addEventListener("click", () => rBtn.classList.toggle("is-on"));
          hBtn.addEventListener("click", () => hBtn.classList.toggle("is-on"));
          body.querySelector("#ncSave")?.addEventListener("click", async () => {
            const name = body.querySelector<HTMLInputElement>("#ncName")!.value.trim();
            if (!name) {
              ctx.toast("请输入清单名称");
              return;
            }
            const ok = await ctx.runWrite(
              () =>
                ctx.store.createChecklist({
                  name,
                  reset_at_day_start: rBtn.classList.contains("is-on"),
                  on_home: hBtn.classList.contains("is-on"),
                }),
              "清单已创建",
            );
            if (ok) ctx.closeSheet();
          });
        },
      );
    });

    container.querySelectorAll<HTMLButtonElement>("[data-open-cl]").forEach((btn) => {
      btn.addEventListener("click", () => ctx.openChecklistDetail(btn.dataset.openCl!));
    });

    container.querySelector("#mAddSc")?.addEventListener("click", () => ctx.openShortcutEditor());
    container.querySelectorAll<HTMLButtonElement>("[data-run-sc]").forEach((btn) => {
      btn.addEventListener("click", () => void openExternalUri(btn.dataset.runSc!));
    });
    container.querySelectorAll<HTMLButtonElement>("[data-edit-sc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sc = snap.shortcuts.find((x) => x.id === btn.dataset.editSc);
        if (sc) ctx.openShortcutEditor(sc);
      });
    });

    container.querySelector("#mAddNf")?.addEventListener("click", () => ctx.openNoteFolderEditor());
    container.querySelectorAll<HTMLButtonElement>("[data-edit-nf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nf = snap.note_folders.find((x) => x.id === btn.dataset.editNf);
        if (nf) ctx.openNoteFolderEditor(nf);
      });
    });

    container.querySelector("#mAddNote")?.addEventListener("click", () => ctx.openNoteEditor());
    container.querySelectorAll<HTMLButtonElement>("[data-edit-note]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const n = snap.notes.find((x) => x.id === btn.dataset.editNote);
        if (n) ctx.openNoteEditor(n);
      });
    });
    return;
  }

  if (segment === "goals") {
    container.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <span class="sec-sub">共 ${snap.goals.length} 个目标（含隐藏）</span>
        <button class="btn-fill btn-fill--sm" id="mAddGoal" type="button" data-w="1">${icon("plus", 14)}<span>新建目标</span></button>
      </div>
      <div class="card-list glass">
        ${
          snap.goals.length
            ? snap.goals
                .map((gv, idx) => {
                  const g = gv.goal;
                  const col = resolveGoalColor(g.color, idx);
                  const typeLabel =
                    g.goal_type === null
                      ? "无目标"
                      : g.goal_type.kind === "timer"
                        ? `目标 ${fmtMins(Math.round(g.goal_type.seconds / 60))}`
                        : g.goal_type.kind === "counter"
                          ? `目标 ${g.goal_type.count} 次`
                          : "清单驱动";
                  return `
                    <div class="task-row">
                      <span class="tile-dot" style="background:${col};"></span>
                      <button class="task-body" data-gedit="${esc(g.id)}" type="button">
                        <div class="task-name"><span class="task-name-text">${esc(g.name)}</span></div>
                        <div class="task-sub">
                          <span>${typeLabel}</span>
                          <span>· ${g.period.kind === "weekly" ? "按周" : "按日"}</span>
                          ${g.hidden ? `<span class="badge">已隐藏</span>` : ""}
                        </div>
                      </button>
                      <span class="sec-sub">${icon("edit", 14)}</span>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">还没有周期目标，点击右上角创建</div>`
        }
      </div>
    `;

    container.querySelector("#mAddGoal")?.addEventListener("click", () => ctx.openGoalEditor());
    container.querySelectorAll<HTMLButtonElement>("[data-gedit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const gv = snap.goals.find((x) => x.goal.id === btn.dataset.gedit);
        if (gv) ctx.openGoalEditor(gv.goal);
      });
    });
    return;
  }

  // Segment: settings
  const s = snap.settings;
  const cal = st.calendarStatus;
  const calLabel = !cal
    ? "检测中..."
    : !cal.enabled
      ? "服务端未启用"
      : cal.connected
        ? `已连接${cal.last_sync_ms ? ` · ${fmtHHMM(cal.last_sync_ms, s.timezone)}` : ""}`
        : cal.last_error
          ? `未连接 (${cal.last_error.slice(0, 26)})`
          : "等待连接";

  const taskTimerVal =
    s.default_task_timer.kind === "stopwatch"
      ? "stopwatch"
      : `fixed:${s.default_task_timer.seconds}`;

  const smallTimerVal =
    s.default_small_tasks_timer.kind === "stopwatch"
      ? "stopwatch"
      : `fixed:${s.default_small_tasks_timer.seconds}`;

  const tzOptions: SelectOption[] = BASE_TIMEZONES.some((o) => o.value === s.timezone)
    ? BASE_TIMEZONES
    : [...BASE_TIMEZONES, { value: s.timezone, label: s.timezone, sub: "当前服务端自定义时区" }];

  container.innerHTML = `
    <div class="sec-title"><span>服务器连接</span></div>
    <div class="card-list glass">
      <div class="set-row">
        <div style="min-width:0; flex:1;">
          <div style="font-size:13px; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(ctx.store.api.getBaseUrl())}</div>
          <div class="sec-sub">SSE：${esc(st.streamState)} · 时钟校准 ${st.clockOffsetMs >= 0 ? "+" : ""}${Math.round(st.clockOffsetMs)}ms</div>
        </div>
        <button class="chip-btn chip-btn--sm is-on" id="mConnEdit" type="button">配置</button>
      </div>
    </div>

    <div class="sec-title"><span>时间流与计时策略</span></div>
    <div class="card-list glass">
      <div class="set-row">
        <span class="set-label">每日换日时间</span>
        ${renderGlassSelectButton({ id: "sOffBtn", options: OFFSET_OPTIONS, value: String(s.day_start_offset_seconds), inline: true, dataWrite: true, ariaLabel: "每日换日时间" })}
      </div>

      <div class="set-row">
        <span class="set-label">服务端时区</span>
        ${renderGlassSelectButton({ id: "sTzBtn", options: tzOptions, value: s.timezone, inline: true, dataWrite: true, ariaLabel: "服务端时区" })}
      </div>

      <div class="set-row">
        <span class="set-label">默认休息时长</span>
        ${renderGlassSelectButton({ id: "sBrkBtn", options: BREAK_OPTIONS, value: String(s.default_break_secs), inline: true, dataWrite: true, ariaLabel: "默认休息时长" })}
      </div>

      <div class="set-row">
        <span class="set-label">无结束时间任务默认计时</span>
        ${renderGlassSelectButton({ id: "sTaskTimerBtn", options: TASK_TIMER_OPTIONS, value: taskTimerVal, inline: true, dataWrite: true, ariaLabel: "无结束时间任务默认计时" })}
      </div>

      <div class="set-row">
        <span class="set-label">零碎待办默认计时</span>
        ${renderGlassSelectButton({ id: "sSmallTimerBtn", options: SMALL_TIMER_OPTIONS, value: smallTimerVal, inline: true, dataWrite: true, ariaLabel: "零碎待办默认计时" })}
      </div>

      <div class="set-row">
        <span class="set-label">日历重要度上主页阈值</span>
        ${renderGlassSelectButton({ id: "sCalThBtn", options: CAL_THRESHOLD_OPTIONS, value: String(s.calendar_importance_threshold), inline: true, dataWrite: true, ariaLabel: "日历重要度上主页阈值" })}
      </div>
    </div>

    <div class="sec-title"><span>日历同步 (aumn-cal) 与维护</span></div>
    <div class="card-list glass">
      <div class="set-row">
        <span class="set-label">aumn-cal 状态</span>
        <span style="font-size:12px; color:${cal?.connected ? "var(--jade)" : "var(--ink-2)"}; text-align:right;">${esc(calLabel)}</span>
      </div>
      <div class="set-row" style="gap:8px;">
        <button class="btn-glass btn-glass--sm" id="sSync" type="button" data-w="1" style="flex:1;">立即同步日历</button>
        <button class="btn-glass btn-glass--sm" id="sRoll" type="button" data-w="1" style="flex:1;">检查翻日</button>
      </div>
      <div class="set-row">
        <button class="btn-glass btn-glass--sm" id="sBak" type="button" style="width:100%;">${icon("download", 14)}<span>导出服务端 JSON 备份</span></button>
      </div>
    </div>
  `;

  container.querySelector("#mConnEdit")?.addEventListener("click", () => {
    ctx.openConnectionSetup();
  });

  const parseTimerSelect = (v: string): DefaultTaskTimer => {
    if (v.startsWith("fixed:")) {
      return { kind: "fixed_timer", seconds: Number(v.slice(6)) || 1500 };
    }
    return { kind: "stopwatch" };
  };

  container.querySelector("#sOffBtn")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSelectPicker({
      title: "每日换日时间",
      value: String(s.day_start_offset_seconds),
      options: OFFSET_OPTIONS,
      onSelect: (val) => {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ day_start_offset_seconds: Number(val) }),
          "已更新每日换日时间",
        );
      },
    });
  });

  container.querySelector("#sTzBtn")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSelectPicker({
      title: "服务端时区",
      value: s.timezone,
      options: tzOptions,
      onSelect: (val) => {
        void ctx.runWrite(() => ctx.store.patchSettings({ timezone: val }), "已更新时区");
      },
    });
  });

  container.querySelector("#sBrkBtn")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSelectPicker({
      title: "默认休息时长",
      value: String(s.default_break_secs),
      options: BREAK_OPTIONS,
      onSelect: (val) => {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ default_break_secs: Number(val) }),
          "已更新默认休息时长",
        );
      },
    });
  });

  container.querySelector("#sTaskTimerBtn")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSelectPicker({
      title: "无结束时间任务默认计时",
      value: taskTimerVal,
      options: TASK_TIMER_OPTIONS,
      onSelect: (val) => {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ default_task_timer: parseTimerSelect(val) }),
          "已更新任务默认计时",
        );
      },
    });
  });

  container.querySelector("#sSmallTimerBtn")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSelectPicker({
      title: "零碎待办默认计时",
      value: smallTimerVal,
      options: SMALL_TIMER_OPTIONS,
      onSelect: (val) => {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ default_small_tasks_timer: parseTimerSelect(val) }),
          "已更新零碎待办默认计时",
        );
      },
    });
  });

  container.querySelector("#sCalThBtn")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openSelectPicker({
      title: "日历重要度上主页阈值",
      value: String(s.calendar_importance_threshold),
      options: CAL_THRESHOLD_OPTIONS,
      onSelect: (val) => {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ calendar_importance_threshold: Number(val) }),
          "已更新日历重要度阈值并重新分流",
        );
      },
    });
  });

  container.querySelector("#sSync")?.addEventListener("click", async () => {
    const res = await ctx.runWrite(() => ctx.store.syncCalendarNow());
    if (res) {
      ctx.toast(res.changed ? "日历已同步并更新任务" : "日历已是最新");
    }
  });

  container.querySelector("#sRoll")?.addEventListener("click", async () => {
    const res = await ctx.runWrite(() => ctx.store.triggerRollover());
    if (res) {
      ctx.toast(
        res.rolled_over
          ? `已翻日到 ${res.logical_date}（重置 ${res.checklists_reset} 项、提升 ${res.tasks_promoted} 项、生成 ${res.repeatings_materialized} 项）`
          : `当前逻辑日 ${res.logical_date} 无需翻日`,
      );
    }
  });

  container.querySelector("#sBak")?.addEventListener("click", async () => {
    try {
      ctx.toast("正在拉取服务端备份...");
      const data = await ctx.store.api.downloadBackup();
      const json = JSON.stringify(data, null, 2);
      const filename = `inpace-backup-${snap.logical_date}.json`;
      const sizeKb = (new TextEncoder().encode(json).length / 1024).toFixed(1);

      // On standard desktop browsers, trigger direct file download immediately.
      if (!isTauri()) {
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        ctx.toast(`已下载 ${filename} (${sizeKb} KB)`);
        return;
      }

      // On Android WebView, `<a download="blob:...">` is ignored; present a real export sheet with Share + Copy.
      const canNativeShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
      ctx.openSheet(
        "服务端 JSON 备份",
        `
          <div class="backup-meta">
            <div class="backup-stat">
              <div class="backup-stat-k">文件名</div>
              <div class="backup-stat-v" style="font-size:12px; word-break:break-all;">${esc(filename)}</div>
            </div>
            <div class="backup-stat">
              <div class="backup-stat-k">备份体积</div>
              <div class="backup-stat-v">${sizeKb} KB</div>
            </div>
          </div>
          <textarea class="backup-preview" readonly>${esc(json.slice(0, 6000))}${json.length > 6000 ? "\n...（已截断预览，复制或分享包含完整 JSON）" : ""}</textarea>
          <div style="display:flex; gap:8px;">
            ${
              canNativeShare
                ? `<button class="btn-glass" id="bakShare" type="button" style="flex:1;">${icon("share", 15)}<span>系统分享</span></button>`
                : ""
            }
            <button class="btn-fill" id="bakCopy" type="button" style="flex:1.2;">${icon("copy", 15)}<span>复制完整 JSON</span></button>
          </div>
        `,
        (body) => {
          body.querySelector("#bakCopy")?.addEventListener("click", async () => {
            const ok = await copyTextReliable(json);
            ctx.toast(ok ? `已复制完整备份（${sizeKb} KB）` : "复制失败，请长按预览区手动复制");
          });

          body.querySelector("#bakShare")?.addEventListener("click", async () => {
            try {
              const file = new File([json], filename, { type: "application/json" });
              if (navigator.canShare?.({ files: [file] })) {
                await navigator.share({ title: filename, files: [file] });
                ctx.toast("已调用系统分享导出");
                return;
              }
              await navigator.share({ title: filename, text: json });
              ctx.toast("已调用系统分享导出");
            } catch (err) {
              if (err instanceof Error && err.name === "AbortError") return;
              ctx.toast("系统分享不可用，请点击「复制完整 JSON」保存");
            }
          });
        },
      );
    } catch (err) {
      ctx.toast(`备份拉取失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });
}
