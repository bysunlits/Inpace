export interface ClientConnectionConfig {
  serverUrl: string;
  token: string | null;
}

const STORAGE_KEY = "inpace.connection.v1";

/**
 * Loads connection settings (server URL + bearer token).
 * Note: Inpace is strictly online-first and stores NO local writable domain database.
 */
export function loadConnectionConfig(): ClientConnectionConfig {
  const defaultUrl =
    typeof window !== "undefined" &&
    window.location?.origin &&
    !window.location.origin.includes("tauri.localhost") &&
    !window.location.origin.startsWith("file:")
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
      serverUrl: typeof parsed.serverUrl === "string" && parsed.serverUrl.trim() ? parsed.serverUrl : defaultUrl,
      token: typeof parsed.token === "string" && parsed.token.trim() ? parsed.token : null,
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
      serverUrl: config.serverUrl.replace(/\/+$/, ""),
      token: config.token && config.token.trim() ? config.token.trim() : null,
    }),
  );
}
