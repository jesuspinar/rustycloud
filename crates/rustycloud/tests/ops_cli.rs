//! `rustycloud healthcheck` and `rustycloud setup-token`
//! (specs/005-docker-deployment/contracts/cli-additions.md), run as the real binary, and the
//! admin commands next to a server that holds the data-directory lock.

mod common;

use std::net::SocketAddr;
use std::path::Path;
use std::process::{Output, Stdio};
use std::time::{Duration, Instant};

use common::{ADMIN, ADMIN_PASSWORD, TestServer};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// Runs the binary with a clean environment, configured only through `RUSTYCLOUD_*` variables,
/// from an empty working directory (so no `./rustycloud.toml` is picked up).
async fn run(args: &[&str], env: &[(&str, String)], stdin: &str) -> Output {
    let cwd = tempfile::tempdir().unwrap();
    let mut child = tokio::process::Command::new(env!("CARGO_BIN_EXE_rustycloud"))
        .args(args)
        .env_clear()
        .envs(env.iter().map(|(k, v)| (*k, v.as_str())))
        .current_dir(cwd.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    input.write_all(stdin.as_bytes()).await.unwrap();
    drop(input);
    child.wait_with_output().await.unwrap()
}

fn env(listen: &dyn std::fmt::Display, data_dir: &Path) -> Vec<(&'static str, String)> {
    vec![
        ("RUSTYCLOUD_LISTEN", listen.to_string()),
        ("RUSTYCLOUD_DATA_DIR", data_dir.display().to_string()),
    ]
}

fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

/// A local port with nothing listening on it.
async fn closed_port() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    addr
}

/// A listener that answers every connection with `response`, or never answers if `None`.
async fn fake_server(response: Option<&'static str>) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                let _ = socket.read(&mut buf).await;
                match response {
                    Some(r) => {
                        let _ = socket.write_all(r.as_bytes()).await;
                    }
                    None => tokio::time::sleep(Duration::from_secs(30)).await,
                }
            });
        }
    });
    addr
}

// ---------------------------------------------------------------------------------------------
// healthcheck

#[tokio::test]
async fn healthcheck_succeeds_quietly_against_a_running_server() {
    let server = TestServer::start().await;
    let out = run(
        &["healthcheck"],
        &env(&server.addr, server.data_dir.path()),
        "",
    )
    .await;
    assert_eq!(out.status.code(), Some(0), "stderr: {}", stderr(&out));
    assert_eq!(stdout(&out), "");
    assert_eq!(stderr(&out), "");
}

#[tokio::test]
async fn healthcheck_turns_an_unspecified_listen_address_into_loopback() {
    let server = TestServer::start().await;
    let listen = format!("0.0.0.0:{}", server.addr.port());
    let out = run(&["healthcheck"], &env(&listen, server.data_dir.path()), "").await;
    assert_eq!(out.status.code(), Some(0), "stderr: {}", stderr(&out));
}

#[tokio::test]
async fn healthcheck_reports_a_refused_connection() {
    let dir = tempfile::tempdir().unwrap();
    let out = run(&["healthcheck"], &env(&closed_port().await, dir.path()), "").await;
    assert_eq!(out.status.code(), Some(1));
    assert!(
        stderr(&out).contains("unhealthy: connection refused"),
        "{}",
        stderr(&out)
    );
}

#[tokio::test]
async fn healthcheck_reports_an_error_status() {
    let dir = tempfile::tempdir().unwrap();
    let addr = fake_server(Some(
        "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
    ))
    .await;
    let out = run(&["healthcheck"], &env(&addr, dir.path()), "").await;
    assert_eq!(out.status.code(), Some(1));
    assert!(
        stderr(&out).contains("unhealthy: status 503"),
        "{}",
        stderr(&out)
    );
}

#[tokio::test]
async fn healthcheck_gives_up_after_three_seconds() {
    let dir = tempfile::tempdir().unwrap();
    let addr = fake_server(None).await;
    let started = Instant::now();
    let out = run(&["healthcheck"], &env(&addr, dir.path()), "").await;
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "took {:?}",
        started.elapsed()
    );
    assert_eq!(out.status.code(), Some(1));
    assert!(
        stderr(&out).contains("unhealthy: timed out"),
        "{}",
        stderr(&out)
    );
}

#[tokio::test]
async fn healthcheck_rejects_an_invalid_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let vars = env(&"not-an-address", dir.path());
    let out = run(&["healthcheck"], &vars, "").await;
    assert_eq!(out.status.code(), Some(2), "stderr: {}", stderr(&out));
}

// ---------------------------------------------------------------------------------------------
// setup-token

#[tokio::test]
async fn setup_token_prints_the_token_until_setup_is_complete() {
    let server = TestServer::start().await;
    let vars = env(&server.addr, server.data_dir.path());

    let out = run(&["setup-token"], &vars, "").await;
    assert_eq!(out.status.code(), Some(0), "stderr: {}", stderr(&out));
    assert_eq!(stdout(&out), format!("{}\n", server.setup_token()));

    server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
    let out = run(&["setup-token"], &vars, "").await;
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(stdout(&out), "");
    assert!(
        stderr(&out).contains("first-run setup is already complete"),
        "{}",
        stderr(&out)
    );
}

#[tokio::test]
async fn setup_token_never_creates_anything() {
    let dir = tempfile::tempdir().unwrap();
    let out = run(&["setup-token"], &env(&"127.0.0.1:1", dir.path()), "").await;
    assert_eq!(out.status.code(), Some(1));
    assert!(!dir.path().join("setup-token").exists());
    assert!(!dir.path().join("rustycloud.db").exists());
    assert!(!dir.path().join("rustycloud.lock").exists());
}

// ---------------------------------------------------------------------------------------------
// Admin commands next to a running server (US4): only `serve` takes the data-directory lock.

#[tokio::test]
async fn admin_commands_work_while_the_server_holds_the_lock() {
    let (server, old_session) = TestServer::with_admin().await;
    assert!(server.data_dir.path().join("rustycloud.lock").is_file());
    let vars = env(&server.addr, server.data_dir.path());

    let out = run(&["export"], &vars, "").await;
    assert_eq!(out.status.code(), Some(0), "stderr: {}", stderr(&out));
    let export: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert!(
        export.to_string().contains(&format!("\"{ADMIN}\"")),
        "{export}"
    );

    let new_password = "a-new-password";
    let out = run(
        &["admin", "reset-password", ADMIN, "--password-stdin"],
        &vars,
        &format!("{new_password}\n"),
    )
    .await;
    assert_eq!(out.status.code(), Some(0), "stderr: {}", stderr(&out));

    server.login(ADMIN, new_password).await;
    let res = old_session.get(server.api("/me")).send().await.unwrap();
    assert_eq!(res.status(), reqwest::StatusCode::UNAUTHORIZED);
}
