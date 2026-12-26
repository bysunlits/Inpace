import { ConflictError, InpaceApiClient, UnauthorizedError } from "../api/client";
import wallpaperUrl from "../assets/wallpaper.webp";
import { syncAndroidKeepAlive } from "../platform/androidBackground";
import {
  hasSavedConnectionConfig,
  loadConnectionConfig,
  loadFocusedSmallTaskId,
  saveConnectionConfig,
  saveFocusedSmallTaskId,
  type ClientConnectionConfig,
} from "../platform/config";
import { TauriAndroidNotificationBridge } from "../platform/notifications";
import { InpaceStore, type InpaceStoreState } from "../store/inpaceStore";
import { clearCachedSnapshot } from "../store/optimistic";
import type {
  MainTab,
  MoreSegment,
  PickerOption,
  RecordsMode,
  TasksSegment,
  UiContext,
} from "./context";
import { formatErrorToast, showCalendarConflictSheet } from "./context";
import { describeIntervalTarget, esc, findTaskById, fmtTaskSchedule } from "./format";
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
import { TasksController } from "./tasksView";
import type { SnapshotResponse } from "../types/inpace";

export class InpaceApp {
  readonly store: InpaceStore;
  readonly api: InpaceApiClient;

  private root: HTMLElement;
  private tab: MainTab = "home";
  private tasksSeg: TasksSegment = "calendar";
  private moreSeg: MoreSegment = "tools";
  private focusedSmallTaskId: string | null = loadFocusedSmallTaskId();
  private tasks = new TasksController();
  private records = new RecordsController();

  private toastTimer: number | null = null;
  private rafId: number | null = null;
  private lastDigitText = "";
  private overdueAnnouncedIntervalId: string | null = null;
  private lastRenderedVersion = -1;
  private lastRenderedSnap: SnapshotResponse | null = null;
  private lastKeepAliveKey = "";
  private lastSettingsMetaKey = "";
  private sheetOpen = false;
  private pickerOpen = false;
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
  private pickerMaskEl!: HTMLElement;
  private pickerTitleEl!: HTMLElement;
  private pickerBodyEl!: HTMLElement;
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
      <div class="shell" id="shell">
        <div class="wallpaper" aria-hidden="true">
          <img src="${wallpaperUrl}" alt="" />
        </div>

        <div class="safe-top"></div>

        <div class="conn-bar" id="connBar" role="alert">
          <span id="connText"></span>
          <button class="chip-btn" id="connAction" type="button" style="height:24px;">立即重连</button>
        </div>

        <div class="toast" id="toast" role="status"></div>

        <main class="scroll" id="scroll">
          <section class="view is-active" id="view-home"></section>

          <section class="view" id="view-tasks">
            <div class="seg" id="tSeg">
              <button class="is-active" data-s="calendar" type="button">日历</button>
              <button data-s="small" type="button">零碎待办</button>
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
          <button class="r-tab" data-m="today" type="button">今天</button>
          <button class="r-tab" data-m="7d" type="button">7天</button>
          <button class="r-tab" data-m="30d" type="button">30天</button>
          <button class="r-tab" data-m="custom" type="button">自定义</button>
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

        <div class="sheet-mask picker-mask" id="pickerMask" role="dialog" aria-modal="true">
          <div class="sheet">
            <div class="sheet-bar"></div>
            <div class="sheet-head">
              <span id="pickerTitle"></span>
              <button class="chip-btn" id="pickerClose" type="button">取消</button>
            </div>
            <div id="pickerBody"></div>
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
    this.pickerMaskEl = this.q("#pickerMask");
    this.pickerTitleEl = this.q("#pickerTitle");
    this.pickerBodyEl = this.q("#pickerBody");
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
    if (this.api.getBaseUrl() !== config.serverUrl.replace(/\/+$/, "")) {
      clearCachedSnapshot();
    }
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
      openPicker: (title, options, selectedValue, onSelect) =>
        this.openPicker(title, options, selectedValue, onSelect),
      canWrite: () => this.canWrite(),
      runWrite: (action, successToast) => this.runWrite(action, successToast),
      completeTaskWithConflict: (id, backFree) => this.completeTaskWithConflict(id, backFree),
      reopenTaskWithConflict: (id) => this.reopenTaskWithConflict(id),
      switchTab: (tab) => this.switchTab(tab),
      switchTasksSegment: (segment) => this.switchTasksSegment(segment),
      openConnectionSetup: (reason) => this.openConnectionSetup(reason),
      openGoalEditor: (goal) => openGoalEditorSheet(this.ctx(), goal),
      openTaskEditor: (opts) => openTaskEditorSheet(this.ctx(), opts),
      openChecklistDetail: (id) => openChecklistDetailSheet(this.ctx(), id),
      openRepeatingEditor: (rep) => openRepeatingEditorSheet(this.ctx(), rep),
      openNoteEditor: (note) => openNoteEditorSheet(this.ctx(), note),
      openShortcutEditor: (sc) => openShortcutEditorSheet(this.ctx(), sc),
      getFocusedSmallTaskId: () => this.focusedSmallTaskId,
      setFocusedSmallTaskId: (taskId) => this.setFocusedSmallTaskId(taskId),
      openSmallTaskPicker: (opts) => this.openSmallTaskPicker(opts),
      startSmallTaskFocus: (taskId, jumpHome) => this.startSmallTaskFocus(taskId, jumpHome),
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

  private setFocusedSmallTaskId(taskId: string | null): void {
    this.focusedSmallTaskId = taskId;
    saveFocusedSmallTaskId(taskId);
    const st = this.store.getState();
    syncAndroidKeepAlive(st.snapshot, st.clockOffsetMs, this.focusedSmallTaskId);
    if (this.tab === "home") {
      renderHomeView(this.homeEl, this.ctx());
    }
  }

  private async startSmallTaskFocus(taskId: string, jumpHome = false): Promise<void> {
    const snap = this.store.getState().snapshot;
    if (!snap) return;
    const task = findTaskById(snap, taskId);
    if (!task) return;

    this.focusedSmallTaskId = task.id;
    saveFocusedSmallTaskId(task.id);

    const active = snap.active.interval;
    if (jumpHome) {
      this.switchTab("home");
    }

    if (active.target.kind === "small_tasks") {
      if (active.note.trim() !== task.title) {
        await this.runWrite(() => this.store.updateIntervalNote(active.id, task.title));
      } else {
        this.renderCurrentTab();
      }
    } else {
      await this.runWrite(() => this.store.switchToSmallTasks({ note: task.title }));
    }

    const latest = this.store.getState();
    syncAndroidKeepAlive(latest.snapshot, latest.clockOffsetMs, this.focusedSmallTaskId);
    if (this.tab === "home") {
      renderHomeView(this.homeEl, this.ctx());
    }
  }

  private openSmallTaskPicker(
    opts: { switchIfNotActive?: boolean; jumpHome?: boolean } = {},
  ): void {
    const snap = this.store.getState().snapshot;
    if (!snap) return;
    const tz = snap.settings.timezone;
    const todayIso = snap.logical_date;
    const active = snap.active.interval;
    const isSmallActive = active.target.kind === "small_tasks";

    const todaySmall = snap.small_tasks;
    const upcomingSmall = snap.other_tasks.filter(
      (tv) => tv.task.status === "open" && !tv.task.is_important,
    );
    const list = todaySmall.length > 0 ? todaySmall : upcomingSmall;
    const curId = this.focusedSmallTaskId;

    const renderOpt = (tv: (typeof list)[number]) => {
      const t = tv.task;
      const sel = t.id === curId || (!curId && isSmallActive && active.note.trim() === t.title);
      const sched = fmtTaskSchedule(t, tz, todayIso);
      return `
        <button class="sheet-opt ${sel ? "is-sel" : ""}" data-sm-pick="${esc(t.id)}" type="button" data-w="1">
          <div style="min-width:0;">
            <div style="font-weight:${sel ? "600" : "500"}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(t.title)}</div>
            ${
              sched || t.source.kind === "calendar"
                ? `<div class="task-sub" style="margin-top:3px;">
                    ${sched ? `<span>${esc(sched)}</span>` : ""}
                    ${t.source.kind === "calendar" ? `<span class="badge badge--mist">日历</span>` : ""}
                  </div>`
                : ""
            }
          </div>
          <span style="flex-shrink:0;">${sel ? "✓" : "▶"}</span>
        </button>
      `;
    };

    this.openSheet(
      "选择当前处理的零碎待办",
      `
        <div class="sec-sub" style="margin:-6px 0 12px;">
          时间记在「零碎待办」名下，主页只聚焦你选中的这一条。
        </div>
        ${
          list.length
            ? list.map(renderOpt).join("")
            : `<div class="card-list glass" style="margin-bottom:12px;"><div class="empty-row">当前暂无待处理的零碎待办</div></div>`
        }
        <div style="display:flex; gap:8px; margin-top:10px;">
          ${
            !isSmallActive && opts.switchIfNotActive
              ? `<button class="btn-glass" id="smPickBare" type="button" data-w="1" style="flex:1;">暂不指定，直接计时</button>`
              : ""
          }
          <button class="btn-fill" id="smPickNew" type="button" data-w="1" style="flex:1;">+ 记一条零碎待办</button>
        </div>
      `,
      (body) => {
        body.querySelectorAll<HTMLButtonElement>("[data-sm-pick]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const id = btn.dataset.smPick!;
            this.closeSheet();
            void this.startSmallTaskFocus(id, opts.jumpHome ?? false);
          });
        });

        body.querySelector("#smPickBare")?.addEventListener("click", () => {
          this.closeSheet();
          this.setFocusedSmallTaskId(null);
          void this.runWrite(() => this.store.switchToSmallTasks());
          if (opts.jumpHome) this.switchTab("home");
        });

        body.querySelector("#smPickNew")?.addEventListener("click", () => {
          openTaskEditorSheet(this.ctx(), {
            defaultQueue: { kind: "today" },
            defaultImportant: false,
          });
        });
      },
    );
  }

  private switchTasksSegment(segment: TasksSegment): void {
    this.tasksSeg = segment;
    this.q("#tSeg")
      .querySelectorAll<HTMLButtonElement>("button")
      .forEach((b) => b.classList.toggle("is-active", b.dataset.s === segment));
    this.scrollEl.scrollTop = 0;
    this.tasks.render(this.tasksBodyEl, this.tasksSeg, this.ctx());
  }

  private bindChromeEvents(): void {
    this.bottomNavEl.querySelectorAll<HTMLButtonElement>(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.t as MainTab));
    });

    this.q("#tSeg")
      .querySelectorAll<HTMLButtonElement>("button")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          this.switchTasksSegment(btn.dataset.s as TasksSegment);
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
          this.scrollEl.scrollTop = 0;
          if (this.moreSeg === "settings") {
            void this.store.refreshCalendarStatus().catch(() => {});
          }
          renderMoreView(this.moreBodyEl, this.moreSeg, this.ctx());
        });
      });

    this.rangeBarEl.querySelectorAll<HTMLButtonElement>(".r-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.m as RecordsMode;
        if (mode === "custom") {
          this.records.openCustomRangeSheet(this.ctx());
          return;
        }
        this.records.mode = mode;
        this.syncRangeBar();
        this.scrollEl.scrollTop = 0;
        void this.records.render(this.recTitleEl, this.recOffsetEl, this.recMainEl, this.ctx());
      });
    });

    this.connActionEl.addEventListener("click", () => {
      const st = this.store.getState();
      if (st.status === "unauthorized") {
        this.openConnectionSetup("鉴权已失效，请检查访问令牌。");
      } else if (st.status === "idle") {
        void this.store.connect().catch((err) => this.toast(formatErrorToast(err)));
      } else {
        this.store.handleResume(true);
      }
    });

    this.q("#sheetClose").addEventListener("click", () => this.closeSheet());
    this.sheetMaskEl.addEventListener("click", (e) => {
      if (e.target === this.sheetMaskEl) this.closeSheet();
    });

    this.q("#pickerClose").addEventListener("click", () => this.closePicker());
    this.pickerMaskEl.addEventListener("click", (e) => {
      if (e.target === this.pickerMaskEl) this.closePicker();
    });

    // Android hardware back dismisses stacked picker first, then outer bottom sheet.
    window.addEventListener("popstate", () => {
      if (this.pickerOpen) {
        this.pickerOpen = false;
        this.pickerMaskEl.classList.remove("is-open");
      } else if (this.sheetOpen) {
        this.sheetOpen = false;
        this.sheetMaskEl.classList.remove("is-open");
      }
    });

    // Network & Android foreground lifecycle hooks for automatic silent reconnect.
    window.addEventListener("online", () => {
      this.renderBanner(this.store.getState());
      this.store.handleResume(true);
    });
    window.addEventListener("offline", () => {
      this.renderBanner(this.store.getState());
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        this.store.handleResume(false);
      }
    });
    window.addEventListener("focus", () => {
      this.store.handleResume(false);
    });
    window.addEventListener("pageshow", () => {
      this.store.handleResume(false);
    });
    window.addEventListener("inpace:android-resume", () => {
      const st = this.store.getState();
      syncAndroidKeepAlive(st.snapshot, st.clockOffsetMs, this.focusedSmallTaskId);
      this.store.handleResume(false);
      if (this.tab === "more" && this.moreSeg === "settings") {
        renderMoreView(this.moreBodyEl, this.moreSeg, this.ctx());
      }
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

    const kaKey = snap
      ? `${snap.active.interval.id}|${snap.active.interval.time_ms}|${snap.active.interval.note}|${this.focusedSmallTaskId ?? ""}`
      : "";
    if (kaKey !== this.lastKeepAliveKey) {
      this.lastKeepAliveKey = kaKey;
      syncAndroidKeepAlive(snap, state.clockOffsetMs, this.focusedSmallTaskId);
    }

    const settingsMetaKey = `${state.streamState}|${state.calendarStatus?.connected ?? ""}|${state.calendarStatus?.last_sync_ms ?? ""}|${state.calendarStatus?.last_error ?? ""}`;
    const snapChanged = snap !== this.lastRenderedSnap;
    const settingsMetaChanged =
      this.tab === "more" &&
      this.moreSeg === "settings" &&
      settingsMetaKey !== this.lastSettingsMetaKey;

    if (snapChanged || settingsMetaChanged) {
      this.lastRenderedSnap = snap;
      this.lastSettingsMetaKey = settingsMetaKey;
      this.renderCurrentTab();
    }
  }

  private renderBanner(state: InpaceStoreState): void {
    const navigatorOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const isUnauthorized = state.bannerMode === "unauthorized" || state.status === "unauthorized";
    const isOfflineBanner = navigatorOffline || state.bannerMode === "offline";
    const isZen = Boolean(state.snapshot?.settings.zen_mode);

    // Keep interactive controls responsive during transient SSE reconnects; only lock on OS offline or 401.
    this.shellEl.classList.toggle("is-offline", navigatorOffline || isUnauthorized);
    this.shellEl.classList.toggle("is-zen", isZen);

    if (isUnauthorized) {
      this.connBarEl.className = "conn-bar is-show conn-bar--err";
      this.connTextEl.textContent = "鉴权失效 (401) · 无法同步";
      this.connActionEl.textContent = "去配置";
    } else if (navigatorOffline) {
      this.connBarEl.className = "conn-bar is-show conn-bar--err";
      this.connTextEl.textContent = "网络已离线 · 恢复后自动重连";
      this.connActionEl.textContent = "重试";
    } else if (isOfflineBanner) {
      this.connBarEl.className = "conn-bar is-show conn-bar--err";
      this.connTextEl.textContent = "暂时无法连接服务器 · 后台重连中";
      this.connActionEl.textContent = "重试";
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
    const prevScroll = this.scrollEl.scrollTop;
    const ctx = this.ctx();
    if (this.tab === "home") {
      renderHomeView(this.homeEl, ctx);
    } else if (this.tab === "tasks") {
      this.tasks.render(this.tasksBodyEl, this.tasksSeg, ctx);
    } else if (this.tab === "records") {
      this.syncRangeBar();
      void this.records.render(this.recTitleEl, this.recOffsetEl, this.recMainEl, ctx);
    } else {
      renderMoreView(this.moreBodyEl, this.moreSeg, ctx);
    }
    if (this.tab !== "records") {
      this.scrollEl.scrollTop = prevScroll;
    }
  }

  private canWrite(): boolean {
    const st = this.store.getState();
    const navOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (navOffline) {
      this.toast("当前网络已离线，请联网后重试");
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
      this.toast(formatErrorToast(err));
      return null;
    }
  }

  private async completeTaskWithConflict(
    taskId: string,
    switchToFreeTimeIfActive = false,
  ): Promise<void> {
    if (!this.canWrite()) return;
    try {
      await this.store.completeTask(taskId, switchToFreeTimeIfActive);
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
      await this.store.reopenTask(taskId);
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
    this.closePicker();
    if (!this.sheetOpen) return;
    this.sheetOpen = false;
    this.sheetMaskEl.classList.remove("is-open");
  }

  private openPicker(
    title: string,
    options: PickerOption[],
    selectedValue: string,
    onSelect: (value: string) => void,
  ): void {
    this.pickerTitleEl.textContent = title;
    this.pickerBodyEl.innerHTML = options
      .map((opt) => {
        const sel = opt.value === selectedValue;
        return `
          <button class="sheet-opt ${sel ? "is-sel" : ""}" data-pk="${esc(opt.value)}" type="button">
            <div style="min-width:0;">
              <div style="font-weight:${sel ? "600" : "400"};">${esc(opt.label)}</div>
              ${opt.sub ? `<div class="sec-sub">${esc(opt.sub)}</div>` : ""}
            </div>
            <span>${sel ? "✓" : ""}</span>
          </button>
        `;
      })
      .join("");
    this.pickerMaskEl.classList.add("is-open");
    if (!this.pickerOpen) {
      this.pickerOpen = true;
      try {
        history.pushState({ inpacePicker: true }, "");
      } catch {
        // Ignore history pushState limitations in restricted WebViews.
      }
    }
    this.pickerBodyEl.querySelectorAll<HTMLButtonElement>("[data-pk]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.pk ?? "";
        this.closePicker();
        onSelect(val);
      });
    });
  }

  private closePicker(): void {
    if (!this.pickerOpen) return;
    this.pickerOpen = false;
    this.pickerMaskEl.classList.remove("is-open");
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
      const st = this.store.getState();
      const snap = st.snapshot;
      if (snap) {
        const proj = this.store.getProjectedActiveTimer();
        if (proj) {
          const digits = formatProjectedDigits(proj);
          if (this.tab === "home") {
            const el = this.homeEl.querySelector("#hDigits");
            if (el && digits.text !== this.lastDigitText) {
              el.textContent = digits.text;
              this.lastDigitText = digits.text;
            }
          }
          // Smoothly transition Hero card and Android status-bar chronometer to Overdue at 00:00 without stopping!
          if (
            digits.isOverdue &&
            snap.active.interval.timer_state.kind === "timer" &&
            this.overdueAnnouncedIntervalId !== snap.active.interval.id
          ) {
            this.overdueAnnouncedIntervalId = snap.active.interval.id;
            const meta = describeIntervalTarget(snap.active.interval.target, snap);
            this.toast(`「${meta.title}」已到时，正向累计超时`);
            syncAndroidKeepAlive(snap, st.clockOffsetMs, this.focusedSmallTaskId);
            if (this.tab === "home") {
              renderHomeView(this.homeEl, this.ctx());
            }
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
