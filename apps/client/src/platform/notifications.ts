import { isTauri } from "@tauri-apps/api/core";
import {
  Schedule,
  cancel,
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type { ActiveIntervalView, SnapshotResponse } from "../types/inpace";
import { computeTimerZeroAtMs, estimateServerNowMs } from "../timer/clock";

const ACTIVE_TIMER_NOTIFICATION_ID = 1001;

export interface NotificationBridge {
  syncActiveTimer(
    active: ActiveIntervalView,
    clockOffsetMs: number,
    snapshot: SnapshotResponse | null,
  ): Promise<void>;
  clearActiveTimer(): Promise<void>;
}

/**
 * Android Tauri v2 notification bridge.
 * Schedules an exact local notification when a countdown timer or Break is expected to hit zero,
 * and cancels it whenever the active interval switches or becomes a stopwatch/overdue.
 * Safely degrades to a no-op when hosted as a plain web page.
 */
export class TauriAndroidNotificationBridge implements NotificationBridge {
  private permissionChecked = false;
  private permissionGranted = false;

  private async ensurePermission(): Promise<boolean> {
    if (!isTauri()) {
      return false;
    }
    if (this.permissionChecked) {
      return this.permissionGranted;
    }
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        const result = await requestPermission();
        granted = result === "granted";
      }
      this.permissionChecked = true;
      this.permissionGranted = granted;
      return granted;
    } catch {
      return false;
    }
  }

  async clearActiveTimer(): Promise<void> {
    if (!isTauri()) {
      return;
    }
    try {
      await cancel([ACTIVE_TIMER_NOTIFICATION_ID]);
    } catch {
      // Ignore cancel errors if notification is not pending.
    }
  }

  async syncActiveTimer(
    active: ActiveIntervalView,
    clockOffsetMs: number,
    snapshot: SnapshotResponse | null,
  ): Promise<void> {
    if (!(await this.ensurePermission())) {
      return;
    }
    await this.clearActiveTimer();

    const estimatedServerNow = estimateServerNowMs(clockOffsetMs);
    const zeroServerMs = computeTimerZeroAtMs(
      active.interval.time_ms,
      estimatedServerNow,
      active.interval.timer_state,
    );
    if (zeroServerMs === null) {
      return;
    }

    // Convert authoritative server target timestamp back into local wall-clock time for OS scheduler.
    const localFireAtMs = zeroServerMs - clockOffsetMs;
    if (localFireAtMs <= Date.now() + 1000) {
      return;
    }

    const label = describeTarget(active, snapshot);
    const isBreak = active.interval.target.kind === "break";

    try {
      sendNotification({
        id: ACTIVE_TIMER_NOTIFICATION_ID,
        title: isBreak ? "Break finished" : "Timer finished",
        body: isBreak ? `Ready to resume ${label}` : `${label} reached 00:00 (now counting overdue)`,
        schedule: Schedule.at(new Date(localFireAtMs), false, true),
      });
    } catch {
      // Non-fatal on platforms or permissions that disallow exact alarms.
    }
  }
}

export class NoopNotificationBridge implements NotificationBridge {
  async syncActiveTimer(): Promise<void> {}
  async clearActiveTimer(): Promise<void> {}
}

function describeTarget(active: ActiveIntervalView, snapshot: SnapshotResponse | null): string {
  const target = active.interval.target;
  switch (target.kind) {
    case "goal": {
      const match = snapshot?.goals.find((g) => g.goal.id === target.goal_id);
      return match ? match.goal.name : "Goal";
    }
    case "task": {
      const allTasks = [
        ...(snapshot?.home_tasks ?? []),
        ...(snapshot?.small_tasks ?? []),
        ...(snapshot?.other_tasks ?? []),
      ];
      const match = allTasks.find((t) => t.task.id === target.task_id);
      return match ? match.task.title : "Task";
    }
    case "small_tasks":
      return "SmallTasks";
    case "free_time":
      return "FreeTime";
    case "break": {
      const paused = target.paused.target;
      switch (paused.kind) {
        case "goal": {
          const match = snapshot?.goals.find((g) => g.goal.id === paused.goal_id);
          return match ? match.goal.name : "previous goal";
        }
        case "task": {
          const allTasks = [
            ...(snapshot?.home_tasks ?? []),
            ...(snapshot?.small_tasks ?? []),
            ...(snapshot?.other_tasks ?? []),
          ];
          const match = allTasks.find((t) => t.task.id === paused.task_id);
          return match ? match.task.title : "previous task";
        }
        case "small_tasks":
          return "SmallTasks";
        case "free_time":
          return "FreeTime";
      }
    }
  }
}
