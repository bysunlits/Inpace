use anyhow::Context;
use inpace_core::time;
use serde::{Deserialize, Serialize};
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Config {
    #[serde(default = "default_listen")]
    pub listen: SocketAddr,
    #[serde(default = "default_database")]
    pub database: PathBuf,
    #[serde(default = "default_timezone")]
    pub timezone: String,
    #[serde(default)]
    pub static_dir: Option<PathBuf>,
    #[serde(default)]
    pub cors_origins: Vec<String>,
    #[serde(default)]
    pub auth: AuthConfig,
    #[serde(default)]
    pub calendar: CalendarConfig,
    #[serde(default)]
    pub backup: BackupConfig,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AuthConfig {
    /// Bearer token for API & mobile/desktop clients (can also be supplied via `INPACE_API_TOKEN`).
    #[serde(default)]
    pub token: Option<String>,
    /// HMAC secret for signing web session cookies (defaults to deriving from `token` if unset).
    #[serde(default)]
    pub cookie_secret: Option<String>,
    /// Set `Secure` attribute on session cookies (should be true behind HTTPS reverse proxy like Caddy).
    #[serde(default = "default_true")]
    pub secure_cookie: bool,
    /// Session cookie TTL in seconds (default 30 days).
    #[serde(default = "default_cookie_ttl_secs")]
    pub cookie_ttl_secs: u64,
    /// Explicitly allow unauthenticated access (only intended for local dev/testing).
    #[serde(default)]
    pub allow_unauthenticated: bool,
}

impl Default for AuthConfig {
    fn default() -> Self {
        Self {
            token: None,
            cookie_secret: None,
            secure_cookie: true,
            cookie_ttl_secs: default_cookie_ttl_secs(),
            allow_unauthenticated: false,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct CalendarConfig {
    #[serde(default)]
    pub aumn_cal: AumnCalConfig,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AumnCalConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_aumn_cal_url")]
    pub base_url: String,
    /// Bearer token for `aumn-cal` (can also be supplied via `INPACE_AUMN_CAL_TOKEN`).
    /// Should be the `human` token so completion writeback succeeds.
    #[serde(default)]
    pub token: Option<String>,
    /// Periodic fallback sync interval in seconds (in addition to SSE `/v1/sync/stream`).
    #[serde(default = "default_poll_fallback_secs")]
    pub poll_fallback_secs: u64,
}

impl Default for AumnCalConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: default_aumn_cal_url(),
            token: None,
            poll_fallback_secs: default_poll_fallback_secs(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackupConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_backup_dir")]
    pub dir: PathBuf,
    #[serde(default = "default_backup_interval_hours")]
    pub interval_hours: u64,
    #[serde(default = "default_backup_retain")]
    pub retain: usize,
}

impl Default for BackupConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            dir: default_backup_dir(),
            interval_hours: default_backup_interval_hours(),
            retain: default_backup_retain(),
        }
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            listen: default_listen(),
            database: default_database(),
            timezone: default_timezone(),
            static_dir: None,
            cors_origins: Vec::new(),
            auth: AuthConfig::default(),
            calendar: CalendarConfig::default(),
            backup: BackupConfig::default(),
        }
    }
}

impl Config {
    pub fn load(path: Option<&Path>) -> anyhow::Result<Self> {
        let mut cfg = if let Some(path) = path {
            let content = std::fs::read_to_string(path)
                .with_context(|| format!("read config file {}", path.display()))?;
            toml::from_str::<Config>(&content)
                .with_context(|| format!("parse config file {}", path.display()))?
        } else {
            Config::default()
        };
        cfg.apply_env_overrides()?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn apply_env_overrides(&mut self) -> anyhow::Result<()> {
        if let Ok(listen) = std::env::var("INPACE_LISTEN")
            && !listen.is_empty()
        {
            self.listen = listen.parse().context("parse INPACE_LISTEN")?;
        }
        if let Ok(db) = std::env::var("INPACE_DATABASE")
            && !db.is_empty()
        {
            self.database = PathBuf::from(db);
        }
        if let Ok(tz) = std::env::var("INPACE_TIMEZONE")
            && !tz.is_empty()
        {
            self.timezone = tz;
        }
        if let Ok(dir) = std::env::var("INPACE_STATIC_DIR")
            && !dir.is_empty()
        {
            self.static_dir = Some(PathBuf::from(dir));
        }
        if let Ok(token) = std::env::var("INPACE_API_TOKEN")
            && !token.is_empty()
        {
            self.auth.token = Some(token);
        }
        if let Ok(secret) = std::env::var("INPACE_COOKIE_SECRET")
            && !secret.is_empty()
        {
            self.auth.cookie_secret = Some(secret);
        }
        if let Ok(url) = std::env::var("INPACE_AUMN_CAL_URL")
            && !url.is_empty()
        {
            self.calendar.aumn_cal.base_url = url;
        }
        if let Ok(token) = std::env::var("INPACE_AUMN_CAL_TOKEN")
            && !token.is_empty()
        {
            self.calendar.aumn_cal.token = Some(token);
        }
        Ok(())
    }

    pub fn validate(&self) -> anyhow::Result<()> {
        time::parse_timezone(&self.timezone)?;
        if !self.auth.allow_unauthenticated && self.auth.token.is_none() {
            anyhow::bail!(
                "auth.token (or INPACE_API_TOKEN) must be set unless auth.allow_unauthenticated = true"
            );
        }
        if let Some(token) = &self.auth.token {
            anyhow::ensure!(
                !token.trim().is_empty(),
                "auth.token must not be blank"
            );
        }
        if self.calendar.aumn_cal.enabled {
            anyhow::ensure!(
                !self.calendar.aumn_cal.base_url.trim().is_empty(),
                "calendar.aumn_cal.base_url must be set when calendar sync is enabled"
            );
            anyhow::ensure!(
                self.calendar.aumn_cal.token.as_deref().is_some_and(|t| !t.trim().is_empty()),
                "calendar.aumn_cal.token (or INPACE_AUMN_CAL_TOKEN) must be set when calendar sync is enabled"
            );
        }
        Ok(())
    }
}

fn default_listen() -> SocketAddr {
    "127.0.0.1:18090".parse().expect("valid default socket addr")
}

fn default_database() -> PathBuf {
    PathBuf::from("inpace.db")
}

fn default_timezone() -> String {
    "UTC".to_owned()
}

fn default_aumn_cal_url() -> String {
    "http://127.0.0.1:18082".to_owned()
}

fn default_poll_fallback_secs() -> u64 {
    300
}

fn default_backup_dir() -> PathBuf {
    PathBuf::from("backups")
}

fn default_backup_interval_hours() -> u64 {
    24
}

fn default_backup_retain() -> usize {
    14
}

fn default_cookie_ttl_secs() -> u64 {
    30 * 86_400
}

fn default_true() -> bool {
    true
}
