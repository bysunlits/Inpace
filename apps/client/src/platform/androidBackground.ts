import { estimateServerNowMs, projectTimer } from "../timer/clock";
import type { SnapshotResponse } from "../types/inpace";
import { describeIntervalTarget } from "../ui/format";

export interface AndroidBackgroundStatus {
  isAndroid: boolean;
  sdkInt: number;
  ignoringBatteryOptimizations: boolean;
  notificationsGranted: boolean;
  exactAlarmGranted: boolean;
  keepAliveEnabled: boolean;
  keepAliveRunning: boolean;
  wakeLockEnabled: boolean;
}

interface NativeInpaceAndroidBridge {
  getBackgroundStatus(): string;
  requestIgnoreBatteryOptimizations(): boolean;
  requestNotificationPermission(): void;
  requestExactAlarmPermission(): boolean;
  openAppDetailsSettings(): boolean;
  setKeepAliveEnabled(enabled: boolean): boolean;
  setWakeLockEnabled(enabled: boolean): boolean;
  syncKeepAlive(
    title: string,
    subtitle: string,
    isCountdown: boolean,
    refEpochMs: number,
  ): boolean;
  stopKeepAlive(): void;
}

declare global {
  interface Window {
    InpaceAndroid?: NativeInpaceAndroidBridge;
  }
}

function nativeBridge(): NativeInpaceAndroidBridge | null {
  if (typeof window === "undefined" || !window.InpaceAndroid) {
    return null;
  }
  return window.InpaceAndroid;
}

export function getAndroidBackgroundStatus(): AndroidBackgroundStatus {
  const bridge = nativeBridge();
  if (!bridge) {
    return {
      isAndroid: false,
      sdkInt: 0,
      ignoringBatteryOptimizations: false,
      notificationsGranted: false,
      exactAlarmGranted: false,
      keepAliveEnabled: false,
      keepAliveRunning: false,
      wakeLockEnabled: false,
    };
  }
  try {
    const parsed = JSON.parse(bridge.getBackgroundStatus()) as Partial<AndroidBackgroundStatus>;
    return {
      isAndroid: Boolean(parsed.isAndroid ?? true),
      sdkInt: Number(parsed.sdkInt ?? 0),
      ignoringBatteryOptimizations: Boolean(parsed.ignoringBatteryOptimizations),
      notificationsGranted: Boolean(parsed.notificationsGranted),
      exactAlarmGranted: Boolean(parsed.exactAlarmGranted),
      keepAliveEnabled: Boolean(parsed.keepAliveEnabled),
      keepAliveRunning: Boolean(parsed.keepAliveRunning),
      wakeLockEnabled: Boolean(parsed.wakeLockEnabled),
    };
  } catch {
    return {
      isAndroid: true,
      sdkInt: 0,
      ignoringBatteryOptimizations: false,
      notificationsGranted: false,
      exactAlarmGranted: false,
      keepAliveEnabled: false,
      keepAliveRunning: false,
      wakeLockEnabled: false,
    };
  }
}

export function requestAndroidBatteryExemption(): boolean {
  return nativeBridge()?.requestIgnoreBatteryOptimizations() ?? false;
}

export function requestAndroidNotificationPermission(): void {
  nativeBridge()?.requestNotificationPermission();
}

export function requestAndroidExactAlarmPermission(): boolean {
  return nativeBridge()?.requestExactAlarmPermission() ?? false;
}

export function openAndroidAppSettings(): boolean {
  return nativeBridge()?.openAppDetailsSettings() ?? false;
}

export function setAndroidKeepAliveEnabled(enabled: boolean): boolean {
  return nativeBridge()?.setKeepAliveEnabled(enabled) ?? false;
}

export function setAndroidWakeLockEnabled(enabled: boolean): boolean {
  return nativeBridge()?.setWakeLockEnabled(enabled) ?? false;
}

/**
 * Keeps the Android ForegroundService ongoing notification synchronized with the active interval
 * using native SystemUI Chronometer timing (zero 1Hz JS wakeups).
 */
export function syncAndroidKeepAlive(
  snapshot: SnapshotResponse | null,
  clockOffsetMs: number,
  focusedSmallTaskId: string | null,
): void {
  const bridge = nativeBridge();
  if (!bridge || !snapshot) return;

  const status = getAndroidBackgroundStatus();
  if (!status.keepAliveEnabled) {
    return;
  }

  const active = snapshot.active.interval;
  const serverNow = estimateServerNowMs(clockOffsetMs);
  const proj = projectTimer(active.time_ms, serverNow, active.timer_state);
  const meta = describeIntervalTarget(active.target, snapshot);

  let title = meta.title;
  if (active.target.kind === "small_tasks") {
    const allSmallOpen = [
      ...snapshot.small_tasks,
      ...snapshot.other_tasks.filter((tv) => tv.task.status === "open" && !tv.task.is_important),
    ];
    const focused =
      (focusedSmallTaskId
        ? allSmallOpen.find((tv) => tv.task.id === focusedSmallTaskId)
        : null) ??
      (active.note.trim()
        ? allSmallOpen.find((tv) => tv.task.title === active.note.trim())
        : null);
    title = focused ? `零碎待办 · ${focused.task.title}` : "零碎待办";
  }

  let subtitle: string;
  let isCountdown = false;
  let refEpochMs = 0;
  const nowDevice = Date.now();

  if (proj.phase === "countdown") {
    isCountdown = true;
    refEpochMs = nowDevice + proj.remaining_secs * 1000;
    subtitle = active.target.kind === "break" ? "休息倒计时中 · 点此返回" : "专注倒计时中 · 后台保活运行";
  } else if (proj.phase === "overdue") {
    isCountdown = false;
    refEpochMs = nowDevice - proj.overdue_secs * 1000;
    subtitle = "已到时 · 正向累计超时中";
  } else {
    isCountdown = false;
    refEpochMs = nowDevice - proj.display_secs * 1000;
    subtitle =
      active.target.kind === "free_time"
        ? "自由时间 · 24/7 后台同步保活中"
        : "正计时进行中 · 后台保活运行";
  }

  try {
    bridge.syncKeepAlive(title, subtitle, isCountdown, Math.round(refEpochMs));
  } catch {
    // Ignore transient bridge errors while Activity is transitioning.
  }
}
