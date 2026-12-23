use clap::{Parser, Subcommand};
use inpace_server::{config::Config, db::Db, scheduler, server};
use std::path::PathBuf;
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "inpace-server", version, about = "Inpace authoritative timeflow server")]
struct Cli {
    /// Path to TOML configuration file.
    #[arg(short, long, env = "INPACE_CONFIG")]
    config: Option<PathBuf>,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Start the HTTP/SSE web service and background workers (default).
    Serve,
    /// Export a JSON backup file of the SQLite database.
    Backup {
        /// Output directory for JSON backups (defaults to config.backup.dir).
        #[arg(short, long)]
        out_dir: Option<PathBuf>,
    },
    /// Validate configuration and exit.
    CheckConfig,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    let cfg = Config::load(cli.config.as_deref())?;

    match cli.command.unwrap_or(Command::Serve) {
        Command::Serve => server::serve(cfg).await,
        Command::Backup { out_dir } => {
            let db = Db::open(&cfg.database, &cfg.timezone)?;
            let dir = out_dir.unwrap_or(cfg.backup.dir);
            let path = scheduler::write_json_backup(&db, &dir, cfg.backup.retain)?;
            println!("{}", path.display());
            Ok(())
        }
        Command::CheckConfig => {
            println!("config ok (listen={}, db={})", cfg.listen, cfg.database.display());
            Ok(())
        }
    }
}
