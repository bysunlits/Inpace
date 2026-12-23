-- Inpace initial schema (0001)
-- Enforces server-authoritative continuous 24/7 timeflow and relational integrity.

CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT OR IGNORE INTO meta (key, value) VALUES ('state_version', '1');
INSERT OR IGNORE INTO meta (key, value) VALUES ('last_change_ms', '0');

CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shortcuts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    uri TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    on_home INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS checklists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',
    reset_at_day_start INTEGER NOT NULL DEFAULT 0,
    on_home INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS checklist_items (
    id TEXT PRIMARY KEY,
    checklist_id TEXT NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    sub_checklist_id TEXT REFERENCES checklists(id) ON DELETE SET NULL,
    shortcut_id TEXT REFERENCES shortcuts(id) ON DELETE SET NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_checklist_items_parent
    ON checklist_items (checklist_id, sort_order, id);

CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES goals(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    home_sort INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    goal_type_json TEXT,
    timer_type_json TEXT NOT NULL,
    period_json TEXT NOT NULL,
    pomodoro_secs INTEGER,
    timer_hints_json TEXT NOT NULL DEFAULT '[]',
    keep_screen_on INTEGER NOT NULL DEFAULT 0,
    checklist_id TEXT REFERENCES checklists(id) ON DELETE SET NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_goals_sort
    ON goals (hidden, home_sort, created_at_ms, id);

CREATE TABLE IF NOT EXISTS goal_manual_overrides (
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    period_key TEXT NOT NULL,
    completed INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (goal_id, period_key)
);

CREATE TABLE IF NOT EXISTS repeatings (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    is_important INTEGER NOT NULL DEFAULT 0,
    rule_json TEXT NOT NULL,
    shortcut_id TEXT REFERENCES shortcuts(id) ON DELETE SET NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_materialized_date TEXT,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    source_kind TEXT NOT NULL,
    source_provider TEXT,
    source_item_kind TEXT,
    remote_id TEXT,
    remote_version INTEGER,
    source_json TEXT NOT NULL,
    is_important INTEGER NOT NULL DEFAULT 0,
    importance_override INTEGER,
    start_at_ms INTEGER,
    end_at_ms INTEGER,
    due_date TEXT,
    due_at_ms INTEGER,
    all_day INTEGER NOT NULL DEFAULT 0,
    queue_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    paused_snapshot_json TEXT,
    shortcut_id TEXT REFERENCES shortcuts(id) ON DELETE SET NULL,
    repeating_id TEXT REFERENCES repeatings(id) ON DELETE SET NULL,
    occurrence_date TEXT,
    completed_at_ms INTEGER,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_remote
    ON tasks (source_provider, source_item_kind, remote_id)
    WHERE remote_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_repeating_occurrence
    ON tasks (repeating_id, occurrence_date)
    WHERE repeating_id IS NOT NULL AND occurrence_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_status_importance
    ON tasks (status, is_important, created_at_ms, id);

CREATE TABLE IF NOT EXISTS calendar_markers (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    title TEXT NOT NULL,
    start_at_ms INTEGER,
    end_at_ms INTEGER,
    start_date TEXT,
    end_date TEXT,
    all_day INTEGER NOT NULL DEFAULT 0,
    category TEXT NOT NULL DEFAULT 'general',
    updated_at_ms INTEGER NOT NULL,
    UNIQUE (provider, remote_id)
);

CREATE TABLE IF NOT EXISTS note_folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',
    on_home INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    folder_id TEXT REFERENCES note_folders(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_folder
    ON notes (folder_id, pinned DESC, sort_order, updated_at_ms DESC);

-- Single global 24/7 continuous timeflow cutpoints.
-- NEVER stores end_time: each cutpoint's end time is derived from the next cutpoint's time_ms.
CREATE TABLE IF NOT EXISTS intervals (
    id TEXT PRIMARY KEY,
    time_ms INTEGER NOT NULL UNIQUE,
    target_kind TEXT NOT NULL,
    target_id TEXT,
    target_json TEXT NOT NULL,
    timer_state_json TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_intervals_time_ms
    ON intervals (time_ms DESC);

CREATE INDEX IF NOT EXISTS idx_intervals_target
    ON intervals (target_kind, target_id, time_ms DESC);
