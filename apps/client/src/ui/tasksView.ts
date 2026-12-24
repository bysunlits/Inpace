import type { TaskView } from "../types/inpace";
import type { TasksSegment, UiContext } from "./context";
import { esc, fmtRepeatingRule, fmtSecsCompact, fmtTaskSchedule } from "./format";
import { icon } from "./icons";

export function renderTasksView(
  container: HTMLElement,
  segment: TasksSegment,
  ctx: UiContext,
): void {
  const snap = ctx.store.getState().snapshot;
  if (!snap) {
    container.innerHTML = `<div class="card-list glass"><div class="empty-row">正在加载待办...</div></div>`;
    return;
  }

  const tz = snap.settings.timezone;

  if (segment === "small") {
    const list = snap.small_tasks;
    container.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <button class="btn-glass btn-glass--sm" id="tStartSmall" type="button" data-w="1">开始「零碎待办」计时</button>
        <button class="btn-fill btn-fill--sm" id="tAddSmall" type="button" data-w="1">${icon("plus", 14)}<span>记一条</span></button>
      </div>
      <div class="card-list glass">
        ${
          list.length
            ? list
                .map((tv) => {
                  const t = tv.task;
                  const sched = fmtTaskSchedule(t, tz);
                  return `
                    <div class="task-row">
                      <button class="chk" data-sc="${esc(t.id)}" type="button" data-w="1" aria-label="完成"></button>
                      <button class="task-body" data-se="${esc(t.id)}" type="button">
                        <div class="task-name"><span class="task-name-text">${esc(t.title)}</span></div>
                        <div class="task-sub">
                          ${sched ? `<span>${esc(sched)}</span>` : ""}
                          ${t.source.kind === "calendar" ? `<span class="badge">日历</span>` : ""}
                        </div>
                      </button>
                      <button class="chip-btn chip-btn--sm" data-sp="${esc(t.id)}" type="button" data-w="1">置顶</button>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">零碎待办已清空</div>`
        }
      </div>
    `;

    container.querySelector("#tStartSmall")?.addEventListener("click", () => {
      void ctx.runWrite(() => ctx.store.switchToSmallTasks(), "已切入：零碎待办");
      ctx.switchTab("home");
    });

    container.querySelector("#tAddSmall")?.addEventListener("click", () => {
      ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: false });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-sc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void ctx.completeTaskWithConflict(btn.dataset.sc!, false);
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-sp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.sp!;
        void ctx.runWrite(
          () => ctx.store.updateTask(id, { is_important: true }),
          "已置顶到主页今日任务",
        );
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-se]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tv = list.find((x) => x.task.id === btn.dataset.se);
        if (tv) ctx.openTaskEditor({ task: tv.task });
      });
    });
    return;
  }

  if (segment === "all") {
    const todayOpen = [...snap.home_tasks, ...snap.small_tasks];
    const tomorrowOpen = snap.other_tasks.filter(
      (tv) => tv.task.status === "open" && tv.task.queue.kind === "tomorrow",
    );
    const somedayOpen = snap.other_tasks.filter(
      (tv) => tv.task.status === "open" && tv.task.queue.kind === "someday",
    );

    const folderMap = new Map<string, TaskView[]>();
    for (const tv of snap.other_tasks) {
      if (tv.task.status === "open" && tv.task.queue.kind === "folder") {
        const name = tv.task.queue.name;
        const arr = folderMap.get(name) ?? [];
        arr.push(tv);
        folderMap.set(name, arr);
      }
    }

    const finished = snap.other_tasks.filter((tv) => tv.task.status !== "open");

    const renderGroup = (title: string, items: TaskView[], showEmpty = false) => {
      if (!items.length && !showEmpty) return "";
      return `
        <div class="sec-title"><span>${esc(title)} (${items.length})</span></div>
        <div class="card-list glass">
          ${
            items.length
              ? items
                  .map((tv) => {
                    const t = tv.task;
                    const sched = fmtTaskSchedule(t, tz);
                    return `
                      <div class="task-row">
                        <button class="chk" data-ac="${esc(t.id)}" type="button" data-w="1" aria-label="完成任务"></button>
                        <button class="task-body" data-ae="${esc(t.id)}" type="button">
                          <div class="task-name"><span class="task-name-text">${esc(t.title)}</span></div>
                          <div class="task-sub">
                            <span>${t.is_important ? "主页重点" : "零碎待办"}</span>
                            ${sched ? `<span>· ${esc(sched)}</span>` : ""}
                            ${t.source.kind === "calendar" ? `<span class="badge">日历</span>` : ""}
                            ${tv.tracked_secs_total > 0 ? `<span class="badge badge--jade">已记 ${fmtSecsCompact(tv.tracked_secs_total)}</span>` : ""}
                          </div>
                        </button>
                      </div>
                    `;
                  })
                  .join("")
              : `<div class="empty-row">暂无</div>`
          }
        </div>
      `;
    };

    const folderBlocks = Array.from(folderMap.entries())
      .map(([name, items]) => renderGroup(`文件夹 · ${name}`, items))
      .join("");

    container.innerHTML = `
      <div style="display:flex; justify-content:flex-end;">
        <button class="btn-fill btn-fill--sm" id="addT" type="button" data-w="1">${icon("plus", 14)}<span>新建任务</span></button>
      </div>
      ${renderGroup("今天", todayOpen, true)}
      ${renderGroup("明天", tomorrowOpen, true)}
      ${renderGroup("将来 (SOMEDAY)", somedayOpen)}
      ${folderBlocks}
      <div class="sec-title"><span>已完成 / 已忽略 (${finished.length})</span></div>
      <div class="card-list glass">
        ${
          finished.length
            ? finished
                .slice(0, 30)
                .map((tv) => {
                  const t = tv.task;
                  return `
                    <div class="task-row">
                      <button class="task-body" data-ae="${esc(t.id)}" type="button">
                        <div class="task-name is-done"><span class="task-name-text">${esc(t.title)}</span></div>
                        <div class="task-sub">
                          <span>${t.status === "dismissed" ? "已忽略" : "已完成"}</span>
                          ${tv.tracked_secs_total > 0 ? `<span>· 累计 ${fmtSecsCompact(tv.tracked_secs_total)}</span>` : ""}
                        </div>
                      </button>
                      <button class="chip-btn chip-btn--sm" data-re="${esc(t.id)}" type="button" data-w="1">恢复</button>
                    </div>
                  `;
                })
                .join("")
            : `<div class="empty-row">暂无已完成任务</div>`
        }
      </div>
    `;

    const allTasks = [...todayOpen, ...snap.other_tasks];
    container.querySelector("#addT")?.addEventListener("click", () => {
      ctx.openTaskEditor({ defaultQueue: { kind: "today" }, defaultImportant: true });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-ac]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void ctx.completeTaskWithConflict(btn.dataset.ac!, false);
      });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-ae]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tv = allTasks.find((x) => x.task.id === btn.dataset.ae);
        if (tv) ctx.openTaskEditor({ task: tv.task });
      });
    });
    container.querySelectorAll<HTMLButtonElement>("[data-re]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void ctx.reopenTaskWithConflict(btn.dataset.re!);
      });
    });
    return;
  }

  // Segment: repeat
  container.innerHTML = `
    <div style="display:flex; justify-content:flex-end;">
      <button class="btn-fill btn-fill--sm" id="addRep" type="button" data-w="1">${icon("plus", 14)}<span>新建重复任务</span></button>
    </div>
    <div class="card-list glass">
      ${
        snap.repeatings.length
          ? snap.repeatings
              .map(
                (r) => `
            <div class="set-row">
              <button class="task-body" data-rped="${esc(r.id)}" type="button">
                <div style="font-size:14px; font-weight:500;">${esc(r.title)}</div>
                <div class="sec-sub">${esc(fmtRepeatingRule(r.rule))} · ${r.is_important ? "上主页" : "进零碎待办"}</div>
              </button>
              <button class="sw ${r.enabled ? "is-on" : ""}" data-rp="${esc(r.id)}" type="button" data-w="1" aria-label="启停重复规则"></button>
            </div>
          `,
              )
              .join("")
          : `<div class="empty-row">暂无重复任务规则</div>`
      }
    </div>
  `;

  container.querySelector("#addRep")?.addEventListener("click", () => ctx.openRepeatingEditor());
  container.querySelectorAll<HTMLButtonElement>("[data-rped]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = snap.repeatings.find((x) => x.id === btn.dataset.rped);
      if (r) ctx.openRepeatingEditor(r);
    });
  });
  container.querySelectorAll<HTMLButtonElement>("[data-rp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = snap.repeatings.find((x) => x.id === btn.dataset.rp);
      if (!r) return;
      void ctx.runWrite(
        () => ctx.store.updateRepeating(r.id, { enabled: !r.enabled }),
        r.enabled ? "已停用重复规则" : "已启用重复规则",
      );
    });
  });
}
