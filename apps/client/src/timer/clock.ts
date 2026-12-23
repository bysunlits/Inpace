import type { ProjectedTimer, TimerState } from "../types/inpace";

/**
 * Computes `serverNowMs - clientNowMs` to compensate for device clock skew.
 */
export function computeClockOffsetMs(serverNowMs: number, clientNowMs: number = Date.now()): number {
  return serverNowMs - clientNowMs;
}

/**
 * Estimates current authoritative server timestamp from local wall clock + measured offset.
 */
export function estimateServerNowMs(clockOffsetMs: number, clientNowMs: number = Date.now()): number {
  return clientNowMs + clockOffsetMs;
}

/**
 * Locally renders live timer state from `(startMs, estimatedServerNowMs, timerState)`
 * with zero per-second server polling and soft overdue transition at zero.
 */
export function projectTimer(
  startMs: number,
  currentServerNowMs: number,
  state: TimerState,
): ProjectedTimer {
  const elapsedSecs = Math.floor(Math.max(0, currentServerNowMs - startMs) / 1000);
  switch (state.kind) {
    case "timer": {
      if (elapsedSecs < state.duration_secs) {
        return {
          phase: "countdown",
          remaining_secs: state.duration_secs - elapsedSecs,
          duration_secs: state.duration_secs,
          elapsed_secs: elapsedSecs,
        };
      }
      return {
        phase: "overdue",
        overdue_secs: elapsedSecs - state.duration_secs,
        elapsed_secs: elapsedSecs,
      };
    }
    case "overdue":
      return {
        phase: "overdue",
        overdue_secs: state.overdue_secs + elapsedSecs,
        elapsed_secs: elapsedSecs,
      };
    case "stopwatch":
      return {
        phase: "stopwatch",
        display_secs: state.start_secs + elapsedSecs,
        elapsed_secs: elapsedSecs,
      };
  }
}

/**
 * Returns the target Unix ms (in server time) when a countdown timer reaches zero,
 * or `null` if the timer is already overdue or is a stopwatch.
 */
export function computeTimerZeroAtMs(
  startMs: number,
  currentServerNowMs: number,
  state: TimerState,
): number | null {
  if (state.kind !== "timer") {
    return null;
  }
  const zeroAtMs = startMs + state.duration_secs * 1000;
  return zeroAtMs > currentServerNowMs ? zeroAtMs : null;
}

/**
 * Formats seconds as `MM:SS` or `HH:MM:SS`.
 */
export function formatDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}
