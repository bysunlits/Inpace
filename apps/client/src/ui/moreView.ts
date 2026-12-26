import {
  getAndroidBackgroundStatus,
  openAndroidAppSettings,
  requestAndroidBatteryExemption,
  requestAndroidExactAlarmPermission,
  requestAndroidNotificationPermission,
  setAndroidKeepAliveEnabled,
  setAndroidWakeLockEnabled,
  syncAndroidKeepAlive,
} from "../platform/androidBackground";
import { openExternalUri } from "../platform/config";
import type { DefaultTaskTimer } from "../types/inpace";
import type { MoreSegment, UiContext } from "./context";
import { esc, fmtHHMM, fmtMins, resolveGoalColor } from "./format";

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
          <button class="chip-btn is-on" id="mSetupNoSnap" type="button">配置连接</button>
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
        <button class="chip-btn" id="mAddCl" type="button" data-w="1" style="height:24px; padding:0 9px;">+ 新建</button>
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
                        <div class="task-name">${esc(cv.checklist.name)}</div>
                        <div class="task-sub">
                          <span>已完成 ${done}/${cv.items.length}</span>
                          ${cv.checklist.reset_at_day_start ? `<span class="badge">每日重置</span>` : ""}
                          ${cv.checklist.on_home ? `<span class="badge badge--jade">主页</span>` : ""}
                        </div>
                      </button>
                      <span class="sec-sub">›</span>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">暂无清单</div>`
        }
      </div>

      <div class="sec-title">
        <span>快捷方式 (${snap.shortcuts.length})</span>
        <button class="chip-btn" id="mAddSc" type="button" data-w="1" style="height:24px; padding:0 9px;">+ 新建</button>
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
                  <div class="task-name">${esc(sc.name)}</div>
                  <div class="task-sub">${esc(sc.uri)}</div>
                </button>
                <button class="tile-more" data-edit-sc="${esc(sc.id)}" type="button" data-w="1">⋯</button>
              </div>
            `,
                )
                .join("")
            : `<div class="empty-row">暂无外部 URI 快捷方式</div>`
        }
      </div>

      <div class="sec-title">
        <span>笔记 (${snap.notes.length})</span>
        <div class="sec-actions">
          <button class="chip-btn" id="mAddNf" type="button" data-w="1" style="height:24px; padding:0 9px;">+ 目录</button>
          <button class="chip-btn" id="mAddNote" type="button" data-w="1" style="height:24px; padding:0 9px;">+ 笔记</button>
        </div>
      </div>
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
                        <div class="task-name">${n.pinned ? "★ " : ""}${esc(n.title)}</div>
                        <div class="task-sub">
                          ${folder ? `<span class="badge">${esc(folder.name)}</span>` : ""}
                          <span>${esc(n.content.slice(0, 50) || "无内容")}</span>
                        </div>
                      </button>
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
          <div class="set-row" style="padding:8px 2px; border:none;">
            <span>每日换日自动重置勾选</span>
            <button type="button" class="sw is-on" id="ncReset"></button>
          </div>
          <div class="set-row" style="padding:8px 2px; border:none;">
            <span>在主页底部显示快捷入口</span>
            <button type="button" class="sw" id="ncHome"></button>
          </div>
          <button class="btn-fill" id="ncSave" type="button" style="width:100%; margin-top:12px;">创建清单</button>
        `,
        (body) => {
          const rBtn = body.querySelector<HTMLButtonElement>("#ncReset")!;
          const hBtn = body.querySelector<HTMLButtonElement>("#ncHome")!;
          rBtn.addEventListener("click", () => rBtn.classList.toggle("is-on"));
          hBtn.addEventListener("click", () => hBtn.classList.toggle("is-on"));
          body.querySelector("#ncSave")?.addEventListener("click", async () => {
            const name = body.querySelector<HTMLInputElement>("#ncName")!.value.trim();
            if (!name) return;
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

    container.querySelector("#mAddNf")?.addEventListener("click", () => {
      if (!ctx.canWrite()) return;
      ctx.openSheet(
        "新建笔记目录",
        `
          <div class="field">
            <label class="field-label" for="nfName">目录名称</label>
            <input class="inp" id="nfName" placeholder="如：灵感、咖啡、周报" />
          </div>
          <div class="set-row" style="padding:8px 2px; border:none;">
            <span>显示在主页快捷栏</span>
            <button type="button" class="sw" id="nfHome"></button>
          </div>
          <button class="btn-fill" id="nfSave" type="button" style="width:100%; margin-top:12px;">创建目录</button>
        `,
        (body) => {
          const hBtn = body.querySelector<HTMLButtonElement>("#nfHome")!;
          hBtn.addEventListener("click", () => hBtn.classList.toggle("is-on"));
          body.querySelector("#nfSave")?.addEventListener("click", async () => {
            const name = body.querySelector<HTMLInputElement>("#nfName")!.value.trim();
            if (!name) return;
            const ok = await ctx.runWrite(
              () =>
                ctx.store.createNoteFolder({
                  name,
                  on_home: hBtn.classList.contains("is-on"),
                }),
              "已新建笔记目录",
            );
            if (ok) ctx.closeSheet();
          });
        },
      );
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
        <button class="btn-fill" id="mAddGoal" type="button" data-w="1" style="padding:8px 14px; font-size:12px;">+ 新建目标</button>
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
                        <div class="task-name">${esc(g.name)}</div>
                        <div class="task-sub">
                          <span>${typeLabel}</span>
                          <span>· ${g.period.kind === "weekly" ? "按周" : "按日"}</span>
                          ${g.hidden ? `<span class="badge">已隐藏</span>` : ""}
                        </div>
                      </button>
                      <span class="sec-sub">✎</span>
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

  const offsetOptions = [0, 7200, 10800, 14400, 18000, 21600].map((sec) => {
    const h = String(Math.floor(sec / 3600)).padStart(2, "0");
    return { value: String(sec), label: `${h}:00` };
  });
  const baseTzs = [
    "Asia/Shanghai",
    "Asia/Tokyo",
    "UTC",
    "America/Los_Angeles",
    "America/New_York",
    "Europe/London",
  ];
  const tzOptions = (baseTzs.includes(s.timezone) ? baseTzs : [...baseTzs, s.timezone]).map((tz) => ({
    value: tz,
    label: tz,
  }));
  const breakOptions = [180, 300, 600, 900].map((sec) => ({
    value: String(sec),
    label: `${Math.round(sec / 60)} 分钟`,
  }));
  const taskTimerOptions = [
    { value: "stopwatch", label: "正计时" },
    { value: "fixed:1500", label: "倒计时 25 分钟" },
    { value: "fixed:2700", label: "倒计时 45 分钟" },
  ];
  const smallTimerOptions = [
    { value: "stopwatch", label: "正计时" },
    { value: "fixed:900", label: "倒计时 15 分钟" },
    { value: "fixed:1500", label: "倒计时 25 分钟" },
  ];
  const calThOptions = [
    { value: "3", label: "仅高优先 (Priority ≥ 3)" },
    { value: "2", label: "普通及以上 (≥ 2)" },
    { value: "1", label: "低及以上 (≥ 1)" },
  ];

  const findLabel = (opts: { value: string; label: string }[], value: string, fallback: string) =>
    opts.find((o) => o.value === value)?.label ?? fallback;

  const offLabel = findLabel(
    offsetOptions,
    String(s.day_start_offset_seconds),
    `${String(Math.floor(s.day_start_offset_seconds / 3600)).padStart(2, "0")}:00`,
  );
  const brkLabel = findLabel(
    breakOptions,
    String(s.default_break_secs),
    `${Math.round(s.default_break_secs / 60)} 分钟`,
  );
  const taskTimerLabel = findLabel(taskTimerOptions, taskTimerVal, "正计时");
  const smallTimerLabel = findLabel(smallTimerOptions, smallTimerVal, "正计时");
  const calThLabel = findLabel(
    calThOptions,
    String(s.calendar_importance_threshold),
    `Priority ≥ ${s.calendar_importance_threshold}`,
  );

  const smallGoalOptions = [
    { value: "0", label: "不设每日目标" },
    { value: "900", label: "15 分钟 / 天" },
    { value: "1800", label: "30 分钟 / 天" },
    { value: "2700", label: "45 分钟 / 天" },
    { value: "3600", label: "60 分钟 / 天" },
  ];
  const smallGoalVal = String(s.small_tasks_daily_goal_secs ?? 0);
  const smallGoalLabel = findLabel(
    smallGoalOptions,
    smallGoalVal,
    s.small_tasks_daily_goal_secs ? `${Math.round(s.small_tasks_daily_goal_secs / 60)} 分钟 / 天` : "不设每日目标",
  );

  const freeClOptions = [
    { value: "", label: "不关联清单" },
    ...snap.checklists.map((c) => ({ value: c.checklist.id, label: c.checklist.name })),
  ];
  const freeClVal = s.free_time_checklist_id ?? "";
  const freeClLabel = findLabel(freeClOptions, freeClVal, "不关联清单");

  const quickQueueOptions = [
    { value: "tomorrow", label: "明天 (TOMORROW，不打乱今日计划)" },
    { value: "today", label: "今天 (TODAY)" },
    { value: "someday", label: "将来 (SOMEDAY)" },
  ];
  const quickQueueVal =
    s.default_quick_task_queue?.kind === "today"
      ? "today"
      : s.default_quick_task_queue?.kind === "someday"
        ? "someday"
        : "tomorrow";
  const quickQueueLabel = findLabel(quickQueueOptions, quickQueueVal, "明天 (TOMORROW)");

  const bg = getAndroidBackgroundStatus();
  const bgReady =
    bg.keepAliveEnabled && bg.ignoringBatteryOptimizations && bg.notificationsGranted;
  const androidBgSection = bg.isAndroid
    ? `
    <div class="sec-title">
      <span>后台高优先级运行</span>
      <span class="badge ${bgReady ? "badge--jade" : "badge--sand"}">${bgReady ? "高优先级已就绪" : "建议开启权限"}</span>
    </div>
    <div class="card-list glass">
      <div class="set-row">
        <div style="min-width:0; padding-right:10px;">
          <div style="font-size:13px; font-weight:500;">
            前台常驻保活服务
            ${bg.keepAliveRunning ? `<span class="badge badge--jade" style="margin-left:4px;">运行中</span>` : ""}
          </div>
          <div class="sec-sub">提升进程至前台服务优先级，状态栏实时计时防系统查杀</div>
        </div>
        <button type="button" class="sw ${bg.keepAliveEnabled ? "is-on" : ""}" id="bgKeepAlive" aria-label="前台常驻保活服务"></button>
      </div>

      <div class="set-row">
        <div style="min-width:0; padding-right:10px;">
          <div style="font-size:13px; font-weight:500;">防休眠断连增强 (WakeLock)</div>
          <div class="sec-sub">后台轻度保持 CPU 唤醒，防止部分机型休眠切断同步（略增耗电）</div>
        </div>
        <button type="button" class="sw ${bg.wakeLockEnabled ? "is-on" : ""}" id="bgWakeLock" aria-label="防休眠断连增强"></button>
      </div>

      <div class="set-row">
        <div style="min-width:0; padding-right:10px;">
          <div style="font-size:13px; font-weight:500;">忽略电池优化</div>
          <div class="sec-sub">允许应用在 Doze 低电耗模式下无限制持续运行</div>
        </div>
        ${
          bg.ignoringBatteryOptimizations
            ? `<span class="badge badge--jade">已豁免</span>`
            : `<button class="chip-btn is-on" id="bgBattery" type="button">一键申请</button>`
        }
      </div>

      <div class="set-row">
        <div style="min-width:0; padding-right:10px;">
          <div style="font-size:13px; font-weight:500;">通知栏实时计时</div>
          <div class="sec-sub">在通知栏常驻展示当前计时与到时提醒</div>
        </div>
        ${
          bg.notificationsGranted
            ? `<span class="badge badge--jade">已授权</span>`
            : `<button class="chip-btn is-on" id="bgNotif" type="button">去授权</button>`
        }
      </div>

      ${
        bg.sdkInt >= 31
          ? `
      <div class="set-row">
        <div style="min-width:0; padding-right:10px;">
          <div style="font-size:13px; font-weight:500;">精准到时提醒</div>
          <div class="sec-sub">允许系统按秒精准触发倒计时结束通知</div>
        </div>
        ${
          bg.exactAlarmGranted
            ? `<span class="badge badge--jade">已开启</span>`
            : `<button class="chip-btn" id="bgAlarm" type="button">去开启</button>`
        }
      </div>
      `
          : ""
      }

      <div class="set-row">
        <button class="btn-glass" id="bgAppSettings" type="button" style="width:100%;">
          打开系统应用设置（自启动 / 省电策略设为无限制）
        </button>
      </div>
    </div>
  `
    : "";

  container.innerHTML = `
    <div class="sec-title"><span>服务器连接</span></div>
    <div class="card-list glass">
      <div class="set-row">
        <div style="min-width:0;">
          <div style="font-size:13px; font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(ctx.store.api.getBaseUrl())}</div>
          <div class="sec-sub">SSE：${esc(st.streamState)} · 自动重连已启用 · 校准 ${st.clockOffsetMs >= 0 ? "+" : ""}${Math.round(st.clockOffsetMs)}ms</div>
        </div>
        <button class="chip-btn is-on" id="mConnEdit" type="button">配置</button>
      </div>
    </div>

    ${androidBgSection}

    <div class="sec-title"><span>时间流与计时策略</span></div>
    <div class="card-list glass">
      <div class="set-row">
        <span>每日换日时间</span>
        <button class="picker-btn" id="sOff" type="button" data-w="1">
          <span class="picker-val">${esc(offLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <span>服务端时区</span>
        <button class="picker-btn" id="sTz" type="button" data-w="1">
          <span class="picker-val">${esc(s.timezone)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <span>默认休息时长</span>
        <button class="picker-btn" id="sBrk" type="button" data-w="1">
          <span class="picker-val">${esc(brkLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <span>无结束时间任务默认计时</span>
        <button class="picker-btn" id="sTaskTimer" type="button" data-w="1">
          <span class="picker-val">${esc(taskTimerLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <span>零碎待办默认计时</span>
        <button class="picker-btn" id="sSmallTimer" type="button" data-w="1">
          <span class="picker-val">${esc(smallTimerLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <span>零碎待办每日时长目标</span>
        <button class="picker-btn" id="sSmallGoal" type="button" data-w="1">
          <span class="picker-val">${esc(smallGoalLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <span>自由时间展开清单</span>
        <button class="picker-btn" id="sFreeCl" type="button" data-w="1">
          <span class="picker-val">${esc(freeClLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <span>随手记默认队列</span>
        <button class="picker-btn" id="sQuickQueue" type="button" data-w="1">
          <span class="picker-val">${esc(quickQueueLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>

      <div class="set-row">
        <div style="min-width:0; padding-right:10px;">
          <div style="font-size:13px;">非计划日折叠周期目标</div>
          <div class="sec-sub">如工作日目标在周末自动折叠，减少首页干扰</div>
        </div>
        <button type="button" class="sw ${s.hide_inactive_goals ? "is-on" : ""}" id="sHideInactive" data-w="1"></button>
      </div>

      <div class="set-row">
        <span>日历重要度上主页阈值</span>
        <button class="picker-btn" id="sCalTh" type="button" data-w="1">
          <span class="picker-val">${esc(calThLabel)}</span>
          <span class="picker-caret">⌄</span>
        </button>
      </div>
    </div>

    <div class="sec-title"><span>日历同步 (aumn-cal) 与维护</span></div>
    <div class="card-list glass">
      <div class="set-row">
        <span>aumn-cal 状态</span>
        <span style="font-size:12px; color:${cal?.connected ? "var(--jade)" : "var(--ink-2)"};">${esc(calLabel)}</span>
      </div>
      <div class="set-row" style="gap:8px;">
        <button class="btn-glass" id="sSync" type="button" data-w="1" style="flex:1;">立即同步日历</button>
        <button class="btn-glass" id="sRoll" type="button" data-w="1" style="flex:1;">检查翻日</button>
      </div>
      <div class="set-row">
        <button class="btn-glass" id="sTemplate" type="button" data-w="1" style="width:100%;">一键导入推荐日常模板（晨间 / 工作 / 运动 / 阅读 / 睡眠）</button>
      </div>
      <div class="set-row">
        <button class="btn-glass" id="sBak" type="button" style="width:100%;">导出服务端 JSON 备份</button>
      </div>
    </div>
  `;

  container.querySelector("#mConnEdit")?.addEventListener("click", () => {
    ctx.openConnectionSetup();
  });

  if (bg.isAndroid) {
    container.querySelector("#bgKeepAlive")?.addEventListener("click", () => {
      const next = !bg.keepAliveEnabled;
      setAndroidKeepAliveEnabled(next);
      if (next) {
        syncAndroidKeepAlive(snap, st.clockOffsetMs, ctx.getFocusedSmallTaskId());
        if (!bg.notificationsGranted) {
          requestAndroidNotificationPermission();
          ctx.toast("已开启后台保活，请授予通知权限以显示实时计时");
        } else {
          ctx.toast("已开启前台常驻保活服务");
        }
      } else {
        ctx.toast("已关闭前台常驻保活服务");
      }
      renderMoreView(container, segment, ctx);
    });

    container.querySelector("#bgWakeLock")?.addEventListener("click", () => {
      const next = !bg.wakeLockEnabled;
      setAndroidWakeLockEnabled(next);
      if (bg.keepAliveEnabled) {
        syncAndroidKeepAlive(snap, st.clockOffsetMs, ctx.getFocusedSmallTaskId());
      }
      ctx.toast(next ? "已开启防休眠断连增强" : "已关闭防休眠断连增强");
      renderMoreView(container, segment, ctx);
    });

    container.querySelector("#bgBattery")?.addEventListener("click", () => {
      const ok = requestAndroidBatteryExemption();
      if (!ok) {
        ctx.toast("请在系统应用设置中将电池策略设为「无限制」");
      }
    });

    container.querySelector("#bgNotif")?.addEventListener("click", () => {
      requestAndroidNotificationPermission();
    });

    container.querySelector("#bgAlarm")?.addEventListener("click", () => {
      const ok = requestAndroidExactAlarmPermission();
      if (!ok) {
        ctx.toast("请在系统应用设置中开启精准闹钟权限");
      }
    });

    container.querySelector("#bgAppSettings")?.addEventListener("click", () => {
      const ok = openAndroidAppSettings();
      if (!ok) {
        ctx.toast("无法打开系统应用设置页");
      }
    });
  }

  container.querySelector("#sOff")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("每日换日时间", offsetOptions, String(s.day_start_offset_seconds), (val) => {
      const n = Number(val);
      if (n !== s.day_start_offset_seconds) {
        void ctx.runWrite(() => ctx.store.patchSettings({ day_start_offset_seconds: n }), "已更新每日换日时间");
      }
    });
  });

  container.querySelector("#sTz")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("服务端时区", tzOptions, s.timezone, (val) => {
      if (val !== s.timezone) {
        void ctx.runWrite(() => ctx.store.patchSettings({ timezone: val }), "已更新时区");
      }
    });
  });

  container.querySelector("#sBrk")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("默认休息时长", breakOptions, String(s.default_break_secs), (val) => {
      const n = Number(val);
      if (n !== s.default_break_secs) {
        void ctx.runWrite(() => ctx.store.patchSettings({ default_break_secs: n }), "已更新默认休息时长");
      }
    });
  });

  const parseTimerSelect = (v: string): DefaultTaskTimer => {
    if (v.startsWith("fixed:")) {
      return { kind: "fixed_timer", seconds: Number(v.slice(6)) || 1500 };
    }
    return { kind: "stopwatch" };
  };

  container.querySelector("#sTaskTimer")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("无结束时间任务默认计时", taskTimerOptions, taskTimerVal, (val) => {
      if (val !== taskTimerVal) {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ default_task_timer: parseTimerSelect(val) }),
          "已更新任务默认计时",
        );
      }
    });
  });

  container.querySelector("#sSmallTimer")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("零碎待办默认计时", smallTimerOptions, smallTimerVal, (val) => {
      if (val !== smallTimerVal) {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ default_small_tasks_timer: parseTimerSelect(val) }),
          "已更新零碎待办默认计时",
        );
      }
    });
  });

  container.querySelector("#sSmallGoal")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("零碎待办每日时长目标", smallGoalOptions, smallGoalVal, (val) => {
      const n = Number(val);
      const next = n > 0 ? n : null;
      if (next !== (s.small_tasks_daily_goal_secs ?? null)) {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ small_tasks_daily_goal_secs: next }),
          next ? `零碎待办每日目标设为 ${Math.round(next / 60)} 分钟` : "已取消零碎待办每日目标",
        );
      }
    });
  });

  container.querySelector("#sFreeCl")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("自由时间展开清单", freeClOptions, freeClVal, (val) => {
      const next = val || null;
      if (next !== (s.free_time_checklist_id ?? null)) {
        void ctx.runWrite(
          () => ctx.store.patchSettings({ free_time_checklist_id: next }),
          next ? "已绑定自由时间清单" : "已取消绑定自由时间清单",
        );
      }
    });
  });

  container.querySelector("#sQuickQueue")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker("随手记默认队列", quickQueueOptions, quickQueueVal, (val) => {
      if (val !== quickQueueVal) {
        const queue =
          val === "today"
            ? ({ kind: "today" } as const)
            : val === "someday"
              ? ({ kind: "someday" } as const)
              : ({ kind: "tomorrow" } as const);
        void ctx.runWrite(
          () => ctx.store.patchSettings({ default_quick_task_queue: queue }),
          "已更新随手记默认队列",
        );
      }
    });
  });

  container.querySelector("#sHideInactive")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    const next = !s.hide_inactive_goals;
    void ctx.runWrite(
      () => ctx.store.patchSettings({ hide_inactive_goals: next }),
      next ? "非计划日目标将在主页折叠" : "主页展示全部周期目标",
    );
  });

  container.querySelector("#sCalTh")?.addEventListener("click", () => {
    if (!ctx.canWrite()) return;
    ctx.openPicker(
      "日历重要度上主页阈值",
      calThOptions,
      String(s.calendar_importance_threshold),
      (val) => {
        const n = Number(val);
        if (n !== s.calendar_importance_threshold) {
          void ctx.runWrite(
            () => ctx.store.patchSettings({ calendar_importance_threshold: n }),
            "已更新日历重要度阈值并重新分流",
          );
        }
      },
    );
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

  container.querySelector("#sTemplate")?.addEventListener("click", async () => {
    const res = await ctx.runWrite(() => ctx.store.applyStarterTemplate());
    if (res) {
      if (res.goals_created === 0 && res.checklists_created === 0) {
        ctx.toast("推荐模板项目已存在，未重复创建");
      } else {
        ctx.toast(`已导入 ${res.goals_created} 个目标与 ${res.checklists_created} 个清单`);
      }
    }
  });

  container.querySelector("#sBak")?.addEventListener("click", async () => {
    try {
      const data = await ctx.store.api.downloadBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `inpace-backup-${snap.logical_date}.json`;
      a.click();
      URL.revokeObjectURL(url);
      ctx.toast("已导出 JSON 备份");
    } catch (err) {
      ctx.toast(`备份导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  });
}
