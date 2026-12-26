import { isTauri } from "@tauri-apps/api/core";

export interface ClientConnectionConfig {
  serverUrl: string;
  token: string | null;
}

const STORAGE_KEY = "inpace.connection.v1";

/**
 * Returns `true` if the user has explicitly saved server connection credentials.
 */
export function hasSavedConnectionConfig(): boolean {
  if (typeof localStorage === "undefined") {
    return false;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<ClientConnectionConfig>;
    return typeof parsed.serverUrl === "string" && parsed.serverUrl.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Loads connection settings (server URL + bearer token).
 * Note: Inpace is strictly online-first and stores NO local writable domain database.
 */
export function loadConnectionConfig(): ClientConnectionConfig {
  const queryUrl =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("server")
      : null;
  const queryToken =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("token")
      : null;
  if (queryUrl && queryUrl.trim()) {
    return {
      serverUrl: queryUrl.trim().replace(/\/+$/, ""),
      token: queryToken?.trim() || null,
    };
  }

  const defaultUrl =
    typeof window !== "undefined" &&
    window.location?.origin &&
    !window.location.origin.includes("tauri.localhost") &&
    !window.location.origin.startsWith("file:") &&
    !window.location.origin.includes(":1420")
      ? window.location.origin
      : "http://10.0.2.2:18090";

  if (typeof localStorage === "undefined") {
    return { serverUrl: defaultUrl, token: null };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { serverUrl: defaultUrl, token: null };
    }
    const parsed = JSON.parse(raw) as Partial<ClientConnectionConfig>;
    return {
      serverUrl:
        typeof parsed.serverUrl === "string" && parsed.serverUrl.trim()
          ? parsed.serverUrl.trim().replace(/\/+$/, "")
          : defaultUrl,
      token: typeof parsed.token === "string" && parsed.token.trim() ? parsed.token.trim() : null,
    };
  } catch {
    return { serverUrl: defaultUrl, token: null };
  }
}

export function saveConnectionConfig(config: ClientConnectionConfig): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      serverUrl: config.serverUrl.trim().replace(/\/+$/, ""),
      token: config.token && config.token.trim() ? config.token.trim() : null,
    }),
  );
}

export function clearConnectionConfig(): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  localStorage.removeItem(STORAGE_KEY);
}

const FOCUSED_SMALL_TASK_KEY = "inpace.focusedSmallTaskId.v1";

export function loadFocusedSmallTaskId(): string | null {
  if (typeof localStorage === "undefined") {
    return null;
  }
  try {
    const val = localStorage.getItem(FOCUSED_SMALL_TASK_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export function saveFocusedSmallTaskId(taskId: string | null): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    if (taskId && taskId.trim()) {
      localStorage.setItem(FOCUSED_SMALL_TASK_KEY, taskId.trim());
    } else {
      localStorage.removeItem(FOCUSED_SMALL_TASK_KEY);
    }
  } catch {
    // Ignore storage quota / private mode restrictions.
  }
}

/**
 * Opens an external app URI / deep link (Android Tauri uses `@tauri-apps/plugin-opener`,
 * falling back to `window.open` when running outside Tauri).
 */
export async function openExternalUri(uri: string): Promise<void> {
  const trimmed = uri.trim();
  if (!trimmed) return;
  if (isTauri()) {
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(trimmed);
      return;
    } catch {
      // Fall back to standard browser navigation if opener plugin is unavailable.
    }
  }
  if (typeof window !== "undefined") {
    window.open(trimmed, "_blank", "noopener,noreferrer");
  }
}
