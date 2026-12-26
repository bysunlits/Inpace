import { describe, expect, it } from "vitest";
import type { CalendarMarker, Repeating, Task } from "../src/types/inpace";
import {
  fmtShortMonthDay,
  fmtTaskSchedule,
  logicalDayStartMs,
  markerMatchesDate,
  repeatingMatchesDate,
  taskCalendarDate,
} from "../src/ui/format";
import { buildCentered7Days } from "../src/ui/tasksView";

function baseTask(partial: Partial<Task> = {}): Task {
  return {
    id: "t-1",
    title: "Demo task",
    notes: "",
    source: {
      kind: "calendar",
      provider: "aumn_cal",
      item_kind: "event",
      remote_id: "ev-28",
      remote_version: 1,
      remote_priority: 2,
      remote_category: "general",
      remote_list_slug: null,
    },
    is_important: false,
    importance_override: null,
    start_at_ms: null,
    end_at_ms: null,
    due_date: null,
    due_at_ms: null,
    all_day: false,
    queue: { kind: "today" },
    status: "open",
    paused_snapshot: null,
    shortcut_id: null,
    repeating_id: null,
    occurrence_date: null,
    completed_at_ms: null,
    created_at_ms: 0,
    updated_at_ms: 0,
    ...partial,
  };
}

describe("Tasks calendar date resolution and formatting", () => {
  it("places Dec 28 calendar event and todo onto 2026-12-28 in Asia/Shanghai", () => {
    const startDec28 = Date.parse("2026-12-28T06:00:00Z"); // 14:00 Asia/Shanghai
    const endDec28 = Date.parse("2026-12-28T07:30:00Z"); // 15:30 Asia/Shanghai
    const calEvent = baseTask({
      start_at_ms: startDec28,
      end_at_ms: endDec28,
    });
    expect(taskCalendarDate(calEvent, "Asia/Shanghai", "2026-12-24")).toBe("2026-12-28");
    expect(fmtTaskSchedule(calEvent, "Asia/Shanghai", "2026-12-24")).toBe(
      "12月28日 14:00 – 15:30",
    );
    expect(fmtTaskSchedule(calEvent, "Asia/Shanghai", "2026-12-28")).toBe("14:00 – 15:30");

    const calTodo = baseTask({
      due_date: "2026-12-28",
      all_day: true,
    });
    expect(taskCalendarDate(calTodo, "Asia/Shanghai", "2026-12-24")).toBe("2026-12-28");
    expect(fmtTaskSchedule(calTodo, "Asia/Shanghai", "2026-12-24")).toBe("12月28日 · 全天");
    expect(fmtShortMonthDay("2027-01-03", "2026-12-26")).toBe("2027年1月3日");
    expect(fmtShortMonthDay("2026-12-31", "2026-12-26")).toBe("12月31日");
  });

  it("builds a centered 7-day calendar window (-3..+3 around today, including year boundary)", () => {
    expect(buildCentered7Days("2026-12-26")).toEqual([
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
      "2026-12-27",
      "2026-12-28",
      "2026-12-29",
    ]);
    expect(buildCentered7Days("2026-12-31")).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
  });

  it("matches both date-based and timed readonly calendar markers", () => {
    const holiday: CalendarMarker = {
      id: "m-1",
      provider: "aumn_cal",
      remote_id: "h-1",
      title: "Holiday",
      start_at_ms: null,
      end_at_ms: null,
      start_date: "2026-12-25",
      end_date: "2026-12-26",
      all_day: true,
      category: "general",
      updated_at_ms: 0,
    };
    expect(markerMatchesDate(holiday, "2026-12-25", "Asia/Shanghai")).toBe(true);
    expect(markerMatchesDate(holiday, "2026-12-26", "Asia/Shanghai")).toBe(false);

    const timedMarker: CalendarMarker = {
      ...holiday,
      id: "m-2",
      start_date: null,
      end_date: null,
      all_day: false,
      start_at_ms: Date.parse("2026-12-28T02:00:00Z"),
      end_at_ms: Date.parse("2026-12-28T03:00:00Z"),
    };
    expect(markerMatchesDate(timedMarker, "2026-12-28", "Asia/Shanghai")).toBe(true);
    expect(markerMatchesDate(timedMarker, "2026-12-29", "Asia/Shanghai")).toBe(false);
  });

  it("evaluates repeating rules and logicalDayStartMs accurately", () => {
    const rep: Repeating = {
      id: "r-1",
      title: "Monday Sync",
      notes: "",
      is_important: true,
      rule: { kind: "days_of_week", days: ["mon"] },
      shortcut_id: null,
      enabled: true,
      last_materialized_date: null,
      created_at_ms: 0,
      updated_at_ms: 0,
    };
    // 2026-12-28 is Monday
    expect(repeatingMatchesDate(rep, "2026-12-28")).toBe(true);
    expect(repeatingMatchesDate(rep, "2026-12-29")).toBe(false);

    const monthEnd: Repeating = {
      ...rep,
      id: "r-2",
      rule: { kind: "days_of_month", days: [], last_day: true },
    };
    expect(repeatingMatchesDate(monthEnd, "2026-02-28")).toBe(true);
    expect(repeatingMatchesDate(monthEnd, "2026-02-27")).toBe(false);
    expect(repeatingMatchesDate(monthEnd, "2024-02-29")).toBe(true);
    expect(repeatingMatchesDate(monthEnd, "2026-04-30")).toBe(true);

    // 2026-12-24 04:00:00 Asia/Shanghai == 2026-12-23T20:00:00Z
    expect(logicalDayStartMs("2026-12-24", "Asia/Shanghai", 4 * 3600)).toBe(
      Date.parse("2026-12-23T20:00:00Z"),
    );
  });
});
