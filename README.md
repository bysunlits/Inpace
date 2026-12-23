# Inpace

Server-authoritative 24/7 continuous timeflow tracker with peer-level `Goal` and `Task` entities, automatic calendar routing (`Home` vs `SmallTasks`), real-time SSE fan-out, and an Android Tauri v2 thin client shell.

> **Current milestone:** Core domain model, SQLite persistence & numbered migrations, Axum REST + SSE web service, `aumn-cal` sync & optimistic-locking writeback, headless TypeScript thin-client SDK, and Android Tauri v2 shell. UI/UX is intentionally deferred to the next milestone.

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
│       ├── src/                # Headless thin-client TypeScript SDK (online-only REST, Bearer SSE, skew-adjusted clock, store)
│       ├── tests/              # Vitest unit tests
│       └── src-tauri/          # Android-focused Tauri v2 shell + notification plugin
├── config/
│   └── inpace.example.toml     # Server configuration template
└── deploy/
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

## Running the Server

```bash
# Development (explicitly unauthenticated on loopback only)
INPACE_LISTEN=127.0.0.1:18090 \
INPACE_DATABASE=./inpace.db \
INPACE_TIMEZONE=Asia/Shanghai \
INPACE_API_TOKEN=dev-secret-token \
cargo run -p inpace-server -- serve
```

Or with a config file:

```bash
cp config/inpace.example.toml inpace.toml
INPACE_API_TOKEN=your-strong-token \
INPACE_AUMN_CAL_TOKEN=your-aumn-cal-human-token \
cargo run -p inpace-server -- --config inpace.toml serve
```

CLI subcommands:
- `inpace-server serve` — starts the HTTP/SSE web service, `aumn-cal` sync worker (when enabled), logical day rollover worker, and periodic JSON backups.
- `inpace-server backup [--out-dir <dir>]` — writes a timestamped JSON snapshot of all tables.
- `inpace-server check-config` — validates TOML + environment configuration.

---

## Key HTTP & SSE Endpoints

| Area | Endpoints |
| :--- | :--- |
| Service & Health | `GET /`, `GET /healthz` |
| Auth | `POST /auth/login`, `GET /auth/session`, `POST /auth/logout` (Bearer token & HMAC HttpOnly cookie) |
| Live State & SSE | `GET /v1/snapshot`, `GET /v1/stream` (`Last-Event-ID` / `?since_version=`) |
| Timeflow | `GET /v1/intervals/active`, `POST /v1/intervals/switch`, `POST /v1/intervals/break`, `POST /v1/intervals/resume`, `PATCH /v1/intervals/{id}`, `GET /v1/timeline`, `GET /v1/stats` |
| Goals | `GET/POST /v1/goals`, `PATCH/DELETE /v1/goals/{id}`, `POST /v1/goals/{id}/override` |
| Tasks | `GET/POST /v1/tasks`, `GET/PATCH/DELETE /v1/tasks/{id}`, `POST /v1/tasks/{id}/complete`, `POST /v1/tasks/{id}/reopen`, `POST /v1/tasks/{id}/dismiss` |
| `aumn-cal` Sync | `GET /v1/calendar/status`, `POST /v1/calendar/sync`, `GET /v1/calendar/markers` |
| Auxiliary | `/v1/checklists`, `/v1/checklist-items/{id}`, `/v1/repeatings`, `/v1/shortcuts`, `/v1/note-folders`, `/v1/notes`, `/v1/settings`, `/v1/kv/{key}` |
| Admin | `POST /v1/admin/rollover`, `GET /v1/admin/backup` |

---

## Android Tauri v2 Client

`apps/client` currently ships the headless TypeScript SDK and Android Tauri v2 shell (no UX/UI yet).

```bash
cd apps/client
npm install
npm run typecheck
npm test
npm run build
```

To initialize and build the Android APK/AAB on a machine with Android SDK + NDK and Rust Android targets (`aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`):

```bash
cd apps/client
npm run tauri:android:init
npm run tauri:android:dev
# or release build:
npm run tauri:android:build
```

---

## Testing

```bash
# Rust domain & end-to-end server integration tests (including mock aumn-cal sync & 409 writeback)
cargo test --workspace

# Thin-client SDK unit tests & TypeScript build
cd apps/client && npm test && npm run build
```
