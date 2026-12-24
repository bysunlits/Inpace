import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "./styles/app.css";
import type { ClientConnectionConfig } from "./platform/config";
import type { InpaceStore } from "./store/inpaceStore";
import { InpaceApp } from "./ui/app";

declare global {
  interface Window {
    __INPACE__?: {
      app: InpaceApp;
      store: InpaceStore;
      configure: (config: ClientConnectionConfig) => Promise<void>;
    };
  }
}

function bootstrap(): void {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app mount root");
  }
  const app = new InpaceApp(root);
  app.mount();

  window.__INPACE__ = {
    app,
    store: app.store,
    configure: (config) => app.configure(config),
  };
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
