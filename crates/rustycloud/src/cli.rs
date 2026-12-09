//! The `export` and `admin reset-password` commands (contracts/cli-and-config.md).
//!
//! Both open the database next to a possibly running server; SQLite WAL lets them read and
//! write while it serves requests.

use std::fs::OpenOptions;
use std::io::{self, BufRead, IsTerminal, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::Path;
use std::process::{Command, Stdio};

use rustycloud_core::auth::password::{PasswordHasher, validate_password};
use rustycloud_core::config::Config;
use rustycloud_core::{db, export as core_export, users};
use sqlx::SqlitePool;
use time::OffsetDateTime;

/// Opens the existing database. Unlike `serve`, a missing database is an error here: creating
/// an empty one would only hide a wrong `data_dir`.
async fn open_existing(config: &Config) -> Result<SqlitePool, String> {
    let file = config.data_dir.join(db::DB_FILE);
    if !file.is_file() {
        return Err(format!(
            "no database at {}: check data_dir in the configuration",
            file.display()
        ));
    }
    db::open(&config.data_dir)
        .await
        .map_err(|e| format!("cannot open the database {}: {e}", file.display()))
}

/// `rustycloud export`: account, app-password and trash metadata as JSON
/// (contracts/export.schema.json) to `output` or stdout. A file is created with mode `0600`.
pub async fn export(
    config: &Config,
    output: Option<&Path>,
    include_credentials: bool,
) -> Result<(), String> {
    let pool = open_existing(config).await?;
    let data = core_export::export(&pool, include_credentials, OffsetDateTime::now_utc())
        .await
        .map_err(|e| format!("export failed: {e}"));
    pool.close().await;
    let mut json = serde_json::to_vec_pretty(&data?).map_err(|e| format!("export failed: {e}"))?;
    json.push(b'\n');
    match output {
        Some(path) => {
            write_private(path, &json).map_err(|e| format!("cannot write {}: {e}", path.display()))
        }
        None => match io::stdout().lock().write_all(&json) {
            Err(e) if e.kind() != io::ErrorKind::BrokenPipe => {
                Err(format!("cannot write to stdout: {e}"))
            }
            _ => Ok(()),
        },
    }
}

/// Writes `data` to `path`, readable by the owner only (the export may hold password hashes).
fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    // `mode` applies only to a new file; an existing one keeps its permissions otherwise.
    file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    file.write_all(data)?;
    file.sync_all()
}

/// `rustycloud admin reset-password`: sets a new password and ends the user's sessions. App
/// passwords are kept. Prompts twice on a terminal, otherwise reads one line from stdin.
pub async fn reset_password(
    config: &Config,
    username: &str,
    password_stdin: bool,
) -> Result<(), String> {
    let password = if !password_stdin && io::stdin().is_terminal() {
        prompt_twice(username)?
    } else {
        read_line_from_stdin()?
    };
    validate_password(&password).map_err(|e| e.to_string())?;

    let pool = open_existing(config).await?;
    let result = reset(&pool, username, &password).await;
    pool.close().await;
    result?;
    eprintln!("Password for {username} changed. Their browser sessions were ended.");
    Ok(())
}

async fn reset(pool: &SqlitePool, username: &str, password: &str) -> Result<(), String> {
    let user = users::get_by_username(pool, username)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("no account named {username:?}"))?;
    let hash = PasswordHasher::new()
        .hash(password)
        .await
        .map_err(|e| e.to_string())?;
    users::set_password(pool, user.id, &hash, None, OffsetDateTime::now_utc())
        .await
        .map_err(|e| e.to_string())?;
    tracing::info!(user = %user.username, "password reset from the command line");
    Ok(())
}

/// One line from stdin, without its line ending. Other whitespace is part of the password.
fn read_line_from_stdin() -> Result<String, String> {
    let mut line = String::new();
    let n = io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| format!("cannot read the password from stdin: {e}"))?;
    if n == 0 {
        return Err("no password given on stdin".into());
    }
    let line = line.strip_suffix('\n').unwrap_or(&line);
    Ok(line.strip_suffix('\r').unwrap_or(line).to_string())
}

fn prompt_twice(username: &str) -> Result<String, String> {
    let first = prompt_hidden(&format!("New password for {username}: "))?;
    let second = prompt_hidden("Repeat the new password: ")?;
    if first != second {
        return Err("the passwords do not match".into());
    }
    Ok(first)
}

/// Reads a line from the terminal with echo turned off (`stty`, so no `unsafe` termios code).
fn prompt_hidden(prompt: &str) -> Result<String, String> {
    eprint!("{prompt}");
    let _ = io::stderr().flush();
    let echo_off = stty("-echo");
    let line = read_line_from_stdin();
    if echo_off {
        stty("echo");
        eprintln!();
    }
    line
}

fn stty(arg: &str) -> bool {
    Command::new("stty")
        .arg(arg)
        .stdin(Stdio::inherit())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}
