-- Inpace 0002 migration: manual counter adjustments & built-in container daily overrides.

CREATE TABLE IF NOT EXISTS goal_counter_adjustments (
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    period_key TEXT NOT NULL,
    delta INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (goal_id, period_key)
);

CREATE TABLE IF NOT EXISTS builtin_overrides (
    target_kind TEXT NOT NULL,
    period_key TEXT NOT NULL,
    completed INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (target_kind, period_key)
);
