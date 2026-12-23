import { describe, expect, it } from "vitest";
import {
  computeClockOffsetMs,
  computeTimerZeroAtMs,
  estimateServerNowMs,
  formatDuration,
  projectTimer,
} from "../src/timer/clock";

describe("timer clock projection", () => {
  it("compensates device clock skew cleanly", () => {
    const offset = computeClockOffsetMs(2_000_000, 1_995_000);
    expect(offset).toBe(5000);
    expect(estimateServerNowMs(offset, 2_000_000)).toBe(2_005_000);
  });

  it("transitions smoothly from countdown to overdue at zero without stopping", () => {
    const start = 1_000_000;
    const spec = { kind: "timer" as const, duration_secs: 60 };

    expect(projectTimer(start, start + 15_000, spec)).toEqual({
      phase: "countdown",
      remaining_secs: 45,
      duration_secs: 60,
      elapsed_secs: 15,
    });

    expect(projectTimer(start, start + 60_000, spec)).toEqual({
      phase: "overdue",
      overdue_secs: 0,
      elapsed_secs: 60,
    });

    expect(projectTimer(start, start + 95_000, spec)).toEqual({
      phase: "overdue",
      overdue_secs: 35,
      elapsed_secs: 95,
    });
  });

  it("computes timer zero timestamp only for active countdowns", () => {
    const start = 1_000_000;
    expect(computeTimerZeroAtMs(start, start + 10_000, { kind: "timer", duration_secs: 60 })).toBe(
      1_060_000,
    );
    expect(computeTimerZeroAtMs(start, start + 70_000, { kind: "timer", duration_secs: 60 })).toBeNull();
    expect(computeTimerZeroAtMs(start, start + 10_000, { kind: "stopwatch", start_secs: 0 })).toBeNull();
  });

  it("formats durations cleanly", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(65)).toBe("01:05");
    expect(formatDuration(3661)).toBe("01:01:01");
  });
});
