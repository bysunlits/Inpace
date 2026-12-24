import type {
  ConfirmOptions,
  DatePickerOptions,
  SelectOption,
  SelectPickerOptions,
  TimePickerOptions,
  UiContext,
} from "./context";
import { addDaysIso, esc, fmtLogicalDateCn } from "./format";
import { icon } from "./icons";

export function formatIsoDateDisplay(iso: string | null, placeholder = "未设置日期"): string {
  if (!iso) return placeholder;
  return `${iso} · ${fmtLogicalDateCn(iso).split(" · ")[1] ?? ""}`.replace(/ · $/, "");
}

export function renderGlassSelectButton(opts: {
  id: string;
  options: SelectOption[];
  value: string;
  inline?: boolean;
  dataWrite?: boolean;
  ariaLabel?: string;
}): string {
  const current = opts.options.find((o) => o.value === opts.value) ?? opts.options[0];
  const label = current ? current.label : "请选择";
  const classes = ["sel-btn", opts.inline ? "sel-btn--inline" : ""].filter(Boolean).join(" ");
  return `
    <button
      type="button"
      class="${classes}"
      id="${esc(opts.id)}"
      ${opts.dataWrite ? `data-w="1"` : ""}
      ${opts.ariaLabel ? `aria-label="${esc(opts.ariaLabel)}"` : ""}
    >
      <span class="sel-btn-val">${esc(label)}</span>
      <span class="sel-btn-icon">${icon("chevronDown", 15)}</span>
    </button>
  `;
}

export function renderGlassDateButton(opts: {
  id: string;
  clearId?: string;
  value: string | null;
  placeholder?: string;
  allowClear?: boolean;
}): string {
  const placeholder = opts.placeholder ?? "选择日期（可选）";
  const display = formatIsoDateDisplay(opts.value, placeholder);
  return `
    <div class="sel-btn-wrap">
      <button
        type="button"
        class="sel-btn sel-btn--mono ${opts.value ? "" : "is-placeholder"}"
        id="${esc(opts.id)}"
        style="flex:1;"
      >
        <span class="sel-btn-val">${esc(display)}</span>
        <span class="sel-btn-icon">${icon("calendar", 15)}</span>
      </button>
      ${
        opts.allowClear && opts.clearId
          ? `<button
              type="button"
              class="sel-clear-btn"
              id="${esc(opts.clearId)}"
              aria-label="清除日期"
              style="display:${opts.value ? "inline-flex" : "none"};"
            >${icon("x", 15)}</button>`
          : ""
      }
    </div>
  `;
}

export function renderGlassTimeButton(opts: { id: string; value: string }): string {
  return `
    <button type="button" class="sel-btn sel-btn--mono" id="${esc(opts.id)}">
      <span class="sel-btn-val">${esc(opts.value)}</span>
      <span class="sel-btn-icon">${icon("clock", 15)}</span>
    </button>
  `;
}

export function updateGlassSelectButton(
  btn: HTMLButtonElement | null,
  options: SelectOption[],
  value: string,
): void {
  if (!btn) return;
  const current = options.find((o) => o.value === value) ?? options[0];
  const valEl = btn.querySelector(".sel-btn-val");
  if (valEl) {
    valEl.textContent = current ? current.label : "请选择";
  }
}

export function updateGlassDateButton(
  btn: HTMLButtonElement | null,
  clearBtn: HTMLButtonElement | null,
  value: string | null,
  placeholder = "选择日期（可选）",
): void {
  if (btn) {
    const valEl = btn.querySelector(".sel-btn-val");
    if (valEl) {
      valEl.textContent = formatIsoDateDisplay(value, placeholder);
    }
    btn.classList.toggle("is-placeholder", !value);
  }
  if (clearBtn) {
    clearBtn.style.display = value ? "inline-flex" : "none";
  }
}

export function updateGlassTimeButton(btn: HTMLButtonElement | null, hhmm: string): void {
  if (!btn) return;
  const valEl = btn.querySelector(".sel-btn-val");
  if (valEl) {
    valEl.textContent = hhmm;
  }
}

/**
 * Stacked Liquid-Glass Select Picker Sheet replacing Android native `<select>` AlertDialogs.
 */
export function openSelectPickerSheet(ctx: UiContext, opts: SelectPickerOptions): void {
  ctx.openSheet(
    opts.title,
    `
      <div class="picker-list">
        ${opts.options
          .map((opt, idx) => {
            const selected = opt.value === opts.value;
            return `
              <button
                type="button"
                class="picker-opt ${selected ? "is-selected" : ""}"
                data-pick-idx="${idx}"
                role="option"
                aria-selected="${selected ? "true" : "false"}"
              >
                <span class="picker-opt-main">
                  <span class="picker-opt-label">${esc(opt.label)}</span>
                  ${opt.sub ? `<span class="picker-opt-sub">${esc(opt.sub)}</span>` : ""}
                </span>
                <span class="picker-check">${selected ? icon("check", 13, 2.4) : ""}</span>
              </button>
            `;
          })
          .join("")}
      </div>
    `,
    (body) => {
      body.querySelectorAll<HTMLButtonElement>("[data-pick-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.dataset.pickIdx);
          const picked = opts.options[idx];
          if (!picked) return;
          ctx.closeSheet();
          opts.onSelect(picked.value);
        });
      });
      requestAnimationFrame(() => {
        body.querySelector<HTMLElement>(".picker-opt.is-selected")?.scrollIntoView({
          block: "nearest",
        });
      });
    },
    { stack: true },
  );
}

/**
 * Stacked Liquid-Glass Calendar Date Picker Sheet replacing Android native `<input type="date">`.
 */
export function openDatePickerSheet(ctx: UiContext, opts: DatePickerOptions): void {
  const initialIso = opts.value || opts.todayIso;
  const [initY, initM] = initialIso.split("-").map(Number);
  let viewYear = initY || new Date().getFullYear();
  let viewMonth = initM || new Date().getMonth() + 1;
  const selectedIso = opts.value;

  const renderBody = (container: HTMLElement) => {
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
    const firstWeekday = new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay();

    let cells = "";
    for (let i = 0; i < firstWeekday; i++) {
      cells += `<div class="cal-cell is-blank"></div>`;
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${viewYear}-${String(viewMonth).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const selCls = iso === selectedIso ? "is-sel" : "";
      const todayCls = iso === opts.todayIso ? "is-today" : "";
      cells += `<button type="button" class="cal-cell ${selCls} ${todayCls}" data-dp-iso="${iso}"><span>${d}</span></button>`;
    }

    const tomorrowIso = addDaysIso(opts.todayIso, 1);
    const nextWeekIso = addDaysIso(opts.todayIso, 7);

    container.innerHTML = `
      <div class="dp-quick">
        <button type="button" class="chip-btn ${selectedIso === opts.todayIso ? "is-on" : ""}" data-dp-iso="${esc(opts.todayIso)}">今天</button>
        <button type="button" class="chip-btn ${selectedIso === tomorrowIso ? "is-on" : ""}" data-dp-iso="${esc(tomorrowIso)}">明天</button>
        <button type="button" class="chip-btn ${selectedIso === nextWeekIso ? "is-on" : ""}" data-dp-iso="${esc(nextWeekIso)}">7 天后</button>
        ${
          opts.allowClear
            ? `<button type="button" class="chip-btn chip-btn--danger" id="dpClear">清除日期</button>`
            : ""
        }
      </div>

      <div class="dp-nav">
        <button type="button" class="chip-btn chip-btn--sm" id="dpPrev" aria-label="上个月">${icon("chevronLeft", 15)}</button>
        <span class="dp-month">${viewYear} 年 ${viewMonth} 月</span>
        <button type="button" class="chip-btn chip-btn--sm" id="dpNext" aria-label="下个月">${icon("chevronRight", 15)}</button>
      </div>

      <div class="cal-wk"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
      <div class="cal-days">${cells}</div>
    `;

    container.querySelector("#dpPrev")?.addEventListener("click", () => {
      if (viewMonth === 1) {
        viewYear -= 1;
        viewMonth = 12;
      } else {
        viewMonth -= 1;
      }
      renderBody(container);
    });

    container.querySelector("#dpNext")?.addEventListener("click", () => {
      if (viewMonth === 12) {
        viewYear += 1;
        viewMonth = 1;
      } else {
        viewMonth += 1;
      }
      renderBody(container);
    });

    container.querySelector("#dpClear")?.addEventListener("click", () => {
      ctx.closeSheet();
      opts.onSelect(null);
    });

    container.querySelectorAll<HTMLButtonElement>("[data-dp-iso]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const iso = btn.dataset.dpIso!;
        ctx.closeSheet();
        opts.onSelect(iso);
      });
    });
  };

  ctx.openSheet(
    opts.title,
    `<div id="dpRoot"></div>`,
    (body) => {
      const root = body.querySelector<HTMLElement>("#dpRoot");
      if (root) renderBody(root);
    },
    { stack: true },
  );
}

/**
 * Stacked Liquid-Glass Time Picker Sheet replacing Android native `<input type="time">`.
 */
export function openTimePickerSheet(ctx: UiContext, opts: TimePickerOptions): void {
  const [rawH, rawM] = (opts.value || "22:00").split(":").map(Number);
  let hour = Number.isFinite(rawH) ? Math.min(23, Math.max(0, rawH)) : 22;
  let minute = Number.isFinite(rawM) ? Math.min(59, Math.max(0, rawM)) : 0;

  const fmt = () => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  const presets = ["09:00", "12:00", "18:00", "21:00", "22:00", "23:00"];
  const minuteSteps = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

  const syncUi = (body: HTMLElement) => {
    const val = fmt();
    const digitsEl = body.querySelector("#tpDigits");
    if (digitsEl) digitsEl.textContent = val;

    body.querySelectorAll<HTMLButtonElement>("[data-tp-preset]").forEach((b) => {
      b.classList.toggle("is-on", b.dataset.tpPreset === val);
    });
    body.querySelectorAll<HTMLButtonElement>("[data-tp-h]").forEach((b) => {
      b.classList.toggle("is-sel", Number(b.dataset.tpH) === hour);
    });
    body.querySelectorAll<HTMLButtonElement>("[data-tp-m]").forEach((b) => {
      b.classList.toggle("is-sel", Number(b.dataset.tpM) === minute);
    });
  };

  ctx.openSheet(
    opts.title,
    `
      <div class="tp-display">
        <span class="tp-digits" id="tpDigits">${esc(fmt())}</span>
        <div style="display:flex; gap:6px;">
          <button type="button" class="chip-btn chip-btn--sm" id="tpMinMinus">-1分</button>
          <button type="button" class="chip-btn chip-btn--sm" id="tpMinPlus">+1分</button>
        </div>
      </div>

      <div class="tp-presets">
        ${presets
          .map(
            (p) =>
              `<button type="button" class="chip-btn chip-btn--sm ${p === fmt() ? "is-on" : ""}" data-tp-preset="${p}">${p}</button>`,
          )
          .join("")}
      </div>

      <div class="tp-cols">
        <div class="tp-col-box">
          <div class="tp-col-head">小时 (00–23)</div>
          <div class="tp-col-grid">
            ${Array.from({ length: 24 }, (_, h) => {
              const s = String(h).padStart(2, "0");
              return `<button type="button" class="tp-cell ${h === hour ? "is-sel" : ""}" data-tp-h="${h}">${s}</button>`;
            }).join("")}
          </div>
        </div>
        <div class="tp-col-box">
          <div class="tp-col-head">分钟 (5 分步进)</div>
          <div class="tp-col-grid">
            ${minuteSteps
              .map((m) => {
                const s = String(m).padStart(2, "0");
                return `<button type="button" class="tp-cell ${m === minute ? "is-sel" : ""}" data-tp-m="${m}">${s}</button>`;
              })
              .join("")}
          </div>
        </div>
      </div>

      <button type="button" class="btn-fill" id="tpConfirm" style="width:100%;">确认时刻</button>
    `,
    (body) => {
      body.querySelectorAll<HTMLButtonElement>("[data-tp-preset]").forEach((b) => {
        b.addEventListener("click", () => {
          const [ph, pm] = b.dataset.tpPreset!.split(":").map(Number);
          hour = ph;
          minute = pm;
          syncUi(body);
        });
      });

      body.querySelectorAll<HTMLButtonElement>("[data-tp-h]").forEach((b) => {
        b.addEventListener("click", () => {
          hour = Number(b.dataset.tpH);
          syncUi(body);
        });
      });

      body.querySelectorAll<HTMLButtonElement>("[data-tp-m]").forEach((b) => {
        b.addEventListener("click", () => {
          minute = Number(b.dataset.tpM);
          syncUi(body);
        });
      });

      body.querySelector("#tpMinMinus")?.addEventListener("click", () => {
        minute = (minute + 59) % 60;
        syncUi(body);
      });

      body.querySelector("#tpMinPlus")?.addEventListener("click", () => {
        minute = (minute + 1) % 60;
        syncUi(body);
      });

      body.querySelector("#tpConfirm")?.addEventListener("click", () => {
        const picked = fmt();
        ctx.closeSheet();
        opts.onSelect(picked);
      });

      requestAnimationFrame(() => {
        body.querySelector<HTMLElement>("[data-tp-h].is-sel")?.scrollIntoView({ block: "nearest" });
      });
    },
    { stack: true },
  );
}

/**
 * Stacked Liquid-Glass confirmation sheet protecting all destructive DELETE actions.
 */
export function openConfirmSheet(ctx: UiContext, opts: ConfirmOptions): void {
  ctx.openSheet(
    opts.title,
    `
      <div class="confirm-box">
        <div class="confirm-note">${esc(opts.message)}</div>
        <div class="confirm-actions">
          <button type="button" class="btn-glass" id="cfmCancel" style="flex:1;">${esc(opts.cancelLabel ?? "取消")}</button>
          <button type="button" class="btn-fill btn-fill--danger" id="cfmGo" style="flex:1.2;">
            ${icon("trash", 15)}
            <span>${esc(opts.confirmLabel ?? "确认删除")}</span>
          </button>
        </div>
      </div>
    `,
    (body) => {
      body.querySelector("#cfmCancel")?.addEventListener("click", () => ctx.closeSheet());
      const goBtn = body.querySelector<HTMLButtonElement>("#cfmGo");
      goBtn?.addEventListener("click", async () => {
        goBtn.disabled = true;
        ctx.closeSheet();
        await opts.onConfirm();
      });
    },
    { stack: true },
  );
}
