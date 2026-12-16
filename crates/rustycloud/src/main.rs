//! The `rustycloud` binary (contracts/cli-and-config.md).
#![forbid(unsafe_code)]

use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use clap::{Parser, Subcommand};
use rustycloud::AppState;
use rustycloud_core::config::{Config, LogFormat};
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "rustycloud", version, about = "A small self-hosted file cloud")]
struct Cli {
    #[arg(
        long,
        global = true,
        value_name = "FILE",
        help = "Configuration file (default: $RUSTYCLOUD_CONFIG, ./rustycloud.toml, /etc/rustycloud/rustycloud.toml)"
    )]
    config: Option<PathBuf>,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run the server (default)
    Serve,
    /// Write all account, app-password and trash metadata as JSON
    Export {
        /// Write to FILE instead of stdout
        #[arg(long, value_name = "FILE")]
        output: Option<PathBuf>,
        /// Include Argon2id password hashes (for migration). App-password hashes are never exported.
        #[arg(long)]
        include_credentials: bool,
    },
    /// Administrative recovery commands
    Admin {
        #[command(subcommand)]
        command: AdminCommand,
    },
    /// Ask the running server on this machine whether it is healthy (exit 0) or not (exit 1)
    Healthcheck,
    /// Print the first-run setup token
    SetupToken,
}

#[derive(Subcommand)]
enum AdminCommand {
    /// Set a new password for USERNAME and end their sessions
    ResetPassword {
        username: String,
        /// Read the new password as one line from stdin instead of prompting
        #[arg(long)]
        password_stdin: bool,
    },
}

/// Exit code 2: usage or configuration error. 1: runtime error.
enum Failure {
    Config(String),
    Runtime(String),
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    // Step 1: configuration.
    let config = match Config::load(cli.config.as_deref()) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("rustycloud: {e}");
            return ExitCode::from(2);
        }
    };
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("rustycloud: cannot start the async runtime: {e}");
            return ExitCode::from(1);
        }
    };
    let result = runtime.block_on(async move {
        match cli.command.unwrap_or(Command::Serve) {
            Command::Serve => serve(config).await,
            Command::Export {
                output,
                include_credentials,
            } => rustycloud::cli::export(&config, output.as_deref(), include_credentials)
                .await
                .map_err(Failure::Runtime),
            Command::Admin {
                command:
                    AdminCommand::ResetPassword {
                        username,
                        password_stdin,
                    },
            } => rustycloud::cli::reset_password(&config, &username, password_stdin)
                .await
                .map_err(Failure::Runtime),
            Command::Healthcheck => rustycloud::cli::healthcheck(&config)
                .await
                .map_err(Failure::Runtime),
            Command::SetupToken => rustycloud::cli::setup_token(&config).map_err(Failure::Runtime),
        }
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(Failure::Config(msg)) => {
            eprintln!("rustycloud: {msg}");
            ExitCode::from(2)
        }
        Err(Failure::Runtime(msg)) => {
            eprintln!("rustycloud: {msg}");
            ExitCode::from(1)
        }
    }
}

fn init_logging(config: &Config) -> Result<(), Failure> {
    let filter = EnvFilter::try_new(&config.log.level)
        .map_err(|e| Failure::Config(format!("invalid configuration: log.level: {e}")))?;
    let builder = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stdout);
    let installed = match config.log.format {
        LogFormat::Text => builder.try_init(),
        LogFormat::Json => builder.json().flatten_event(true).try_init(),
    };
    installed.map_err(|e| Failure::Runtime(format!("cannot initialize logging: {e}")))
}

async fn serve(config: Config) -> Result<(), Failure> {
    init_logging(&config)?;
    let listen = config.listen;
    // Steps 2–5.
    let state = AppState::prepare(config)
        .await
        .map_err(|e| Failure::Runtime(e.to_string()))?;
    let listener = tokio::net::TcpListener::bind(listen)
        .await
        .map_err(|e| Failure::Runtime(format!("cannot listen on {listen}: {e}")))?;
    tracing::info!(listen = %listen, version = env!("CARGO_PKG_VERSION"), "rustycloud is listening");
    let periodic = rustycloud::tasks::spawn_periodic(state.clone());

    // Step 6: serve until SIGINT/SIGTERM, then drain in-flight requests for up to 8 s, so a stop
    // completes within 10 s including runtime overhead (SC-007).
    let (stopping_tx, stopping_rx) = tokio::sync::oneshot::channel::<()>();
    let app = rustycloud::app(state).into_make_service_with_connect_info::<SocketAddr>();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        shutdown_signal().await;
        tracing::info!("shutting down, finishing in-flight requests");
        let _ = stopping_tx.send(());
    });
    let drain_deadline = async move {
        if stopping_rx.await.is_ok() {
            tokio::time::sleep(Duration::from_secs(8)).await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    tokio::select! {
        result = server.into_future() => {
            result.map_err(|e| Failure::Runtime(format!("server error: {e}")))?;
        }
        () = drain_deadline => {
            tracing::warn!("in-flight requests did not finish within 8 s; exiting");
        }
    }
    periodic.abort();
    tracing::info!("stopped");
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        () = ctrl_c => {}
        () = terminate => {}
    }
}
