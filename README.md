# Inpace

Server-authoritative 24/7 continuous timeflow tracker with peer-level `Goal` and `Task` entities, automatic calendar routing (`Home` vs `SmallTasks`), real-time SSE fan-out, and an Android Tauri v2 thin client.

> **Current status:** `inpace-server` (REST + SSE + SQLite + `aumn-cal` sync/writeback + scheduler) and the **Android Tauri v2 client** (Forest-Emerald Liquid Glass UI) are ready for deployment and daily use. Standalone desktop/web UI is deferred for now.

---

## Repository Layout

```text
Inpace/
├── Cargo.toml                  # Rust workspace (inpace-core, inpace-server)
├── migrations/
│   └── 0001_init.sql           # Numbered SQLite schema migration
├── crates/
│   ├── inpace-core/            # Pure Rust domain models, timer/day-start rules, API DTOs
│   └── inpace-server/          # Axum REST + SSE web service, rusqlite store, aumn-cal adapter, auth & scheduler
├── apps/
│   └── client/
│       ├── public/             # Optimized pine foliage wallpaper (wallpaper.webp)
│       ├── src/                # Thin-client SDK (API, Bearer SSE, clock, store) + Forest-Emerald Android UI
│       ├── tests/              # Vitest unit tests
│       └── src-tauri/          # Android Tauri v2 shell (notification + opener plugins + icons)
├── config/
│   └── inpace.example.toml     # Server configuration template
└── deploy/
    ├── README.md               # Step-by-step VPS & Android build/deployment guide
    ├── Caddyfile               # HTTPS reverse proxy template (with SSE flush_interval -1)
    ├── inpace.service          # systemd unit template
    └── secrets.env.example     # Token environment variables template
```

---

## Core Invariants

1. **Single 24/7 Continuous Timeflow (`Interval`)**: Stores strictly monotonic cutpoints (`id`, `time_ms`, `target`, `timer_state`, `note`, `updated_by`) with no `end_time` column and no `IDLE`/`STOP`/`PAUSE` state. Bootstraps in `FreeTime`.
2. **Server-Authoritative, Online-Only**: All writes commit serially in SQLite `IMMEDIATE` transactions and advance `state_version`, then immediately broadcast `StreamEvent` over SSE (`GET /v1/stream`). Clients reject writes immediately when offline (no offline write queue or conflict merge).
3. **Built-in Containers**: `FreeTime` (always-completed fallback container + `Break` host) and `SmallTasks` (daily chores + non-important calendar tasks).
4. **Logical Day Boundary**: `day_start_offset_seconds` + IANA `timezone` govern daily/weekly goal windows, `StopwatchDaily`, checklist daily resets, `TOMORROW -> TODAY` promotion, and `Repeating` materialization.
5. **Independent Task Tracking & Importance Routing**:
   - `is_important = true` → Home button (`placement = "home"`), runs `IntervalTarget::Task(id)` with independent time tracking.
   - `is_important = false` → `SmallTasks` container (`placement = "small_tasks"`), time recorded under `IntervalTarget::SmallTasks`.

---

## Android Client Features (`apps/client`)

- **此刻（Home）**：实时时钟主卡（点击计时区一键进入/恢复休息、超时零点软转暖砂色继续正向累加、随时编辑切点备注、活动为 `SmallTasks` 时直接展开勾选零碎待办）、两列触感玻璃目标卡片（支持全部 6 种 `TimerType` 与 4 种 `GoalType`、手动覆盖完成态）、今日重点任务与 `零碎待办` 入口、只读节假日标记、主页快捷栏与极简 Zen 模式。
- **待办（Tasks）**：`零碎待办`（一键置顶上主页）、`全部任务`（今天 / 明天 / 将来 / 自定义文件夹 / 已完成恢复）、`重复任务`（4 种重复规则 CRUD 与启停开关）。
- **记录（Records）**：向上连续浏览的比例竖条时间轴（点击编辑历史备注、加载更早记录）、交互式月历（活动色点与跳转时间轴）、`今天 / 7天 / 30天` 分类统计（目标 / 独立任务 / 休息与空闲）。
- **更多（More）**：清单（含每日重置与嵌套子清单/快捷方式）、外部 URI 快捷方式（Android `tauri-plugin-opener`）、轻量笔记与目录、全部目标管理、服务器地址与 Bearer Token 连接配置、逻辑日与计时策略设置、`aumn-cal` 同步状态与 JSON 备份导出。

---

## Quick Start & Deployment

See [deploy/README.md](deploy/README.md) for full VPS deployment (`systemd` + Caddy HTTPS + `aumn-cal` sync) and Android APK build instructions.

### Local Development

```bash
# 1. Start inpace-server
INPACE_LISTEN=127.0.0.1:18090 \
INPACE_DATABASE=./inpace.db \
INPACE_TIMEZONE=Asia/Shanghai \
INPACE_API_TOKEN=dev-secret-token \
cargo run -p inpace-server -- serve

# 2. Run Android Tauri dev (on a machine with Android SDK/NDK)
cd apps/client
npm install
npm run tauri:android:init
npm run tauri:android:dev
```

---

## Testing

```bash
# Rust domain & end-to-end server integration tests (including mock aumn-cal sync & 409 writeback)
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Client SDK unit tests, TypeScript check & Vite build
cd apps/client && npm test && npm run build
```
