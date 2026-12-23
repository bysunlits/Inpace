import { InpaceApiClient } from "./api/client";
import { loadConnectionConfig, saveConnectionConfig, type ClientConnectionConfig } from "./platform/config";
import { TauriAndroidNotificationBridge } from "./platform/notifications";
import { InpaceStore } from "./store/inpaceStore";

declare global {
  interface Window {
    __INPACE__?: {
      store: InpaceStore;
      configure: (config: ClientConnectionConfig) => Promise<void>;
    };
  }
}

/**
 * Headless runtime bootstrap (UI/UX intentionally omitted at this stage).
 * Exposes the authoritative thin-client store on `window.__INPACE__` for Android Tauri & web integration.
 */
function bootstrap(): void {
  const initialConfig = loadConnectionConfig();
  const api = new InpaceApiClient({
    baseUrl: initialConfig.serverUrl,
    token: initialConfig.token,
  });
  const notifications = new TauriAndroidNotificationBridge();
  const store = new InpaceStore(api, { notifications });

  window.__INPACE__ = {
    store,
    async configure(config: ClientConnectionConfig) {
      saveConnectionConfig(config);
      api.setConfig(config.serverUrl, config.token);
      await store.connect();
    },
  };

  // Attempt initial connection silently when a server URL is configured.
  void store.connect().catch(() => {
    // Offline or unconfigured server state is surfaced through `store.getState()`.
  });
}

bootstrap();
