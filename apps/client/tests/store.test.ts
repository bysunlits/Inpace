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
});
