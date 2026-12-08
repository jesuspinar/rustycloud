//! The `export` and `admin reset-password` commands (contracts/cli-and-config.md).

use std::path::Path;

use rustycloud_core::config::Config;

/// `rustycloud export`. Implemented in T074.
pub async fn export(
    _config: &Config,
    _output: Option<&Path>,
    _include_credentials: bool,
) -> Result<(), String> {
    Err("export is not implemented yet".into())
}

/// `rustycloud admin reset-password`. Implemented in T075.
pub async fn reset_password(
    _config: &Config,
    _username: &str,
    _password_stdin: bool,
) -> Result<(), String> {
    Err("admin reset-password is not implemented yet".into())
}
