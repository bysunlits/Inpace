import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAndroidBackgroundStatus,
  syncAndroidKeepAlive,
} from "../src/platform/androidBackground";
import type { SnapshotResponse } from "../src/types/inpace";

function makeSnapshot(overrides?: Partial<SnapshotResponse>): SnapshotResponse {
  return {
    server_now_ms: 1_700_000_060_000,
    state_version: 1,
    logical_date: "2026-12-26",
    day_start_ms: 1_700_000_000_000,
    day_end_ms: 1_700_086_400_000,
    active: {
      interval: {
        id: "int-1",
        time_ms: 1_700_000_000_000,
        target: { kind: "small_tasks" },
        timer_state: { kind: "timer", duration_secs: 900 },
        note: "",
        updated_by: "client",
      },
      projected: {
        phase: "countdown",
        elapsed_secs: 60,
        duration_secs: 900,
        remaining_secs: 840,
      },
    },
    builtin: {
      free_time_secs_today: 0,
      small_tasks_secs_today: 60,
      break_secs_today: 0,
    },
    goals: [],
    home_tasks: [],
    small_tasks: [
      {
        task: {
          id: "t-small-1",
          title: "取快递",
          notes: "",
          source: { kind: "local" },
          is_important: false,
          importance_override: null,
          start_at_ms: null,
          end_at_ms: null,
          due_date: "2026-12-26",
          due_at_ms: null,
          all_day: false,
          queue: { kind: "today" },
          status: "open",
          paused_snapshot: null,
          shortcut_id: null,
          repeating_id: null,
          occurrence_date: null,
          completed_at_ms: null,
          created_at_ms: 1_700_000_000_000,
          updated_at_ms: 1_700_000_000_000,
        },
        placement: "small_tasks",
        tracked_secs_today: 0,
        tracked_secs_total: 0,
      },
    ],
    other_tasks: [],
    calendar_markers: [],
    checklists: [],
    repeatings: [],
    shortcuts: [],
    note_folders: [],
    notes: [],
    settings: {
      day_start_offset_seconds: 0,
      timezone: "Asia/Shanghai",
      default_break_secs: 300,
      default_task_timer: { kind: "stopwatch" },
      default_small_tasks_timer: { kind: "stopwatch" },
      calendar_importance_threshold: 3,
      zen_mode: false,
    },
    ...overrides,
  };
}

describe("androidBackground bridge", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    if ("window" in globalThis) {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it("returns non-Android defaults when bridge is absent", () => {
    const status = getAndroidBackgroundStatus();
    expect(status.isAndroid).toBe(false);
    expect(status.keepAliveEnabled).toBe(false);
    expect(() => syncAndroidKeepAlive(makeSnapshot(), 0, null)).not.toThrow();
  });

  it("reads Android status and syncs focused small task countdown chronometer", () => {
    const syncSpy = vi.fn(() => true);
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_060_000);

    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      InpaceAndroid: {
        getBackgroundStatus: () =>
          JSON.stringify({
            isAndroid: true,
            sdkInt: 35,
            ignoringBatteryOptimizations: true,
            notificationsGranted: true,
            exactAlarmGranted: false,
            keepAliveEnabled: true,
            keepAliveRunning: true,
            wakeLockEnabled: false,
          }),
        requestIgnoreBatteryOptimizations: () => true,
        requestNotificationPermission: () => {},
        requestExactAlarmPermission: () => true,
        openAppDetailsSettings: () => true,
        setKeepAliveEnabled: () => true,
        setWakeLockEnabled: () => true,
        syncKeepAlive: syncSpy,
        stopKeepAlive: () => {},
      },
    };

    const status = getAndroidBackgroundStatus();
    expect(status.isAndroid).toBe(true);
    expect(status.sdkInt).toBe(35);
    expect(status.ignoringBatteryOptimizations).toBe(true);
    expect(status.keepAliveRunning).toBe(true);

    syncAndroidKeepAlive(makeSnapshot(), 0, "t-small-1");
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledWith(
      "零碎待办 · 取快递",
      "专注倒计时中 · 后台保活运行",
      true,
      1_700_000_060_000 + 840_000,
    );
  });

  it("skips syncKeepAlive when user explicitly disabled keepAlive", () => {
    const syncSpy = vi.fn(() => true);
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      InpaceAndroid: {
        getBackgroundStatus: () =>
          JSON.stringify({
            isAndroid: true,
            sdkInt: 35,
            ignoringBatteryOptimizations: false,
            notificationsGranted: true,
            exactAlarmGranted: false,
            keepAliveEnabled: false,
            keepAliveRunning: false,
            wakeLockEnabled: false,
          }),
        requestIgnoreBatteryOptimizations: () => true,
        requestNotificationPermission: () => {},
        requestExactAlarmPermission: () => true,
        openAppDetailsSettings: () => true,
        setKeepAliveEnabled: () => true,
        setWakeLockEnabled: () => true,
        syncKeepAlive: syncSpy,
        stopKeepAlive: () => {},
      },
    };

    syncAndroidKeepAlive(makeSnapshot(), 0, "t-small-1");
    expect(syncSpy).not.toHaveBeenCalled();
  });
});
