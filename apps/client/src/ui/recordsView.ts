import type { IntervalSpan, SnapshotResponse, StatsResponse, TimelineResponse } from "../types/inpace";
import type { RecordsMode, UiContext } from "./context";
import {
  COLOR_JADE,
  COLOR_MIST,
  COLOR_REST,
  COLOR_SAGE,
  COLOR_SAND,
  COLOR_SKY,
  addDaysIso,
  describeIntervalTarget,
  esc,
  findTaskById,
  fmtHHMM,
  fmtMins,
  fmtOffsetRange,
  fmtRelativeDayLabel,
  logicalDateOfMs,
  logicalDayStartMs,
  resolveGoalColor,
} from "./format";

const DAY_MS = 86_400_000;

export type CustomRangeSpec =
  | { kind: "all" }
  | { kind: "range"; fromDate: string; toDate: string };

export class RecordsController {
  mode: RecordsMode = "list";
  daysBack = 7;
  customSpec: CustomRangeSpec = { kind: "all" };

  private timelineCache: TimelineResponse | null = null;
  private statsCache: { key: string; data: StatsResponse } | null = null;
  private loading = false;

  invalidateCaches(): void {
    this.timelineCache = null;
    this.statsCache = null;
  }

  openCustomRangeSheet(ctx: UiContext): void {
    const snap = ctx.store.getState().snapshot;
    const todayIso = snap?.logical_date ?? new Date().toISOString().slice(0, 10);
    const isAll = this.customSpec.kind === "all";
    const defaultFrom =
      this.customSpec.kind === "range" ? this.customSpec.fromDate : addDaysIso(todayIso, -13);
    const defaultTo = this.customSpec.kind === "range" ? this.customSpec.toDate : todayIso;

    const [y, m] = todayIso.split("-").map(Number);
    const thisMonthStart = `${y}-${String(m).padStart(2, "0")}-01`;
    const prevMonthYear = m === 1 ? y - 1 : y;
    const prevMonthNum = m === 1 ? 12 : m - 1;
    const prevMonthDays = new Date(Date.UTC(prevMonthYear, prevMonthNum, 0)).getUTCDate();
    const prevMonthStart = `${prevMonthYear}-${String(prevMonthNum).padStart(2, "0")}-01`;
    const prevMonthEnd = `${prevMonthYear}-${String(prevMonthNum).padStart(2, "0")}-${String(prevMonthDays).padStart(2, "0")}`;
    const last90Start = addDaysIso(todayIso, -89);
    const thisYearStart = `${y}-01-01`;

    ctx.openSheet(
      "自定义统计范围",
      `
        <button class="sheet-opt ${isAll ? "is-sel" : ""}" id="recCustAll" type="button">
          <div>
            <div style="font-weight:500;">全部（全部历史记录）</div>
            <div class="sec-sub">汇总自第一条时间流切点至今的全部投入</div>
          </div>
          <span>${isAll ? "✓" : "›"}</span>
        </button>

        <div class="field" style="margin-top:12px;">
          <span class="field-label">快捷范围</span>
          <div class="pill-pick">
            <button class="chip-btn" data-preset="thisMonth" type="button">本月</button>
            <button class="chip-btn" data-preset="prevMonth" type="button">上月</button>
            <button class="chip-btn" data-preset="90d" type="button">近 90 天</button>
            <button class="chip-btn" data-preset="thisYear" type="button">今年</button>
          </div>
        </div>

        <div class="field-row" style="margin-bottom:12px;">
          <div class="field" style="flex:1; margin:0;">
            <label class="field-label" for="recCustFrom">开始日期</label>
            <input class="inp" id="recCustFrom" type="date" value="${esc(defaultFrom)}" />
          </div>
          <div class="field" style="flex:1; margin:0;">
            <label class="field-label" for="recCustTo">结束日期</label>
            <input class="inp" id="recCustTo" type="date" value="${esc(defaultTo)}" />
          </div>
        </div>

        <button class="btn-fill" id="recCustApply" type="button" style="width:100%;">应用自定义范围</button>
      `,
      (body) => {
        const applySpec = (spec: CustomRangeSpec) => {
          this.customSpec = spec;
          this.mode = "custom";
          this.statsCache = null;
          ctx.closeSheet();
          ctx.refreshRecordsView({ forceFetch: true });
        };

        body.querySelector("#recCustAll")?.addEventListener("click", () => {
          applySpec({ kind: "all" });
        });

        body.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const p = btn.dataset.preset;
            if (p === "thisMonth") {
              applySpec({ kind: "range", fromDate: thisMonthStart, toDate: todayIso });
            } else if (p === "prevMonth") {
              applySpec({ kind: "range", fromDate: prevMonthStart, toDate: prevMonthEnd });
            } else if (p === "90d") {
              applySpec({ kind: "range", fromDate: last90Start, toDate: todayIso });
            } else if (p === "thisYear") {
              applySpec({ kind: "range", fromDate: thisYearStart, toDate: todayIso });
            }
          });
        });

        body.querySelector("#recCustApply")?.addEventListener("click", () => {
          const fromDate = body.querySelector<HTMLInputElement>("#recCustFrom")!.value.trim();
          const toDate = body.querySelector<HTMLInputElement>("#recCustTo")!.value.trim();
          if (!fromDate || !toDate) {
            ctx.toast("请选择开始和结束日期");
            return;
          }
          if (fromDate > toDate) {
            ctx.toast("开始日期不能晚于结束日期");
            return;
          }
          applySpec({ kind: "range", fromDate, toDate });
        });
      },
    );
  }

  async render(
    titleEl: HTMLElement,
    offsetEl: HTMLElement,
    mainEl: HTMLElement,
    ctx: UiContext,
    opts: { scrollToDate?: string | false; forceFetch?: boolean } = {},
  ): Promise<void> {
    const snap = ctx.store.getState().snapshot;
    if (!snap) {
      mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">正在同步记录...</div></div>`;
      return;
    }

    offsetEl.textContent = fmtOffsetRange(snap.settings.day_start_offset_seconds);

    if (this.mode === "list") {
      titleEl.textContent = "向上滑动查看更早记录";
      await this.renderTimeline(mainEl, snap, ctx, opts);
    } else {
      const label =
        this.mode === "today"
          ? "今日统计"
          : this.mode === "7d"
            ? "近 7 天统计"
            : this.mode === "30d"
              ? "近 30 天统计"
              : this.customSpec.kind === "all"
                ? "全部历史统计"
                : `${this.customSpec.fromDate} ~ ${this.customSpec.toDate}`;
      titleEl.textContent = label;
      await this.renderStats(mainEl, snap, ctx, opts.forceFetch ?? false);
    }
  }

  private async renderTimeline(
    mainEl: HTMLElement,
    snap: SnapshotResponse,
    ctx: UiContext,
    opts: { scrollToDate?: string | false; forceFetch?: boolean },
  ): Promise<void> {
    const fromMs = snap.day_start_ms - (this.daysBack - 1) * DAY_MS;
    const toMs = snap.day_end_ms;

    if (
      opts.forceFetch ||
      !this.timelineCache ||
      this.timelineCache.state_version !== snap.state_version ||
      this.timelineCache.from_ms > fromMs
    ) {
      if (!this.loading) {
        this.loading = true;
        if (!this.timelineCache) {
          mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载时间轴...</div></div>`;
        }
        try {
          this.timelineCache = await ctx.store.api.getTimeline(fromMs, toMs);
        } catch (err) {
          mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载失败：${esc(
            err instanceof Error ? err.message : String(err),
          )}</div></div>`;
          this.loading = false;
          return;
        }
        this.loading = false;
      }
    }

    const timeline = this.timelineCache;
    if (!timeline) return;

    const tz = snap.settings.timezone;
    const offset = snap.settings.day_start_offset_seconds;
    const grouped = new Map<string, IntervalSpan[]>();

    for (const sp of timeline.spans) {
      const dayKey = logicalDateOfMs(sp.start_ms, tz, offset);
      const list = grouped.get(dayKey) ?? [];
      list.push(sp);
      grouped.set(dayKey, list);
    }

    const dayKeys = Array.from(grouped.keys()).sort();
    const spanById = new Map<string, IntervalSpan>();

    let html = `
      <div style="display:flex; justify-content:center; margin-bottom:2px;">
        <button class="chip-btn" id="tlLoadMore" type="button">加载更早 7 天（当前 ${this.daysBack} 天）</button>
      </div>
      <div class="tl-sheet glass">
    `;

    if (!dayKeys.length) {
      html += `<div class="empty-row">该时间范围内暂无记录</div>`;
    } else {
      for (const dayKey of dayKeys) {
        const list = grouped.get(dayKey)!;
        html += `<div class="tl-day-divider" id="tlDay_${esc(dayKey)}">${esc(
          fmtRelativeDayLabel(dayKey, snap.logical_date),
        )}</div>`;
        for (const sp of list) {
          spanById.set(`${sp.interval.id}_${sp.start_ms}`, sp);
          const meta = describeIntervalTarget(sp.interval.target, snap);
          const mins = Math.max(1, Math.round(sp.duration_ms / 60_000));
          const durLabel =
            sp.duration_ms < 60_000
              ? `${Math.max(0, Math.round(sp.duration_ms / 1000))}s`
              : fmtMins(mins);
          const h = Math.round(Math.min(168, Math.max(22, 16 + Math.pow(mins, 0.76) * 2.0)));
          const glow = meta.isRest ? "transparent" : `${meta.color}55`;
          const startStr = fmtHHMM(sp.start_ms, tz);
          const key = `${sp.interval.id}_${sp.start_ms}`;
          html += `
            <button class="tl-span" data-sp="${esc(key)}" type="button" data-w="1">
              <span class="tl-time">${esc(startStr)}</span>
              <span class="tl-rod" style="height:${h}px; background:${meta.color}; --rod-glow:${glow};"></span>
              <div class="tl-info">
                <div class="tl-name">${esc(meta.title)}</div>
                ${sp.interval.note ? `<div class="tl-memo">${esc(sp.interval.note)}</div>` : ""}
              </div>
              <span class="tl-len">${esc(durLabel)}</span>
            </button>
          `;
        }
      }
    }

    html += `</div>`;
    mainEl.innerHTML = html;

    mainEl.querySelector("#tlLoadMore")?.addEventListener("click", () => {
      this.daysBack += 7;
      ctx.refreshRecordsView({ scrollToDate: false });
    });

    mainEl.querySelectorAll<HTMLButtonElement>("[data-sp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!ctx.canWrite()) return;
        const sp = spanById.get(btn.dataset.sp!);
        if (!sp) return;
        const meta = describeIntervalTarget(sp.interval.target, snap);
        const startStr = fmtHHMM(sp.start_ms, tz);
        ctx.openSheet(
          `备注 · ${meta.title} (${startStr})`,
          `
            <textarea class="txt" id="spNoteEd" placeholder="添加或修改该段备注...">${esc(sp.interval.note)}</textarea>
            <button class="btn-fill" id="spNoteSv" type="button" style="width:100%; margin-top:10px;">保存备注</button>
          `,
          (body) => {
            body.querySelector("#spNoteSv")?.addEventListener("click", async () => {
              const note = body.querySelector<HTMLTextAreaElement>("#spNoteEd")!.value.trim();
              const ok = await ctx.runWrite(
                () => ctx.store.updateIntervalNote(sp.interval.id, note),
                "备注已更新",
              );
              if (ok) {
                this.invalidateCaches();
                ctx.closeSheet();
                ctx.refreshRecordsView({ scrollToDate: false });
              }
            });
          },
        );
      });
    });

    if (opts.scrollToDate !== false) {
      const targetDay = opts.scrollToDate || snap.logical_date;
      requestAnimationFrame(() => {
        const anchor = document.getElementById(`tlDay_${targetDay}`);
        if (anchor) {
          anchor.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "start" });
        }
      });
    }
  }

  private async renderStats(
    mainEl: HTMLElement,
    snap: SnapshotResponse,
    ctx: UiContext,
    forceFetch: boolean,
  ): Promise<void> {
    const tz = snap.settings.timezone;
    const offset = snap.settings.day_start_offset_seconds;

    let cacheKey: string;
    let fetcher: () => Promise<StatsResponse>;

    if (this.mode === "custom" && this.customSpec.kind === "all") {
      cacheKey = `custom_all_${snap.state_version}`;
      fetcher = () => ctx.store.api.getStatsAll();
    } else if (this.mode === "custom" && this.customSpec.kind === "range") {
      const fromMs = logicalDayStartMs(this.customSpec.fromDate, tz, offset);
      const toMs = logicalDayStartMs(addDaysIso(this.customSpec.toDate, 1), tz, offset);
      cacheKey = `custom_${this.customSpec.fromDate}_${this.customSpec.toDate}_${snap.state_version}`;
      fetcher = () => ctx.store.api.getStats(fromMs, toMs);
    } else {
      const spanDays = this.mode === "today" ? 1 : this.mode === "7d" ? 7 : 30;
      const fromMs = snap.day_start_ms - (spanDays - 1) * DAY_MS;
      const toMs = snap.day_end_ms;
      cacheKey = `${this.mode}_${snap.state_version}_${fromMs}`;
      fetcher = () => ctx.store.api.getStats(fromMs, toMs);
    }

    if (forceFetch || !this.statsCache || this.statsCache.key !== cacheKey) {
      if (!this.statsCache) {
        mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载统计...</div></div>`;
      }
      try {
        const data = await fetcher();
        this.statsCache = { key: cacheKey, data };
      } catch (err) {
        mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载失败：${esc(
          err instanceof Error ? err.message : String(err),
        )}</div></div>`;
        return;
      }
    }

    const stats = this.statsCache.data;
    let rangeTitle: string;
    if (this.mode === "today") {
      rangeTitle = `今日统计 (${addDaysIso(snap.logical_date, 0)})`;
    } else if (this.mode === "7d") {
      rangeTitle = "近 7 天统计";
    } else if (this.mode === "30d") {
      rangeTitle = "近 30 天统计";
    } else if (this.customSpec.kind === "all") {
      const sinceIso = logicalDateOfMs(stats.from_ms, tz, offset);
      rangeTitle = `全部历史统计 · 自 ${sinceIso} 起`;
    } else {
      rangeTitle = `自定义统计 (${this.customSpec.fromDate} ~ ${this.customSpec.toDate})`;
    }

    interface Row {
      key: string;
      name: string;
      secs: number;
      cnt: number;
      color: string;
      notes: { note: string; duration_secs: number; count: number }[];
    }

    const goalRows: Row[] = [];
    const taskRows: Row[] = [];
    const otherRows: Row[] = [];

    for (const entry of stats.entries) {
      if (entry.duration_secs <= 0 && entry.launch_count === 0) continue;
      const notes = entry.notes ?? [];
      const key = `${entry.target_kind}_${entry.target_id ?? "sys"}`;
      if (entry.target_kind === "goal") {
        const idx = snap.goals.findIndex((g) => g.goal.id === entry.target_id);
        const g = idx >= 0 ? snap.goals[idx].goal : null;
        goalRows.push({
          key,
          name: g ? g.name : "已删除目标",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: resolveGoalColor(g?.color, Math.max(0, idx)),
          notes,
        });
      } else if (entry.target_kind === "task") {
        const t = entry.target_id ? findTaskById(snap, entry.target_id) : null;
        taskRows.push({
          key,
          name: t ? t.title : "独立任务",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_SKY,
          notes,
        });
      } else if (entry.target_kind === "small_tasks") {
        taskRows.push({
          key,
          name: "零碎待办",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_SAND,
          notes,
        });
      } else if (entry.target_kind === "break") {
        otherRows.push({
          key,
          name: "休息",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_MIST,
          notes,
        });
      } else if (entry.target_kind === "free_time") {
        otherRows.push({
          key,
          name: "自由时间",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_SAGE,
          notes,
        });
      }
    }

    const totalGoalSecs = goalRows.reduce((a, b) => a + b.secs, 0);
    const totalTaskSecs = taskRows.reduce((a, b) => a + b.secs, 0);
    const allMax = Math.max(...[...goalRows, ...taskRows, ...otherRows].map((r) => r.secs), 1);

    const fmtCompactSec = (secs: number) =>
      secs < 60 ? `${secs}s` : fmtMins(Math.round(secs / 60));

    const renderGroup = (title: string, sub: string, list: Row[], emptyText: string) => `
      <div class="sec-title" style="margin-top:4px;"><span>${esc(title)}</span><span class="sec-sub">${esc(sub)}</span></div>
      <div class="card-list glass">
        ${
          list.length
            ? list
                .map((r) => {
                  const pct = Math.max(3, Math.round((r.secs / allMax) * 100));
                  const minsLabel = fmtCompactSec(r.secs);
                  const hasNotes = r.notes.length > 0;
                  return `
                    <div class="stat-row ${hasNotes ? "stat-row--expandable" : ""}" ${hasNotes ? `data-stat-toggle="${esc(r.key)}"` : ""}>
                      <div class="stat-head">
                        <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:flex; align-items:center; gap:6px;">
                          <span>${esc(r.name)}</span>
                          ${hasNotes ? `<span class="badge">${r.notes.length} 备注 ⌄</span>` : ""}
                        </span>
                        <span style="font-family:var(--font-mono); font-size:12px; color:var(--ink-2); flex-shrink:0;">${minsLabel} · ${r.cnt}次</span>
                      </div>
                      <div class="stat-track"><i style="width:${pct}%; background:${r.color || COLOR_JADE};"></i></div>
                      ${
                        hasNotes
                          ? `
                        <div class="stat-notes" data-stat-notes="${esc(r.key)}" style="display:none;">
                          ${r.notes
                            .map((n) => {
                              const nPct =
                                r.secs > 0 ? Math.max(1, Math.round((n.duration_secs / r.secs) * 100)) : 0;
                              return `
                                <div class="stat-note-row">
                                  <span class="stat-note-text">${esc(n.note)}</span>
                                  <span class="stat-note-val">${fmtCompactSec(n.duration_secs)} (${nPct}%)</span>
                                </div>
                              `;
                            })
                            .join("")}
                        </div>
                      `
                          : ""
                      }
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">${esc(emptyText)}</div>`
        }
      </div>
    `;

    const focusMins = Math.round((totalGoalSecs + totalTaskSecs) / 60);
    const goalMins = Math.round(totalGoalSecs / 60);
    const taskMins = Math.round(totalTaskSecs / 60);

    mainEl.innerHTML = `
      <div class="tl-sheet glass" style="gap:4px; padding:14px 16px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <div style="font-size:12px; color:var(--ink-3);">${esc(rangeTitle)} · 有效投入</div>
          ${
            this.mode === "custom"
              ? `<button class="chip-btn is-on" id="recCustEdit" type="button" style="height:24px; padding:0 9px;">修改范围</button>`
              : ""
          }
        </div>
        <div style="font-family:var(--font-mono); font-size:24px; font-weight:600; color:var(--ink-1);">${fmtMins(focusMins)}</div>
        <div style="font-size:12px; color:var(--ink-2);">目标 ${fmtMins(goalMins)} · 独立任务 ${fmtMins(taskMins)}</div>
      </div>
      ${renderGroup("目标（Goals）", fmtMins(goalMins), goalRows, "暂无目标投入")}
      ${renderGroup("任务（Tasks）", fmtMins(taskMins), taskRows, "暂无任务投入")}
      ${renderGroup("休息与空闲", "", otherRows.map((r) => ({ ...r, color: COLOR_REST })), "暂无记录")}
    `;

    mainEl.querySelector("#recCustEdit")?.addEventListener("click", () => {
      this.openCustomRangeSheet(ctx);
    });

    mainEl.querySelectorAll<HTMLElement>("[data-stat-toggle]").forEach((row) => {
      row.addEventListener("click", () => {
        const key = row.dataset.statToggle!;
        const box = mainEl.querySelector<HTMLElement>(`[data-stat-notes="${CSS.escape(key)}"]`);
        if (!box) return;
        const open = box.style.display !== "none";
        box.style.display = open ? "none" : "flex";
        row.classList.toggle("is-open", !open);
      });
    });
  }
}
