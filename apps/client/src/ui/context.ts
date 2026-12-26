import { ConflictError, OfflineError, UnauthorizedError } from "../api/client";
import type { InpaceStore } from "../store/inpaceStore";
import type {
  Goal,
  Note,
  Repeating,
  Shortcut,
  Task,
  TaskQueue,
} from "../types/inpace";
import { esc, fmtTaskSchedule } from "./format";

export type MainTab = "home" | "tasks" | "records" | "more";
export type TasksSegment = "small" | "calendar" | "all" | "repeat";
export type RecordsMode = "list" | "today" | "7d" | "30d" | "custom";
export type MoreSegment = "tools" | "goals" | "settings";

export interface PickerOption {
  value: string;
  label: string;
  sub?: string;
}

export interface UiContext {
  store: InpaceStore;
  toast: (msg: string) => void;
  openSheet: (title: string, html: string, onMount?: (body: HTMLElement) => void) => void;
  closeSheet: () => void;
  openPicker: (
    title: string,
    options: PickerOption[],
    selectedValue: string,
    onSelect: (value: string) => void,
  ) => void;
  canWrite: () => boolean;
  runWrite: <T>(action: () => Promise<T>, successToast?: string) => Promise<T | null>;
  completeTaskWithConflict: (taskId: string, switchToFreeTimeIfActive?: boolean) => Promise<void>;
  reopenTaskWithConflict: (taskId: string) => Promise<void>;
  switchTab: (tab: MainTab) => void;
  switchTasksSegment: (segment: TasksSegment) => void;
  openConnectionSetup: (reason?: string) => void;
  openGoalEditor: (goal?: Goal) => void;
  openTaskEditor: (opts?: {
    task?: Task;
    defaultQueue?: TaskQueue;
    defaultImportant?: boolean;
    defaultDueDate?: string | null;
  }) => void;
  openChecklistDetail: (checklistId: string) => void;
  openRepeatingEditor: (repeating?: Repeating) => void;
  openNoteEditor: (note?: Note) => void;
  openShortcutEditor: (shortcut?: Shortcut) => void;
  getFocusedSmallTaskId: () => string | null;
  setFocusedSmallTaskId: (taskId: string | null) => void;
  openSmallTaskPicker: (opts?: { switchIfNotActive?: boolean; jumpHome?: boolean }) => void;
  startSmallTaskFocus: (taskId: string, jumpHome?: boolean) => Promise<void>;
  refreshRecordsView: (opts?: { scrollToDate?: string | false; forceFetch?: boolean }) => void;
}

export function formatErrorToast(err: unknown): string {
  if (err instanceof OfflineError) {
    return "当前离线，无法保存更改";
  }
  if (err instanceof UnauthorizedError) {
    return "鉴权已失效 (401)，请到「更多 → 设置」重连";
  }
  if (err instanceof ConflictError) {
    return err.message || "状态冲突，已刷新最新数据";
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

/**
 * Handles `409 Conflict` from `aumn-cal` completion/reopen writeback by showing the refreshed
 * remote task state in a bottom sheet and offering one-tap confirmation to retry.
 */
export function showCalendarConflictSheet(
  ctx: UiContext,
  err: ConflictError,
  actionLabel: string,
  onConfirmRetry: () => Promise<void>,
): void {
  const latest = err.latestTask?.task;
  const tz = ctx.store.getState().snapshot?.settings.timezone;
  const schedule = latest ? fmtTaskSchedule(latest, tz) : null;
  const statusText =
    latest?.status === "completed"
      ? "已完成"
      : latest?.status === "dismissed"
        ? "已取消/忽略"
        : "进行中";

  ctx.openSheet(
    "远端日程已变更",
    `
      <div class="setup-err" style="margin-bottom:12px;">
        远端日历任务已发生变更（409 Conflict），已自动拉取最新内容，请确认后再决定是否继续。
      </div>
      ${
        latest
          ? `
        <div class="card-list glass" style="margin-bottom:14px;">
          <div class="task-row">
            <div class="task-body" style="cursor:default;">
              <div class="task-name">${esc(latest.title)}</div>
              <div class="task-sub">
                ${schedule ? `<span>${esc(schedule)}</span>` : ""}
                <span class="badge">远端状态：${statusText}</span>
              </div>
            </div>
          </div>
        </div>
      `
          : ""
      }
      <div style="display:flex; gap:8px;">
        <button class="btn-glass" id="c409Cancel" type="button" style="flex:1;">取消</button>
        <button class="btn-fill" id="c409Confirm" type="button" style="flex:1.4;">${esc(actionLabel)}</button>
      </div>
    `,
    (body) => {
      body.querySelector("#c409Cancel")?.addEventListener("click", () => ctx.closeSheet());
      body.querySelector("#c409Confirm")?.addEventListener("click", () => {
        ctx.closeSheet();
        void onConfirmRetry();
      });
    },
  );
}
