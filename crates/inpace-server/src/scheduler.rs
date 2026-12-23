use crate::{
    config::BackupConfig,
    db::{self, Db},
    error::Result,
    store::{checklists, repeatings, settings, tasks},
};
use anyhow::Context;
use inpace_core::time;
use jiff::Timestamp;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::watch;

const MAX_CATCHUP_DAYS: usize = 31;

#[derive(Clone, Debug, Default, Serialize)]
pub struct RolloverOutcome {
    pub rolled_over: bool,
    pub logical_date: String,
    pub checklists_reset: usize,
    pub tasks_promoted: usize,
    pub repeatings_materialized: usize,
}

/// Checks whether the logical day has advanced past `system.last_rollover_date`.
/// When it has:
/// 1. Resets items on checklists with `reset_at_day_start = true`.
/// 2. Promotes open local `TOMORROW` tasks into `TODAY`.
/// 3. Materializes due `Repeating` definitions into `TODAY` (preserving `is_important`).
pub fn run_day_rollover_if_needed(db: &Db, now_ms: i64) -> Result<RolloverOutcome> {
    let (_, _, _, outcome) = db.write_if_changed("day_rollover", |tx, tx_now_ms| {
        let effective_now = now_ms.max(0);
        let cfg = settings::load_settings(tx)?;
        let tz = time::parse_timezone(&cfg.timezone)?;
        let today = time::logical_date(effective_now, &tz, cfg.day_start_offset_seconds)?;
        let today_str = today.to_string();

        let last_str = settings::get_last_rollover_date(tx)?;
        match last_str {
            None => {
                // First run: materialize repeatings due today without resetting existing checklists.
                let materialized = repeatings::materialize_for_date(tx, today, tx_now_ms)?;
                settings::set_last_rollover_date(tx, &today_str, tx_now_ms)?;
                Ok((
                    materialized > 0,
                    RolloverOutcome {
                        rolled_over: true,
                        logical_date: today_str,
                        checklists_reset: 0,
                        tasks_promoted: 0,
                        repeatings_materialized: materialized,
                    },
                ))
            }
            Some(prev) if prev == today_str => Ok((
                false,
                RolloverOutcome {
                    rolled_over: false,
                    logical_date: today_str,
                    ..Default::default()
                },
            )),
            Some(prev) => {
                let prev_date = time::parse_date(&prev).unwrap_or(today);
                if today <= prev_date {
                    // Clock or day_start_offset moved backward; keep monotonic last_rollover_date.
                    return Ok((
                        false,
                        RolloverOutcome {
                            rolled_over: false,
                            logical_date: today_str,
                            ..Default::default()
                        },
                    ));
                }

                let checklists_reset = checklists::reset_daily_checklists(tx, tx_now_ms)?;
                let tasks_promoted = tasks::promote_tomorrow_to_today(tx, tx_now_ms)?;

                let mut crossed = time::dates_between_exclusive_start(prev_date, today)?;
                if crossed.len() > MAX_CATCHUP_DAYS {
                    crossed = crossed.split_off(crossed.len() - MAX_CATCHUP_DAYS);
                }
                let mut repeatings_materialized = 0usize;
                for d in crossed {
                    repeatings_materialized += repeatings::materialize_for_date(tx, d, tx_now_ms)?;
                }

                settings::set_last_rollover_date(tx, &today_str, tx_now_ms)?;
                Ok((
                    true,
                    RolloverOutcome {
                        rolled_over: true,
                        logical_date: today_str,
                        checklists_reset,
                        tasks_promoted,
                        repeatings_materialized,
                    },
                ))
            }
        }
    })?;
    Ok(outcome)
}

/// Writes an atomic JSON backup of the entire SQLite database to `dir` and prunes old files beyond `retain`.
pub fn write_json_backup(db: &Db, dir: &Path, retain: usize) -> anyhow::Result<PathBuf> {
    std::fs::create_dir_all(dir)
        .with_context(|| format!("create backup dir {}", dir.display()))?;
    let payload = db.export_backup_json()?;
    let bytes = serde_json::to_vec_pretty(&payload)?;

    let ts = Timestamp::from_millisecond(db::now_ms())
        .unwrap_or_else(|_| Timestamp::now())
        .strftime("%Y%m%d-%H%M%S")
        .to_string();
    let filename = format!("inpace-backup-{ts}.json");
    let final_path = dir.join(&filename);
    let tmp_path = dir.join(format!(".{filename}.tmp"));

    std::fs::write(&tmp_path, &bytes)
        .with_context(|| format!("write temp backup {}", tmp_path.display()))?;
    std::fs::rename(&tmp_path, &final_path)
        .with_context(|| format!("commit backup {}", final_path.display()))?;

    if retain > 0 {
        prune_old_backups(dir, retain)?;
    }
    Ok(final_path)
}

fn prune_old_backups(dir: &Path, retain: usize) -> anyhow::Result<()> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("inpace-backup-") && n.ends_with(".json"))
        })
        .collect();
    files.sort();
    if files.len() > retain {
        let remove_count = files.len() - retain;
        for old in &files[..remove_count] {
            let _ = std::fs::remove_file(old);
        }
    }
    Ok(())
}

/// Spawns background tokio tasks for logical day rollover (checked every 30s) and periodic JSON backups.
pub fn spawn(
    db: Db,
    backup_cfg: BackupConfig,
    mut stop: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        // Run initial rollover check immediately on startup.
        if let Err(err) = db
            .run(|d| run_day_rollover_if_needed(d, db::now_ms()))
            .await
        {
            tracing::error!(%err, "initial logical day rollover check failed");
        }

        let mut rollover_tick = tokio::time::interval(Duration::from_secs(30));
        rollover_tick.tick().await;

        let backup_secs = backup_cfg.interval_hours.max(1) * 3600;
        let mut backup_tick = tokio::time::interval(Duration::from_secs(backup_secs));
        backup_tick.tick().await;

        loop {
            tokio::select! {
                _ = stop.changed() => {
                    if *stop.borrow() {
                        break;
                    }
                }
                _ = rollover_tick.tick() => {
                    match db.run(|d| run_day_rollover_if_needed(d, db::now_ms())).await {
                        Ok(outcome) if outcome.rolled_over => {
                            tracing::info!(
                                date = %outcome.logical_date,
                                checklists_reset = outcome.checklists_reset,
                                tasks_promoted = outcome.tasks_promoted,
                                repeatings_materialized = outcome.repeatings_materialized,
                                "logical day rollover completed"
                            );
                        }
                        Ok(_) => {}
                        Err(err) => {
                            tracing::error!(%err, "logical day rollover tick failed");
                        }
                    }
                }
                _ = backup_tick.tick(), if backup_cfg.enabled => {
                    let dir = backup_cfg.dir.clone();
                    let retain = backup_cfg.retain;
                    let res = db.run(move |d| {
                        write_json_backup(d, &dir, retain).map_err(crate::error::Error::Internal)
                    }).await;
                    match res {
                        Ok(path) => tracing::info!(path = %path.display(), "periodic JSON backup written"),
                        Err(err) => tracing::error!(%err, "periodic JSON backup failed"),
                    }
                }
            }
        }
    })
}
