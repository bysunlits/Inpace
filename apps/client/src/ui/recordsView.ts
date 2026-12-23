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
  resolveGoalColor,
} from "./format";

const DAY_MS = 86_400_000;

export class RecordsController {
  mode: RecordsMode = "list";
  daysBack = 7;
  selectedDateIso: string | null = null;
  calYear: number | null = null;
  calMonth: number | null = null; // 1..12

  private timelineCache: TimelineResponse | null = null;
  private monthTimelineCache: { key: string; data: TimelineResponse } | null = null;
  private statsCache: { key: string; data: StatsResponse } | null = null;
  private loading = false;

  invalidateCaches(): void {
    this.timelineCache = null;
    this.monthTimelineCache = null;
    this.statsCache = null;
  }

  private ensureDateDefaults(snap: SnapshotResponse): void {
    if (!this.selectedDateIso) {
      this.selectedDateIso = snap.logical_date;
    }
    if (this.calYear === null || this.calMonth === null) {
      const [y, m] = snap.logical_date.split("-").map(Number);
      this.calYear = y || new Date().getFullYear();
      this.calMonth = m || new Date().getMonth() + 1;
    }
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
    this.ensureDateDefaults(snap);

    offsetEl.textContent = fmtOffsetRange(snap.settings.day_start_offset_seconds);

    if (this.mode === "list") {
      titleEl.textContent = "向上滑动查看更早记录";
      await this.renderTimeline(mainEl, snap, ctx, opts);
    } else if (this.mode === "calendar") {
      titleEl.textContent = `${this.calYear}年${this.calMonth}月`;
      await this.renderCalendar(mainEl, snap, ctx, opts.forceFetch ?? false);
    } else {
      const label =
        this.mode === "today" ? "今日统计" : this.mode === "7d" ? "近 7 天统计" : "近 30 天统计";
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
          const durLabel = sp.duration_ms < 60_000 ? `${Math.max(0, Math.round(sp.duration_ms / 1000))}s` : fmtMins(mins);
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
      const targetDay = opts.scrollToDate || this.selectedDateIso || snap.logical_date;
      requestAnimationFrame(() => {
        const anchor = document.getElementById(`tlDay_${targetDay}`);
        if (anchor) {
          anchor.scrollIntoView({ behavior: "instant" as ScrollBehavior, block: "start" });
        }
      });
    }
  }

  private async renderCalendar(
    mainEl: HTMLElement,
    snap: SnapshotResponse,
    ctx: UiContext,
    forceFetch: boolean,
  ): Promise<void> {
    const year = this.calYear!;
    const month = this.calMonth!;
    const monthKey = `${year}-${String(month).padStart(2, "0")}_${snap.state_version}`;

    // Query generous range covering the whole month with timezone/day_start buffer.
    const firstUtc = Date.UTC(year, month - 1, 1) - DAY_MS;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const lastUtc = Date.UTC(year, month - 1, daysInMonth + 1) + DAY_MS;

    if (forceFetch || !this.monthTimelineCache || this.monthTimelineCache.key !== monthKey) {
      if (!this.monthTimelineCache) {
        mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载月历记录...</div></div>`;
      }
      try {
        const data = await ctx.store.api.getTimeline(firstUtc, lastUtc);
        this.monthTimelineCache = { key: monthKey, data };
      } catch (err) {
        mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载失败：${esc(
          err instanceof Error ? err.message : String(err),
        )}</div></div>`;
        return;
      }
    }

    const tz = snap.settings.timezone;
    const offset = snap.settings.day_start_offset_seconds;
    const byDay = new Map<string, IntervalSpan[]>();
    for (const sp of this.monthTimelineCache.data.spans) {
      const dk = logicalDateOfMs(sp.start_ms, tz, offset);
      const arr = byDay.get(dk) ?? [];
      arr.push(sp);
      byDay.set(dk, arr);
    }

    const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun
    let cells = "";
    for (let i = 0; i < firstWeekday; i++) {
      cells += `<div class="cal-cell is-blank"></div>`;
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const list = byDay.get(iso) ?? [];
      const colors: string[] = [];
      for (const sp of list) {
        const m = describeIntervalTarget(sp.interval.target, snap);
        if (!m.isRest && !colors.includes(m.color)) {
          colors.push(m.color);
          if (colors.length >= 3) break;
        }
      }
      const dots = colors.length
        ? `<span class="cal-dots">${colors.map((c) => `<i style="background:${c};"></i>`).join("")}</span>`
        : `<span class="cal-dots"></span>`;
      const selClass = iso === this.selectedDateIso ? "is-sel" : "";
      const todayClass = iso === snap.logical_date ? "is-today" : "";
      cells += `<button class="cal-cell ${selClass} ${todayClass}" data-cd="${iso}" type="button"><span>${d}</span>${dots}</button>`;
    }

    const selIso = this.selectedDateIso!;
    const selList = byDay.get(selIso) ?? [];
    const totalFocusMins = Math.round(
      selList
        .filter((sp) => !describeIntervalTarget(sp.interval.target, snap).isRest)
        .reduce((acc, sp) => acc + sp.duration_ms, 0) / 60_000,
    );

    const selMarkers = snap.calendar_markers.filter((m) => {
      if (m.start_date) {
        return m.end_date ? selIso >= m.start_date && selIso < m.end_date : m.start_date === selIso;
      }
      return false;
    });

    mainEl.innerHTML = `
      <div class="tl-sheet glass" style="gap:10px; margin-bottom:12px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div style="display:flex; align-items:center; gap:8px;">
            <button class="chip-btn" id="calPrev" type="button" style="height:26px; padding:0 9px;">‹</button>
            <span style="font-size:13.5px; font-weight:600;">${year} 年 ${month} 月</span>
            <button class="chip-btn" id="calNext" type="button" style="height:26px; padding:0 9px;">›</button>
          </div>
          <span class="sec-sub">当日专注 ${fmtMins(totalFocusMins)}</span>
        </div>
        <div class="cal-wk"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
        <div class="cal-days">${cells}</div>
      </div>

      <div class="card-list glass">
        <div class="set-row">
          <div>
            <span style="font-weight:600;">${esc(fmtRelativeDayLabel(selIso, snap.logical_date))}</span>
            ${selMarkers.map((m) => `<span class="badge badge--sand" style="margin-left:6px;">${esc(m.title)}</span>`).join("")}
          </div>
          <button class="chip-btn is-on" id="jumpTlBtn" type="button">在时间轴查看</button>
        </div>
        ${
          selList.length
            ? selList
                .map((sp) => {
                  const meta = describeIntervalTarget(sp.interval.target, snap);
                  const mins = Math.max(1, Math.round(sp.duration_ms / 60_000));
                  return `
                    <div class="set-row" style="padding:10px 15px;">
                      <div style="display:flex; align-items:center; gap:9px; min-width:0;">
                        <span class="tile-dot" style="background:${meta.color};"></span>
                        <span style="font-size:13px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(fmtHHMM(sp.start_ms, tz))} · ${esc(meta.title)}</span>
                      </div>
                      <span style="font-family:var(--font-mono); font-size:12px; color:var(--ink-3); flex-shrink:0;">${fmtMins(mins)}</span>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">该日暂无活动记录</div>`
        }
      </div>
    `;

    mainEl.querySelector("#calPrev")?.addEventListener("click", () => {
      if (this.calMonth === 1) {
        this.calYear = year - 1;
        this.calMonth = 12;
      } else {
        this.calMonth = month - 1;
      }
      ctx.refreshRecordsView();
    });

    mainEl.querySelector("#calNext")?.addEventListener("click", () => {
      if (this.calMonth === 12) {
        this.calYear = year + 1;
        this.calMonth = 1;
      } else {
        this.calMonth = month + 1;
      }
      ctx.refreshRecordsView();
    });

    mainEl.querySelectorAll<HTMLButtonElement>("[data-cd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedDateIso = btn.dataset.cd!;
        ctx.refreshRecordsView();
      });
    });

    mainEl.querySelector("#jumpTlBtn")?.addEventListener("click", () => {
      // Ensure timeline window reaches back to selectedDateIso.
      const todayMs = Date.parse(`${snap.logical_date}T00:00:00Z`);
      const selMs = Date.parse(`${selIso}T00:00:00Z`);
      const diffDays = Math.max(1, Math.ceil((todayMs - selMs) / DAY_MS) + 2);
      if (diffDays > this.daysBack) {
        this.daysBack = Math.min(90, diffDays);
      }
      this.mode = "list";
      ctx.refreshRecordsView({ scrollToDate: selIso });
    });
  }

  private async renderStats(
    mainEl: HTMLElement,
    snap: SnapshotResponse,
    ctx: UiContext,
    forceFetch: boolean,
  ): Promise<void> {
    const spanDays = this.mode === "today" ? 1 : this.mode === "7d" ? 7 : 30;
    const fromMs = snap.day_start_ms - (spanDays - 1) * DAY_MS;
    const toMs = snap.day_end_ms;
    const cacheKey = `${this.mode}_${snap.state_version}_${fromMs}`;

    if (forceFetch || !this.statsCache || this.statsCache.key !== cacheKey) {
      if (!this.statsCache) {
        mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载统计...</div></div>`;
      }
      try {
        const data = await ctx.store.api.getStats(fromMs, toMs);
        this.statsCache = { key: cacheKey, data };
      } catch (err) {
        mainEl.innerHTML = `<div class="tl-sheet glass"><div class="empty-row">加载失败：${esc(
          err instanceof Error ? err.message : String(err),
        )}</div></div>`;
        return;
      }
    }

    const stats = this.statsCache.data;
    const rangeTitle =
      this.mode === "today"
        ? `今日统计 (${addDaysIso(snap.logical_date, 0)})`
        : this.mode === "7d"
          ? "近 7 天统计"
          : "近 30 天统计";

    interface Row {
      name: string;
      secs: number;
      cnt: number;
      color: string;
    }

    const goalRows: Row[] = [];
    const taskRows: Row[] = [];
    const otherRows: Row[] = [];

    for (const entry of stats.entries) {
      if (entry.duration_secs <= 0 && entry.launch_count === 0) continue;
      if (entry.target_kind === "goal") {
        const idx = snap.goals.findIndex((g) => g.goal.id === entry.target_id);
        const g = idx >= 0 ? snap.goals[idx].goal : null;
        goalRows.push({
          name: g ? g.name : "已删除目标",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: resolveGoalColor(g?.color, Math.max(0, idx)),
        });
      } else if (entry.target_kind === "task") {
        const t = entry.target_id ? findTaskById(snap, entry.target_id) : null;
        taskRows.push({
          name: t ? t.title : "独立任务",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_SKY,
        });
      } else if (entry.target_kind === "small_tasks") {
        taskRows.push({
          name: "零碎待办",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_SAND,
        });
      } else if (entry.target_kind === "break") {
        otherRows.push({
          name: "休息",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_MIST,
        });
      } else if (entry.target_kind === "free_time") {
        otherRows.push({
          name: "自由时间",
          secs: entry.duration_secs,
          cnt: entry.launch_count,
          color: COLOR_SAGE,
        });
      }
    }

    const totalGoalSecs = goalRows.reduce((a, b) => a + b.secs, 0);
    const totalTaskSecs = taskRows.reduce((a, b) => a + b.secs, 0);
    const allMax = Math.max(...[...goalRows, ...taskRows, ...otherRows].map((r) => r.secs), 1);

    const renderGroup = (title: string, sub: string, list: Row[], emptyText: string) => `
      <div class="sec-title" style="margin-top:4px;"><span>${esc(title)}</span><span class="sec-sub">${esc(sub)}</span></div>
      <div class="card-list glass">
        ${
          list.length
            ? list
                .map((r) => {
                  const pct = Math.max(3, Math.round((r.secs / allMax) * 100));
                  const minsLabel = r.secs < 60 ? `${r.secs}s` : fmtMins(Math.round(r.secs / 60));
                  return `
                    <div class="stat-row">
                      <div class="stat-head">
                        <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(r.name)}</span>
                        <span style="font-family:var(--font-mono); font-size:12px; color:var(--ink-2); flex-shrink:0;">${minsLabel} · ${r.cnt}次</span>
                      </div>
                      <div class="stat-track"><i style="width:${pct}%; background:${r.color || COLOR_JADE};"></i></div>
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
        <div style="font-size:12px; color:var(--ink-3);">${esc(rangeTitle)} · 有效投入</div>
        <div style="font-family:var(--font-mono); font-size:24px; font-weight:600; color:var(--ink-1);">${fmtMins(focusMins)}</div>
        <div style="font-size:12px; color:var(--ink-2);">目标 ${fmtMins(goalMins)} · 独立任务 ${fmtMins(taskMins)}</div>
      </div>
      ${renderGroup("目标（Goals）", fmtMins(goalMins), goalRows, "暂无目标投入")}
      ${renderGroup("任务（Tasks）", fmtMins(taskMins), taskRows, "暂无任务投入")}
      ${renderGroup("休息与空闲", "", otherRows.map((r) => ({ ...r, color: COLOR_REST })), "暂无记录")}
    `;
  }
}
