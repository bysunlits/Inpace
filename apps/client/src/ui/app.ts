import { ConflictError, InpaceApiClient, OfflineError, UnauthorizedError } from "../api/client";
import {
  hasSavedConnectionConfig,
  loadConnectionConfig,
  saveConnectionConfig,
  type ClientConnectionConfig,
} from "../platform/config";
import { TauriAndroidNotificationBridge } from "../platform/notifications";
import { InpaceStore, type InpaceStoreState } from "../store/inpaceStore";
import type {
  MainTab,
  MoreSegment,
  RecordsMode,
  TasksSegment,
  UiContext,
} from "./context";
import { formatErrorToast, showCalendarConflictSheet } from "./context";
import { describeIntervalTarget, esc } from "./format";
import { formatProjectedDigits, renderHomeView } from "./homeView";
import { renderMoreView } from "./moreView";
import { RecordsController } from "./recordsView";
import {
  openChecklistDetailSheet,
  openGoalEditorSheet,
  openNoteEditorSheet,
  openRepeatingEditorSheet,
  openShortcutEditorSheet,
  openTaskEditorSheet,
} from "./sheets";
import { renderTasksView } from "./tasksView";

export class InpaceApp {
  readonly store: InpaceStore;
  readonly api: InpaceApiClient;

  private root: HTMLElement;
  private tab: MainTab = "home";
  private tasksSeg: TasksSegment = "small";
  private moreSeg: MoreSegment = "tools";
  private records = new RecordsController();

  private toastTimer: number | null = null;
  private rafId: number | null = null;
  private lastDigitText = "";
  private overdueAnnouncedIntervalId: string | null = null;
  private lastRenderedVersion = -1;
  private sheetOpen = false;
  private setupOpen = false;

  private shellEl!: HTMLElement;
  private connBarEl!: HTMLElement;
  private connTextEl!: HTMLElement;
  private connActionEl!: HTMLButtonElement;
  private toastEl!: HTMLElement;
  private scrollEl!: HTMLElement;
  private homeEl!: HTMLElement;
  private tasksBodyEl!: HTMLElement;
  private recTitleEl!: HTMLElement;
  private recOffsetEl!: HTMLElement;
  private recMainEl!: HTMLElement;
  private moreBodyEl!: HTMLElement;
  private rangeBarEl!: HTMLElement;
  private bottomNavEl!: HTMLElement;
  private sheetMaskEl!: HTMLElement;
  private sheetTitleEl!: HTMLElement;
  private sheetBodyEl!: HTMLElement;
  private setupOverlayEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    const cfg = loadConnectionConfig();
    this.api = new InpaceApiClient({
      baseUrl: cfg.serverUrl,
      token: cfg.token,
    });
    this.store = new InpaceStore(this.api, {
      notifications: new TauriAndroidNotificationBridge(),
    });
  }

  mount(): void {
    this.root.innerHTML = `
      <div class="wallpaper" aria-hidden="true">
        <img src="/wallpaper.webp" alt="" />
      </div>

      <div class="shell" id="shell">
        <div class="safe-top"></div>

        <div class="conn-bar" id="connBar" role="alert">
          <span id="connText"></span>
          <button class="chip-btn" id="connAction" type="button" style="height:24px;">重连</button>
        </div>

        <div class="toast" id="toast" role="status"></div>

        <main class="scroll" id="scroll">
          <section class="view is-active" id="view-home"></section>

          <section class="view" id="view-tasks">
            <div class="seg" id="tSeg">
              <button class="is-active" data-s="small" type="button">零碎待办</button>
              <button data-s="all" type="button">全部任务</button>
              <button data-s="repeat" type="button">重复任务</button>
            </div>
            <div id="tasksBody" style="display:flex; flex-direction:column; gap:12px;"></div>
          </section>

          <section class="view" id="view-records">
            <div class="top-bar">
              <span class="date-note" id="recTitle">向上滑动查看更早记录</span>
              <span class="sec-sub" id="recOffset">00:00 – 23:59</span>
            </div>
            <div id="recMain" style="display:flex; flex-direction:column; gap:12px;"></div>
          </section>

          <section class="view" id="view-more">
            <div class="seg" id="mSeg">
              <button class="is-active" data-s="tools" type="button">工具</button>
              <button data-s="goals" type="button">目标</button>
              <button data-s="settings" type="button">设置</button>
            </div>
            <div id="moreBody" style="display:flex; flex-direction:column; gap:12px;"></div>
          </section>
        </main>

        <div class="range-bar" id="rangeBar">
          <button class="r-tab is-active" data-m="list" type="button">时间轴</button>
          <span class="r-sep"></span>
          <button class="r-tab" data-m="calendar" type="button">日历</button>
          <span class="r-sep"></span>
          <button class="r-tab" data-m="today" type="button">今天</button>
          <button class="r-tab" data-m="7d" type="button">7天</button>
          <button class="r-tab" data-m="30d" type="button">30天</button>
        </div>

        <nav class="bottom-nav" id="bNav" aria-label="主导航">
          <button class="nav-btn is-active" data-t="home" type="button">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
            <span>此刻</span>
          </button>
          <button class="nav-btn" data-t="tasks" type="button">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
            <span>待办</span>
          </button>
          <button class="nav-btn" data-t="records" type="button">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/></svg>
            <span>记录</span>
          </button>
          <button class="nav-btn" data-t="more" type="button">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
            <span>更多</span>
          </button>
        </nav>

        <div class="sheet-mask" id="sheetMask" role="dialog" aria-modal="true">
          <div class="sheet">
            <div class="sheet-bar"></div>
            <div class="sheet-head">
              <span id="sheetTitle"></span>
              <button class="chip-btn" id="sheetClose" type="button">关闭</button>
            </div>
            <div id="sheetBody"></div>
          </div>
        </div>

        <div class="setup-overlay" id="setupOverlay" style="display:none;"></div>
      </div>
    `;

    this.shellEl = this.q("#shell");
    this.connBarEl = this.q("#connBar");
    this.connTextEl = this.q("#connText");
    this.connActionEl = this.q("#connAction") as HTMLButtonElement;
    this.toastEl = this.q("#toast");
    this.scrollEl = this.q("#scroll");
    this.homeEl = this.q("#view-home");
    this.tasksBodyEl = this.q("#tasksBody");
    this.recTitleEl = this.q("#recTitle");
    this.recOffsetEl = this.q("#recOffset");
    this.recMainEl = this.q("#recMain");
    this.moreBodyEl = this.q("#moreBody");
    this.rangeBarEl = this.q("#rangeBar");
    this.bottomNavEl = this.q("#bNav");
    this.sheetMaskEl = this.q("#sheetMask");
    this.sheetTitleEl = this.q("#sheetTitle");
    this.sheetBodyEl = this.q("#sheetBody");
    this.setupOverlayEl = this.q("#setupOverlay");

    this.bindChromeEvents();

    this.store.subscribe((state) => {
      this.onStoreChange(state);
    });

    this.startClockLoop();

    // Auto-connect if saved config or URL query parameter exists; otherwise show first-run setup gate.
    const hasQueryServer =
      typeof window !== "undefined" && Boolean(new URLSearchParams(window.location.search).get("server"));
    if (hasSavedConnectionConfig() || hasQueryServer) {
      void this.store.connect().catch((err) => {
        if (err instanceof UnauthorizedError) {
          this.openConnectionSetup("访问令牌无效或已过期，请重新输入。");
        }
      });
    } else {
      this.openConnectionSetup();
    }
  }

  async configure(config: ClientConnectionConfig): Promise<void> {
    saveConnectionConfig(config);
    this.api.setConfig(config.serverUrl, config.token);
    this.records.invalidateCaches();
    await this.store.connect();
    this.closeConnectionSetup();
  }

  private q(selector: string): HTMLElement {
    return this.root.querySelector(selector) as HTMLElement;
  }

  private ctx(): UiContext {
    return {
      store: this.store,
      toast: (msg) => this.toast(msg),
      openSheet: (title, html, onMount) => this.openSheet(title, html, onMount),
      closeSheet: () => this.closeSheet(),
      canWrite: () => this.canWrite(),
      runWrite: (action, successToast) => this.runWrite(action, successToast),
      completeTaskWithConflict: (id, backFree) => this.completeTaskWithConflict(id, backFree),
      reopenTaskWithConflict: (id) => this.reopenTaskWithConflict(id),
      switchTab: (tab) => this.switchTab(tab),
      openConnectionSetup: (reason) => this.openConnectionSetup(reason),
      openGoalEditor: (goal) => openGoalEditorSheet(this.ctx(), goal),
      openTaskEditor: (opts) => openTaskEditorSheet(this.ctx(), opts),
      openChecklistDetail: (id) => openChecklistDetailSheet(this.ctx(), id),
      openRepeatingEditor: (rep) => openRepeatingEditorSheet(this.ctx(), rep),
      openNoteEditor: (note) => openNoteEditorSheet(this.ctx(), note),
      openShortcutEditor: (sc) => openShortcutEditorSheet(this.ctx(), sc),
      refreshRecordsView: (opts) => {
        this.syncRangeBar();
        void this.records.render(
          this.recTitleEl,
          this.recOffsetEl,
          this.recMainEl,
          this.ctx(),
          opts,
        );
      },
    };
  }

  private bindChromeEvents(): void {
    this.bottomNavEl.querySelectorAll<HTMLButtonElement>(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.t as MainTab));
    });

    this.q("#tSeg")
      .querySelectorAll<HTMLButtonElement>("button")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.tasksSeg = btn.dataset.s as TasksSegment;
          this.q("#tSeg")
            .querySelectorAll("button")
            .forEach((b) => b.classList.toggle("is-active", b === btn));
          renderTasksView(this.tasksBodyEl, this.tasksSeg, this.ctx());
        });
      });

    this.q("#mSeg")
      .querySelectorAll<HTMLButtonElement>("button")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.moreSeg = btn.dataset.s as MoreSegment;
          this.q("#mSeg")
            .querySelectorAll("button")
            .forEach((b) => b.classList.toggle("is-active", b === btn));
          if (this.moreSeg === "settings") {
            void this.store.refreshCalendarStatus().catch(() => {});
          }
          renderMoreView(this.moreBodyEl, this.moreSeg, this.ctx());
        });
      });

    this.rangeBarEl.querySelectorAll<HTMLButtonElement>(".r-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.records.mode = btn.dataset.m as RecordsMode;
        this.syncRangeBar();
        void this.records.render(this.recTitleEl, this.recOffsetEl, this.recMainEl, this.ctx());
      });
    });

    this.connActionEl.addEventListener("click", () => {
      const st = this.store.getState();
      if (st.status === "unauthorized") {
        this.openConnectionSetup("鉴权已失效，请检查访问令牌。");
      } else {
        this.toast("正在重连并同步时钟...");
        void this.store.connect().catch((err) => this.toast(formatErrorToast(err)));
      }
    });

    this.q("#sheetClose").addEventListener("click", () => this.closeSheet());
    this.sheetMaskEl.addEventListener("click", (e) => {
      if (e.target === this.sheetMaskEl) this.closeSheet();
    });

    // Android hardware back / browser back dismisses open bottom sheet cleanly.
    window.addEventListener("popstate", () => {
      if (this.sheetOpen) {
        this.sheetOpen = false;
        this.sheetMaskEl.classList.remove("is-open");
      }
    });

    // Browser online/offline instant feedback.
    window.addEventListener("online", () => {
      if (hasSavedConnectionConfig()) {
        void this.store.connect().catch(() => {});
      }
    });
    window.addEventListener("offline", () => {
      this.renderBanner(this.store.getState());
    });
  }

  private onStoreChange(state: InpaceStoreState): void {
    this.renderBanner(state);
    const snap = state.snapshot;
    if (snap && snap.state_version !== this.lastRenderedVersion) {
      this.lastRenderedVersion = snap.state_version;
      this.records.invalidateCaches();
      this.overdueAnnouncedIntervalId = null;
    }
    this.renderCurrentTab();
  }

  private renderBanner(state: InpaceStoreState): void {
    const navigatorOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const isOffline = navigatorOffline || state.status === "offline";
    const isZen = Boolean(state.snapshot?.settings.zen_mode);

    this.shellEl.classList.toggle("is-offline", isOffline || state.status === "unauthorized");
    this.shellEl.classList.toggle("is-zen", isZen);

    if (state.status === "unauthorized") {
      this.connBarEl.className = "conn-bar is-show conn-bar--err";
      this.connTextEl.textContent = "鉴权失效 (401) · 无法同步";
      this.connActionEl.textContent = "去配置";
    } else if (isOffline) {
      this.connBarEl.className = "conn-bar is-show conn-bar--err";
      this.connTextEl.textContent = "已离线 · 暂时无法写入";
      this.connActionEl.textContent = "重连";
    } else if (state.status === "connecting") {
      this.connBarEl.className = "conn-bar is-show conn-bar--warn";
      this.connTextEl.textContent = "正在重连并同步...";
      this.connActionEl.textContent = "刷新";
    } else {
      this.connBarEl.className = "conn-bar";
    }
  }

  private syncRangeBar(): void {
    this.rangeBarEl.classList.toggle("is-show", this.tab === "records" && !this.setupOpen);
    this.rangeBarEl.querySelectorAll<HTMLButtonElement>(".r-tab").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.m === this.records.mode);
    });
  }

  private switchTab(tab: MainTab): void {
    this.tab = tab;
    this.root.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("is-active", v.id === `view-${tab}`);
    });
    this.bottomNavEl.querySelectorAll<HTMLButtonElement>(".nav-btn").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.t === tab);
    });
    this.scrollEl.scrollTop = 0;
    this.syncRangeBar();
    this.renderCurrentTab();
  }

  private renderCurrentTab(): void {
    const ctx = this.ctx();
    if (this.tab === "home") {
      renderHomeView(this.homeEl, ctx);
    } else if (this.tab === "tasks") {
      renderTasksView(this.tasksBodyEl, this.tasksSeg, ctx);
    } else if (this.tab === "records") {
      this.syncRangeBar();
      void this.records.render(this.recTitleEl, this.recOffsetEl, this.recMainEl, ctx);
    } else {
      renderMoreView(this.moreBodyEl, this.moreSeg, ctx);
    }
  }

  private canWrite(): boolean {
    const st = this.store.getState();
    const navOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (navOffline || st.status === "offline") {
      this.toast("当前离线，无法保存更改");
      return false;
    }
    if (st.status === "unauthorized") {
      this.toast("鉴权已失效 (401)，请重新配置连接");
      return false;
    }
    return true;
  }

  private async runWrite<T>(action: () => Promise<T>, successToast?: string): Promise<T | null> {
    if (!this.canWrite()) return null;
    try {
      const res = await action();
      if (successToast) this.toast(successToast);
      return res;
    } catch (err) {
      if (err instanceof OfflineError || err instanceof UnauthorizedError) {
        this.toast(formatErrorToast(err));
      } else {
        this.toast(formatErrorToast(err));
      }
      return null;
    }
  }

  private async completeTaskWithConflict(
    taskId: string,
    switchToFreeTimeIfActive = false,
  ): Promise<void> {
    if (!this.canWrite()) return;
    try {
      const resp = await this.store.completeTask(taskId, switchToFreeTimeIfActive);
      const isCal = resp.task.task.source.kind === "calendar";
      this.toast(isCal ? "已完成（已回写日历）" : `已完成「${resp.task.task.title}」`);
    } catch (err) {
      if (err instanceof ConflictError && err.code === "calendar_conflict") {
        showCalendarConflictSheet(this.ctx(), err, "确认并勾选完成", async () => {
          await this.completeTaskWithConflict(taskId, switchToFreeTimeIfActive);
        });
      } else {
        this.toast(formatErrorToast(err));
      }
    }
  }

  private async reopenTaskWithConflict(taskId: string): Promise<void> {
    if (!this.canWrite()) return;
    try {
      const resp = await this.store.reopenTask(taskId);
      const isCal = resp.task.task.source.kind === "calendar";
      this.toast(isCal ? "已恢复（已回写日历）" : "已恢复任务");
    } catch (err) {
      if (err instanceof ConflictError && err.code === "calendar_conflict") {
        showCalendarConflictSheet(this.ctx(), err, "确认并重新打开", async () => {
          await this.reopenTaskWithConflict(taskId);
        });
      } else {
        this.toast(formatErrorToast(err));
      }
    }
  }

  private openSheet(title: string, html: string, onMount?: (body: HTMLElement) => void): void {
    this.sheetTitleEl.textContent = title;
    this.sheetBodyEl.innerHTML = html;
    this.sheetMaskEl.classList.add("is-open");
    if (!this.sheetOpen) {
      this.sheetOpen = true;
      try {
        history.pushState({ inpaceSheet: true }, "");
      } catch {
        // Ignore history pushState limitations in restricted WebViews.
      }
    }
    onMount?.(this.sheetBodyEl);
  }

  private closeSheet(): void {
    if (!this.sheetOpen) return;
    this.sheetOpen = false;
    this.sheetMaskEl.classList.remove("is-open");
  }

  private toast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add("is-show");
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove("is-show");
    }, 2400);
  }

  private openConnectionSetup(initialErr?: string): void {
    this.setupOpen = true;
    this.syncRangeBar();
    const cfg = loadConnectionConfig();
    const canClose = Boolean(this.store.getState().snapshot);

    this.setupOverlayEl.style.display = "flex";
    this.setupOverlayEl.innerHTML = `
      <div class="setup-card glass">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <div class="setup-title" style="margin:0;">连接 Inpace 服务</div>
          ${canClose ? `<button class="chip-btn" id="setupCancel" type="button">关闭</button>` : ""}
        </div>
        <p class="setup-sub">
          Inpace 以服务端为唯一事实源。填入已部署的 <code>inpace-server</code> 地址与访问令牌即可开始 24/7 时间流。
        </p>
        <div class="setup-err" id="setupErr" style="display:${initialErr ? "block" : "none"};">${esc(initialErr ?? "")}</div>
        <div class="field">
          <label class="field-label" for="setupUrl">服务器地址</label>
          <input class="inp" id="setupUrl" type="url" placeholder="https://inpace.example.com" value="${esc(cfg.serverUrl)}" />
        </div>
        <div class="field">
          <label class="field-label" for="setupTok">访问令牌（Bearer Token，开发模式可留空）</label>
          <input class="inp" id="setupTok" type="password" placeholder="INPACE_API_TOKEN" value="${esc(cfg.token ?? "")}" />
        </div>
        <button class="btn-fill" id="setupGo" type="button" style="width:100%; margin-top:6px;">连接并同步</button>
      </div>
    `;

    this.setupOverlayEl.querySelector("#setupCancel")?.addEventListener("click", () => {
      this.closeConnectionSetup();
    });

    const submit = async () => {
      const urlInput = this.setupOverlayEl.querySelector<HTMLInputElement>("#setupUrl")!;
      const tokInput = this.setupOverlayEl.querySelector<HTMLInputElement>("#setupTok")!;
      const errBox = this.setupOverlayEl.querySelector<HTMLElement>("#setupErr")!;
      const goBtn = this.setupOverlayEl.querySelector<HTMLButtonElement>("#setupGo")!;

      const serverUrl = urlInput.value.trim().replace(/\/+$/, "");
      const token = tokInput.value.trim() || null;
      if (!serverUrl) {
        errBox.textContent = "请输入服务器地址";
        errBox.style.display = "block";
        return;
      }

      errBox.style.display = "none";
      goBtn.disabled = true;
      goBtn.textContent = "正在连接...";
      try {
        await this.configure({ serverUrl, token });
        this.toast("已连接并校准服务端时钟");
      } catch (err) {
        errBox.textContent = formatErrorToast(err);
        errBox.style.display = "block";
      } finally {
        goBtn.disabled = false;
        goBtn.textContent = "连接并同步";
      }
    };

    this.setupOverlayEl.querySelector("#setupGo")?.addEventListener("click", () => void submit());
    this.setupOverlayEl.querySelector("#setupTok")?.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Enter") void submit();
    });
  }

  private closeConnectionSetup(): void {
    this.setupOpen = false;
    this.setupOverlayEl.style.display = "none";
    this.syncRangeBar();
    this.renderCurrentTab();
  }

  private startClockLoop(): void {
    const tick = () => {
      const snap = this.store.getState().snapshot;
      if (snap && this.tab === "home") {
        const proj = this.store.getProjectedActiveTimer();
        if (proj) {
          const digits = formatProjectedDigits(proj);
          const el = this.homeEl.querySelector("#hDigits");
          if (el && digits.text !== this.lastDigitText) {
            el.textContent = digits.text;
            this.lastDigitText = digits.text;
          }
          // Smoothly transition Hero card to amber Overdue tone at 00:00 without stopping!
          if (
            digits.isOverdue &&
            snap.active.interval.timer_state.kind === "timer" &&
            this.overdueAnnouncedIntervalId !== snap.active.interval.id
          ) {
            this.overdueAnnouncedIntervalId = snap.active.interval.id;
            const meta = describeIntervalTarget(snap.active.interval.target, snap);
            this.toast(`「${meta.title}」已到时，正向累计超时`);
            renderHomeView(this.homeEl, this.ctx());
          }
        }
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
    }
    this.rafId = window.requestAnimationFrame(tick);
  }
}
