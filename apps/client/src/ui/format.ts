import { formatDuration } from "../timer/clock";
import type {
  CalendarMarker,
  IntervalTarget,
  PausedTarget,
  Repeating,
  RepeatingRule,
  SnapshotResponse,
  Task,
  TimerState,
  Weekday,
} from "../types/inpace";

export const PALETTE = [
  { name: "翡翠", hex: "#6ad6a8" },
  { name: "雾青", hex: "#7ecbd4" },
  { name: "暖砂", hex: "#e3c27d" },
  { name: "松灰", hex: "#8fb8a6" },
  { name: "晴蓝", hex: "#89c2d9" },
  { name: "绯粉", hex: "#eb8c8c" },
] as const;

export const COLOR_JADE = "#6ad6a8";
export const COLOR_MIST = "#7ecbd4";
export const COLOR_SAND = "#e3c27d";
export const COLOR_SAGE = "#8fb8a6";
export const COLOR_SKY = "#89c2d9";
export const COLOR_REST = "rgba(208, 232, 224, 0.34)";

export const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: "一",
  tue: "二",
  wed: "三",
  thu: "四",
  fri: "五",
  sat: "六",
  sun: "日",
};

export const ALL_WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtMins(totalMinutes: number): string {
  const m = Math.max(0, Math.round(totalMinutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

export function fmtSecsCompact(totalSecs: number): string {
  const s = Math.max(0, Math.floor(totalSecs));
  if (s < 60) return `${s}s`;
  return fmtMins(Math.round(s / 60));
}

export function fmtOffsetRange(offsetSecs: number): string {
  const h = Math.floor(offsetSecs / 3600) % 24;
  const e = (h + 23) % 24;
  const p = (n: number) => String(n).padStart(2, "0");
  return offsetSecs === 0 ? "00:00 – 23:59" : `${p(h)}:00 – 次日 ${p(e)}:59`;
}

export function fmtHHMM(tsMs: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: timeZone || undefined,
    }).format(new Date(tsMs));
  } catch {
    const d = new Date(tsMs);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
}

export function fmtLogicalDateCn(isoDate: string): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return isoDate;
  }
  const [y, m, d] = parts;
  const wkNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const wk = wkNames[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}月${d}日 · ${wk}`;
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function fmtRelativeDayLabel(isoDate: string, todayIso: string): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3) return isoDate;
  const [, m, d] = parts;
  if (isoDate === todayIso) return `${m}月${d}日 · 今天`;
  if (isoDate === addDaysIso(todayIso, 1)) return `${m}月${d}日 · 明天`;
  if (isoDate === addDaysIso(todayIso, 2)) return `${m}月${d}日 · 后天`;
  if (isoDate === addDaysIso(todayIso, -1)) return `${m}月${d}日 · 昨天`;
  if (isoDate === addDaysIso(todayIso, -2)) return `${m}月${d}日 · 前天`;
  return fmtLogicalDateCn(isoDate);
}

/**
 * Computes the civil date string (`YYYY-MM-DD`) of a Unix ms timestamp in `timeZone`.
 */
export function civilDateOfMs(tsMs: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone,
    }).formatToParts(new Date(tsMs));
    const y = parts.find((p) => p.type === "year")?.value ?? "1970";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    const d = parts.find((p) => p.type === "day")?.value ?? "01";
    return `${y}-${m}-${d}`;
  } catch {
    const d = new Date(tsMs);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
}

/**
 * Computes the logical date string (`YYYY-MM-DD`) of a Unix ms timestamp using
 * `timeZone` and `dayStartOffsetSecs` (matching `inpace-core::time::logical_date`).
 */
export function logicalDateOfMs(
  tsMs: number,
  timeZone: string,
  dayStartOffsetSecs: number,
): string {
  return civilDateOfMs(tsMs - dayStartOffsetSecs * 1000, timeZone);
}

/**
 * Converts a civil wall-clock date (`YYYY-MM-DD`) + `offsetSecs` in `timeZone` to a Unix ms timestamp.
 */
export function logicalDayStartMs(
  isoDate: string,
  timeZone: string,
  dayStartOffsetSecs: number,
): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  const hh = Math.floor(dayStartOffsetSecs / 3600) % 24;
  const mm = Math.floor((dayStartOffsetSecs % 3600) / 60);
  const ss = dayStartOffsetSecs % 60;
  const targetUtcWall = Date.UTC(y, m - 1, d, hh, mm, ss);
  try {
    let guess = targetUtcWall;
    const fmt = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZone,
    });
    for (let i = 0; i < 2; i++) {
      const parts = fmt.formatToParts(new Date(guess));
      const py = Number(parts.find((p) => p.type === "year")?.value ?? y);
      const pm = Number(parts.find((p) => p.type === "month")?.value ?? m);
      const pd = Number(parts.find((p) => p.type === "day")?.value ?? d);
      const phRaw = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
      const ph = phRaw === 24 ? 0 : phRaw;
      const pmin = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
      const psec = Number(parts.find((p) => p.type === "second")?.value ?? 0);
      const observedWall = Date.UTC(py, pm - 1, pd, ph, pmin, psec);
      const diff = targetUtcWall - observedWall;
      if (diff === 0) break;
      guess += diff;
    }
    return guess;
  } catch {
    return new Date(y, m - 1, d, hh, mm, ss).getTime();
  }
}

/**
 * Resolves the civil calendar date (`YYYY-MM-DD`) a Task belongs to for Calendar & Upcoming views.
 */
export function taskCalendarDate(
  task: Task,
  timeZone: string,
  todayIso: string,
): string | null {
  if (task.start_at_ms !== null) {
    return civilDateOfMs(task.start_at_ms, timeZone);
  }
  if (task.due_at_ms !== null) {
    return civilDateOfMs(task.due_at_ms, timeZone);
  }
  if (task.due_date) {
    return task.due_date;
  }
  if (task.occurrence_date) {
    return task.occurrence_date;
  }
  if (task.source.kind === "local" && task.status === "open") {
    if (task.queue.kind === "today") return todayIso;
    if (task.queue.kind === "tomorrow") return addDaysIso(todayIso, 1);
  }
  return null;
}

export function markerMatchesDate(
  marker: CalendarMarker,
  isoDate: string,
  timeZone: string,
): boolean {
  if (marker.start_date) {
    if (marker.end_date && marker.end_date > marker.start_date) {
      return isoDate >= marker.start_date && isoDate < marker.end_date;
    }
    return marker.start_date === isoDate;
  }
  if (marker.start_at_ms !== null) {
    const startIso = civilDateOfMs(marker.start_at_ms, timeZone);
    if (marker.end_at_ms !== null && marker.end_at_ms > marker.start_at_ms) {
      const endIso = civilDateOfMs(marker.end_at_ms - 1, timeZone);
      return isoDate >= startIso && isoDate <= endIso;
    }
    return startIso === isoDate;
  }
  return false;
}

const JS_DAY_TO_WEEKDAY: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function repeatingMatchesDate(rep: Repeating, isoDate: string): boolean {
  if (!rep.enabled) return false;
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return false;
  const [y, m, d] = parts;
  const dtMs = Date.UTC(y, m - 1, d);
  const rule = rep.rule;
  switch (rule.kind) {
    case "every_n_days": {
      const ap = rule.anchor_date.split("-").map(Number);
      if (ap.length !== 3 || rule.interval_days <= 0) return false;
      const anchorMs = Date.UTC(ap[0], ap[1] - 1, ap[2]);
      if (dtMs < anchorMs) return false;
      const diffDays = Math.round((dtMs - anchorMs) / 86_400_000);
      return diffDays % rule.interval_days === 0;
    }
    case "days_of_week": {
      const wd = JS_DAY_TO_WEEKDAY[new Date(dtMs).getUTCDay()];
      return rule.days.includes(wd);
    }
    case "days_of_month": {
      if (rule.days.includes(d)) return true;
      if (rule.last_day) {
        const lastDayOfMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
        return d === lastDayOfMonth;
      }
      return false;
    }
    case "days_of_year":
      return rule.dates.some((x) => x.month === m && x.day === d);
  }
}

export function fmtShortMonthDay(isoDate: string, todayIso?: string): string {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return isoDate;
  const [y, m, d] = parts;
  if (todayIso && todayIso.slice(0, 4) !== String(y)) {
    return `${y}年${m}月${d}日`;
  }
  return `${m}月${d}日`;
}

export function fmtTaskSchedule(
  task: Task,
  timeZone?: string,
  todayIso?: string,
): string | null {
  const tz = timeZone || "UTC";
  const prefixDate = (iso: string): string => {
    if (todayIso && iso === todayIso) return "";
    return `${fmtShortMonthDay(iso, todayIso)} `;
  };

  if (task.start_at_ms !== null && task.end_at_ms !== null && !task.all_day) {
    const iso = civilDateOfMs(task.start_at_ms, tz);
    return `${prefixDate(iso)}${fmtHHMM(task.start_at_ms, tz)} – ${fmtHHMM(task.end_at_ms, tz)}`;
  }
  if (task.start_at_ms !== null && !task.all_day) {
    const iso = civilDateOfMs(task.start_at_ms, tz);
    return `${prefixDate(iso)}${fmtHHMM(task.start_at_ms, tz)}`;
  }
  if (task.due_at_ms !== null) {
    const iso = civilDateOfMs(task.due_at_ms, tz);
    return `${prefixDate(iso)}截止 ${fmtHHMM(task.due_at_ms, tz)}`;
  }
  if (task.due_date) {
    const label = fmtShortMonthDay(task.due_date, todayIso);
    return task.all_day ? `${label} · 全天` : label;
  }
  if (task.start_at_ms !== null && task.all_day) {
    const iso = civilDateOfMs(task.start_at_ms, tz);
    return `${fmtShortMonthDay(iso, todayIso)} · 全天`;
  }
  return null;
}

export function fmtTimerStateBrief(state: TimerState): string {
  switch (state.kind) {
    case "timer":
      return `剩 ${formatDuration(state.duration_secs)}`;
    case "overdue":
      return `已超时 +${formatDuration(state.overdue_secs)}`;
    case "stopwatch":
      return `已进行 ${formatDuration(state.start_secs)}`;
  }
}

export function fmtRepeatingRule(rule: RepeatingRule): string {
  switch (rule.kind) {
    case "every_n_days":
      return rule.interval_days === 1 ? "每天" : `每 ${rule.interval_days} 天`;
    case "days_of_week":
      return rule.days.length === 7
        ? "每天"
        : `每周${rule.days.map((d) => WEEKDAY_LABELS[d]).join("、")}`;
    case "days_of_month": {
      const parts = rule.days.map((d) => `${d}日`);
      if (rule.last_day) parts.push("月末");
      return `每月 ${parts.join("、")}`;
    }
    case "days_of_year":
      return `每年 ${rule.dates.map((x) => `${x.month}/${x.day}`).join("、")}`;
  }
}

export function resolveGoalColor(color: string | undefined, fallbackIdx = 0): string {
  if (color && /^#[0-9a-fA-F]{3,8}$/.test(color.trim())) {
    return color.trim();
  }
  return PALETTE[fallbackIdx % PALETTE.length].hex;
}

export function findTaskById(snapshot: SnapshotResponse | null, taskId: string): Task | null {
  if (!snapshot) return null;
  for (const list of [snapshot.home_tasks, snapshot.small_tasks, snapshot.other_tasks]) {
    const found = list.find((t) => t.task.id === taskId);
    if (found) return found.task;
  }
  return null;
}

export function describePausedTarget(
  target: PausedTarget,
  snapshot: SnapshotResponse | null,
): { title: string; color: string } {
  switch (target.kind) {
    case "goal": {
      const idx = snapshot?.goals.findIndex((g) => g.goal.id === target.goal_id) ?? -1;
      const g = idx >= 0 && snapshot ? snapshot.goals[idx].goal : null;
      return {
        title: g ? g.name : "已删除的目标",
        color: resolveGoalColor(g?.color, Math.max(0, idx)),
      };
    }
    case "task": {
      const t = findTaskById(snapshot, target.task_id);
      return { title: t ? t.title : "已删除的任务", color: COLOR_SKY };
    }
    case "small_tasks":
      return { title: "零碎待办", color: COLOR_SAND };
    case "free_time":
      return { title: "自由时间", color: COLOR_REST };
  }
}

export function describeIntervalTarget(
  target: IntervalTarget,
  snapshot: SnapshotResponse | null,
): { title: string; color: string; isRest: boolean } {
  switch (target.kind) {
    case "goal": {
      const idx = snapshot?.goals.findIndex((g) => g.goal.id === target.goal_id) ?? -1;
      const g = idx >= 0 && snapshot ? snapshot.goals[idx].goal : null;
      return {
        title: g ? g.name : "已删除的目标",
        color: resolveGoalColor(g?.color, Math.max(0, idx)),
        isRest: false,
      };
    }
    case "task": {
      const t = findTaskById(snapshot, target.task_id);
      return { title: t ? t.title : "任务", color: COLOR_SKY, isRest: false };
    }
    case "small_tasks":
      return { title: "零碎待办", color: COLOR_SAND, isRest: false };
    case "free_time":
      return { title: "自由时间", color: COLOR_REST, isRest: true };
    case "break":
      return { title: "休息中", color: COLOR_REST, isRest: true };
  }
}
