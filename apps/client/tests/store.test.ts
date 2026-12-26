import { describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  InpaceApiClient,
  OfflineError,
  UnauthorizedError,
} from "../src/api/client";
import { InpaceStore } from "../src/store/inpaceStore";
import type { NotificationBridge } from "../src/platform/notifications";
import type { SnapshotResponse } from "../src/types/inpace";

function mockSnapshot(version = 1, serverNowMs = 1_700_000_010_000): SnapshotResponse {
  return {
    state_version: version,
    server_now_ms: serverNowMs,
    logical_date: "2026-12-23",
    day_start_ms: 1_700_000_000_000,
    day_end_ms: 1_700_086_400_000,
    active: {
      interval: {
        id: "int-1",
        time_ms: serverNowMs - 10_000,
        target: { kind: "free_time" },
        timer_state: { kind: "stopwatch", start_secs: 0 },
        note: "",
        updated_by: "system",
      },
      projected: { phase: "stopwatch", display_secs: 10, elapsed_secs: 10 },
    },
    builtin: {
      free_time_secs_today: 10,
      small_tasks_secs_today: 0,
      break_secs_today: 0,
    },
    goals: [],
    home_tasks: [],
    small_tasks: [],
    other_tasks: [],
    calendar_markers: [],
    checklists: [],
    repeatings: [],
    shortcuts: [],
    note_folders: [],
    notes: [],
    settings: {
      day_start_offset_seconds: 0,
      timezone: "UTC",
      default_task_timer: { kind: "stopwatch" },
      default_small_tasks_timer: { kind: "stopwatch" },
      default_break_secs: 300,
      calendar_importance_threshold: 3,
      zen_mode: false,
    },
  };
}

describe("online-only InpaceApiClient and InpaceStore", () => {
  it("immediately rejects mutations when offline with no offline queue", async () => {
    const fetchSpy = vi.fn();
    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      token: "tok",
      fetchImpl: fetchSpy as unknown as typeof fetch,
      isOnline: () => false,
    });

    await expect(api.switchInterval({ target: { kind: "small_tasks" } })).rejects.toBeInstanceOf(
      OfflineError,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("maps 401 and 409 calendar conflicts into typed errors", async () => {
    const api401 = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: { code: "unauthorized", message: "bad token" } }), {
          status: 401,
        })) as unknown as typeof fetch,
      isOnline: () => true,
    });
    await expect(api401.getSnapshot()).rejects.toBeInstanceOf(UnauthorizedError);

    const api409 = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "calendar_conflict",
              message: "remote version changed",
              current_version: 5,
            },
          }),
          { status: 409 },
        )) as unknown as typeof fetch,
      isOnline: () => true,
    });

    try {
      await api409.completeTask("task-1");
      expect.unreachable("should have thrown ConflictError");
    } catch (err) {
      expect(err).toBeInstanceOf(ConflictError);
      expect((err as ConflictError).code).toBe("calendar_conflict");
      expect((err as ConflictError).currentVersion).toBe(5);
    }
  });

  it("hydrates snapshot and syncs Android notification bridge", async () => {
    const snap = mockSnapshot(4);
    const syncSpy = vi.fn(async () => {});
    const bridge: NotificationBridge = {
      syncActiveTimer: syncSpy,
      clearActiveTimer: vi.fn(async () => {}),
    };

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      token: "tok",
      fetchImpl: (async () =>
        new Response(JSON.stringify(snap), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as unknown as typeof fetch,
      isOnline: () => true,
    });

    const store = new InpaceStore(api, { notifications: bridge });
    await store.refreshSnapshot();

    expect(store.getState().status).toBe("online");
    expect(store.getState().snapshot?.state_version).toBe(4);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(store.getProjectedActiveTimer()?.phase).toBe("stopwatch");
  });

  it("auto-reconnects in background after initial offline failure", async () => {
    let snapshotAttempts = 0;
    const snap = mockSnapshot(7);

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1/snapshot")) {
        snapshotAttempts += 1;
        if (snapshotAttempts === 1) {
          throw new Error("ECONNREFUSED");
        }
        return new Response(JSON.stringify(snap), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/v1/calendar/status")) {
        return new Response(
          JSON.stringify({
            enabled: false,
            provider: "aumn_cal",
            cursor_ms: 0,
            connected: false,
            last_sync_ms: null,
            last_error: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v1/stream")) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": connected\n\n"));
            init?.signal?.addEventListener("abort", () => {
              try {
                controller.close();
              } catch {
                // ignore
              }
            });
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      token: "tok",
      fetchImpl,
      isOnline: () => true,
    });
    const store = new InpaceStore(api, {
      fetchImpl,
      initialReconnectMs: 40,
      heartbeatTimeoutMs: 5000,
    });

    await expect(store.connect()).rejects.toBeInstanceOf(OfflineError);
    expect(store.getState().status).toBe("offline");
    expect(store.getState().autoReconnecting).toBe(true);

    // Wait for automatic retry to succeed and establish SSE stream.
    await new Promise((r) => setTimeout(r, 140));
    expect(snapshotAttempts).toBeGreaterThanOrEqual(2);
    expect(store.getState().status).toBe("online");
    expect(store.getState().streamState).toBe("connected");
    expect(store.getState().snapshot?.state_version).toBe(7);

    store.disconnect();
  });

  it("detects stalled zombie SSE socket via heartbeat timeout and reconnects with resync", async () => {
    let streamOpens = 0;
    let snapshotCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1/snapshot")) {
        snapshotCalls += 1;
        return new Response(JSON.stringify(mockSnapshot(snapshotCalls)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/v1/calendar/status")) {
        return new Response(
          JSON.stringify({
            enabled: false,
            provider: "aumn_cal",
            cursor_ms: 0,
            connected: false,
            last_sync_ms: null,
            last_error: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v1/stream")) {
        streamOpens += 1;
        const currentOpen = streamOpens;
        let kaTimer: ReturnType<typeof setInterval> | null = null;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": connected\n\n"));
            // Second connection behaves like a healthy server sending keepalive comments.
            if (currentOpen >= 2) {
              kaTimer = setInterval(() => {
                try {
                  controller.enqueue(new TextEncoder().encode(": keepalive\n\n"));
                } catch {
                  if (kaTimer) clearInterval(kaTimer);
                }
              }, 25);
            }
            init?.signal?.addEventListener("abort", () => {
              if (kaTimer) clearInterval(kaTimer);
              try {
                controller.error(new Error("aborted"));
              } catch {
                // ignore
              }
            });
          },
          cancel() {
            if (kaTimer) clearInterval(kaTimer);
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl,
      isOnline: () => true,
    });
    const store = new InpaceStore(api, {
      fetchImpl,
      heartbeatTimeoutMs: 60,
      initialReconnectMs: 30,
    });

    await store.connect();
    expect(streamOpens).toBe(1);

    // Wait > heartbeatTimeoutMs so watchdog aborts silent socket, then force resume to verify instant reconnect.
    await new Promise((r) => setTimeout(r, 100));
    expect(store.getState().status).toBe("offline");
    store.handleResume(true);
    await new Promise((r) => setTimeout(r, 80));

    expect(streamOpens).toBeGreaterThanOrEqual(2);
    expect(snapshotCalls).toBeGreaterThanOrEqual(2);
    expect(store.getState().status).toBe("online");
    expect(store.getState().streamState).toBe("connected");
    expect(store.getState().bannerMode).toBe("hidden");

    store.disconnect();
  });

  it("applies 0ms optimistic task completion and deduplicates rapid double-taps", async () => {
    const baseSnap = mockSnapshot(10);
    baseSnap.home_tasks = [
      {
        task: {
          id: "t-1",
          title: "提交周报",
          notes: "",
          source: {
            kind: "calendar",
            provider: "aumn_cal",
            item_kind: "todo",
            remote_id: "cal-1",
            remote_version: 2,
          },
          is_important: true,
          importance_override: null,
          start_at_ms: null,
          end_at_ms: null,
          due_date: "2026-12-23",
          due_at_ms: null,
          all_day: true,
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
        placement: "home",
        tracked_secs_today: 0,
        tracked_secs_total: 0,
      },
    ];

    let completeCalls = 0;
    let resolveComplete!: () => void;
    const completedTaskView = {
      ...baseSnap.home_tasks[0],
      task: {
        ...baseSnap.home_tasks[0].task,
        status: "completed" as const,
        completed_at_ms: 1_700_000_020_000,
      },
    };
    const reconciledSnap: SnapshotResponse = {
      ...baseSnap,
      state_version: 11,
      home_tasks: [],
      other_tasks: [completedTaskView],
    };

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/snapshot")) {
        const payload = completeCalls > 0 ? reconciledSnap : baseSnap;
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/v1/tasks/t-1/complete")) {
        completeCalls += 1;
        await new Promise<void>((r) => {
          resolveComplete = r;
        });
        return new Response(
          JSON.stringify({ state_version: 11, task: completedTaskView }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl,
      isOnline: () => true,
    });
    const store = new InpaceStore(api, { fetchImpl, useDisplayCache: false });
    await store.refreshSnapshot();
    expect(store.getState().snapshot?.home_tasks).toHaveLength(1);

    // Trigger two overlapping taps while the server writeback is still pending.
    const p1 = store.completeTask("t-1", false);
    const p2 = store.completeTask("t-1", false);

    // 0ms optimistic UI: task already left home_tasks and moved to other_tasks as completed!
    expect(store.getState().snapshot?.home_tasks).toHaveLength(0);
    expect(store.getState().snapshot?.other_tasks[0]?.task.status).toBe("completed");
    expect(store.getState().pendingWrites).toBe(1);

    // Wait a tick for fetch to start, confirm only ONE HTTP request was sent.
    await new Promise((r) => setTimeout(r, 15));
    expect(completeCalls).toBe(1);

    resolveComplete();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.state_version).toBe(11);
    expect(r2.state_version).toBe(11);
    expect(completeCalls).toBe(1);
    expect(store.getState().pendingWrites).toBe(0);

    // Wait for coalesced background reconcile.
    await new Promise((r) => setTimeout(r, 160));
    expect(store.getState().snapshot?.state_version).toBe(11);
    expect(store.getState().snapshot?.home_tasks).toHaveLength(0);
    store.disconnect();
  });

  it("serializes complete -> reopen on the same task while keeping both 0ms optimistic", async () => {
    const baseSnap = mockSnapshot(20);
    const taskView = {
      task: {
        id: "t-2",
        title: "回复邮件",
        notes: "",
        source: { kind: "local" as const },
        is_important: true,
        importance_override: null,
        start_at_ms: null,
        end_at_ms: null,
        due_date: null,
        due_at_ms: null,
        all_day: false,
        queue: { kind: "today" as const },
        status: "open" as const,
        paused_snapshot: null,
        shortcut_id: null,
        repeating_id: null,
        occurrence_date: null,
        completed_at_ms: null,
        created_at_ms: 1_700_000_000_000,
        updated_at_ms: 1_700_000_000_000,
      },
      placement: "home" as const,
      tracked_secs_today: 0,
      tracked_secs_total: 0,
    };
    baseSnap.home_tasks = [taskView];

    const order: string[] = [];
    let releaseComplete!: () => void;

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/snapshot")) {
        return new Response(JSON.stringify(baseSnap), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/v1/tasks/t-2/complete")) {
        order.push("complete:start");
        await new Promise<void>((r) => {
          releaseComplete = r;
        });
        order.push("complete:end");
        return new Response(
          JSON.stringify({
            state_version: 21,
            task: { ...taskView, task: { ...taskView.task, status: "completed" } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v1/tasks/t-2/reopen")) {
        order.push("reopen:start");
        order.push("reopen:end");
        return new Response(
          JSON.stringify({ state_version: 22, task: taskView }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl,
      isOnline: () => true,
    });
    const store = new InpaceStore(api, { fetchImpl, useDisplayCache: false });
    await store.refreshSnapshot();

    const pComplete = store.completeTask("t-2");
    expect(store.getState().snapshot?.home_tasks).toHaveLength(0);

    // User immediately taps undo/reopen while complete is still in flight.
    const pReopen = store.reopenTask("t-2");
    expect(store.getState().snapshot?.home_tasks).toHaveLength(1);

    await new Promise((r) => setTimeout(r, 15));
    // Reopen must NOT have hit the server before complete finished.
    expect(order).toEqual(["complete:start"]);

    releaseComplete();
    await Promise.all([pComplete, pReopen]);
    expect(order).toEqual(["complete:start", "complete:end", "reopen:start", "reopen:end"]);
    store.disconnect();
  });

  it("rolls back optimistic state cleanly on OfflineError without queuing offline writes", async () => {
    const baseSnap = mockSnapshot(30);
    baseSnap.home_tasks = [
      {
        task: {
          id: "t-3",
          title: "断网测试任务",
          notes: "",
          source: { kind: "local" },
          is_important: true,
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
          created_at_ms: 1_700_000_000_000,
          updated_at_ms: 1_700_000_000_000,
        },
        placement: "home",
        tracked_secs_today: 0,
        tracked_secs_total: 0,
      },
    ];

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/snapshot")) {
        return new Response(JSON.stringify(baseSnap), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl,
      isOnline: () => true,
    });
    const store = new InpaceStore(api, { fetchImpl, useDisplayCache: false });
    await store.refreshSnapshot();

    const p = store.completeTask("t-3");
    // Optimistically removed at 0ms.
    expect(store.getState().snapshot?.home_tasks).toHaveLength(0);

    await expect(p).rejects.toBeInstanceOf(OfflineError);
    // Rolled back immediately to authoritative serverSnapshot and surfaced offline banner.
    expect(store.getState().snapshot?.home_tasks).toHaveLength(1);
    expect(store.getState().bannerMode).toBe("offline");
    expect(store.getState().pendingWrites).toBe(0);
    store.disconnect();
  });

  it("keeps connection banner hidden during foreground resume and brief SSE drops", async () => {
    const snap = mockSnapshot(40);
    const seenBannerModes: string[] = [];

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1/snapshot")) {
        return new Response(JSON.stringify(snap), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/v1/calendar/status")) {
        return new Response(
          JSON.stringify({
            enabled: false,
            provider: "aumn_cal",
            cursor_ms: 0,
            connected: false,
            last_sync_ms: null,
            last_error: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/v1/stream")) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": connected\n\n"));
            init?.signal?.addEventListener("abort", () => {
              try {
                controller.close();
              } catch {
                // ignore
              }
            });
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl,
      isOnline: () => true,
    });
    const store = new InpaceStore(api, {
      fetchImpl,
      offlineGraceMs: 250,
      useDisplayCache: false,
    });
    store.subscribe((s) => seenBannerModes.push(s.bannerMode));

    await store.connect();
    store.handleResume(true);
    await new Promise((r) => setTimeout(r, 60));

    // Never flashed an offline or reconnecting banner during initial connect or resume!
    expect(seenBannerModes.every((m) => m === "hidden")).toBe(true);
    store.disconnect();
  });

  it("updates linked checklist goal progress and counter goal at 0ms optimistically", async () => {
    const snap = mockSnapshot(50);
    snap.checklists = [
      {
        checklist: {
          id: "cl-1",
          name: "晨间清单",
          symbol: "sun",
          on_home: false,
          reset_at_day_start: true,
          sort_order: 0,
          created_at_ms: 1_700_000_000_000,
          updated_at_ms: 1_700_000_000_000,
        },
        items: [
          {
            id: "cli-1",
            checklist_id: "cl-1",
            title: "喝温水",
            checked: false,
            sort_order: 0,
            sub_checklist_id: null,
            shortcut_id: null,
            created_at_ms: 1_700_000_000_000,
            updated_at_ms: 1_700_000_000_000,
          },
        ],
      },
    ];
    snap.goals = [
      {
        goal: {
          id: "g-cl",
          parent_id: null,
          name: "晨间仪式",
          symbol: "sun",
          color: "#5CC99B",
          home_sort: 0,
          hidden: false,
          goal_type: { kind: "checklist" },
          timer_type: { kind: "stopwatch_zero" },
          period: { kind: "days_of_week", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] },
          pomodoro_secs: null,
          timer_hints: [],
          keep_screen_on: false,
          checklist_id: "cl-1",
          created_at_ms: 1_700_000_000_000,
          updated_at_ms: 1_700_000_000_000,
        },
        progress: {
          goal_id: "g-cl",
          period_key: "2026-12-23",
          active_today: true,
          direct_secs: 0,
          total_secs: 0,
          launch_count: 0,
          counter_value: 0,
          checklist_checked: 0,
          checklist_total: 1,
          target_secs: null,
          target_count: null,
          manual_override: null,
          completed: false,
        },
      },
      {
        goal: {
          id: "g-cnt",
          parent_id: null,
          name: "阅读",
          symbol: "book",
          color: "#8AD4BA",
          home_sort: 1,
          hidden: false,
          goal_type: { kind: "counter", count: 2, manual: true },
          timer_type: { kind: "stopwatch_zero" },
          period: { kind: "days_of_week", days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] },
          pomodoro_secs: null,
          timer_hints: [],
          keep_screen_on: false,
          checklist_id: null,
          created_at_ms: 1_700_000_000_000,
          updated_at_ms: 1_700_000_000_000,
        },
        progress: {
          goal_id: "g-cnt",
          period_key: "2026-12-23",
          active_today: true,
          direct_secs: 0,
          total_secs: 0,
          launch_count: 0,
          counter_value: 1,
          checklist_checked: null,
          checklist_total: null,
          target_secs: null,
          target_count: 2,
          manual_override: null,
          completed: false,
        },
      },
    ];

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/snapshot")) {
        return new Response(JSON.stringify(snap), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ state_version: 51 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const api = new InpaceApiClient({
      baseUrl: "https://inpace.example.com",
      fetchImpl,
      isOnline: () => true,
    });
    const store = new InpaceStore(api, { fetchImpl, useDisplayCache: false });
    await store.refreshSnapshot();

    const p1 = store.toggleChecklistItem("cli-1", true);
    const clGoal = store.getState().snapshot?.goals.find((g) => g.goal.id === "g-cl");
    expect(clGoal?.progress.checklist_checked).toBe(1);
    expect(clGoal?.progress.completed).toBe(true);

    const p2 = store.adjustGoalCounter("g-cnt", { delta: 1 });
    const cntGoal = store.getState().snapshot?.goals.find((g) => g.goal.id === "g-cnt");
    expect(cntGoal?.progress.counter_value).toBe(2);
    expect(cntGoal?.progress.completed).toBe(true);

    await Promise.all([p1, p2]);
    store.disconnect();
  });
});
