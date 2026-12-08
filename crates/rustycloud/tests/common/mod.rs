//! Integration-test harness: the real router on `127.0.0.1:0` with a temporary data directory,
//! logs captured from `AppState::prepare` onward.
//!
//! Tests run on tokio's current-thread runtime (the `#[tokio::test]` default), so the
//! thread-local log subscriber set here sees every task of the server.
#![allow(dead_code)]

use std::io::Write;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::{Client, Method, Response, StatusCode};
use rustycloud::AppState;
use rustycloud_core::clock::Clock;
use rustycloud_core::config::Config;
use rustycloud_core::users::{self, Role};
use serde_json::{Value, json};
use tempfile::TempDir;
use tracing::dispatcher::DefaultGuard;

pub const ADMIN: &str = "alice";
pub const ADMIN_PASSWORD: &str = "alice-password-1";

/// Captured log output.
#[derive(Clone, Default)]
pub struct LogBuffer(Arc<Mutex<Vec<u8>>>);

impl LogBuffer {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).into_owned()
    }
}

struct LogWriter(Arc<Mutex<Vec<u8>>>);

impl Write for LogWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// A subscriber that writes every event at DEBUG and above into a buffer.
pub fn capture_logs() -> (tracing::Dispatch, LogBuffer) {
    let buf = LogBuffer::default();
    let inner = Arc::clone(&buf.0);
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_max_level(tracing::Level::DEBUG)
        .with_writer(move || LogWriter(Arc::clone(&inner)))
        .finish();
    (tracing::Dispatch::new(subscriber), buf)
}

pub struct TestServer {
    pub addr: SocketAddr,
    pub base: String,
    pub state: AppState,
    pub data_dir: TempDir,
    pub logs: LogBuffer,
    pub clock: Clock,
    _log_guard: DefaultGuard,
    server: tokio::task::JoinHandle<()>,
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl TestServer {
    /// A fresh server with no users (setup pending).
    pub async fn start() -> Self {
        Self::start_with(|_| {}).await
    }

    pub async fn start_with(customize: impl FnOnce(&mut Config)) -> Self {
        let (dispatch, logs) = capture_logs();
        let guard = tracing::dispatcher::set_default(&dispatch);
        let data_dir = tempfile::tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mut config = Config {
            listen: addr,
            data_dir: data_dir.path().to_path_buf(),
            ..Config::default()
        };
        customize(&mut config);
        let clock = Clock::system();
        let state = AppState::prepare_with_clock(config, clock.clone())
            .await
            .unwrap();
        let app = rustycloud::app(state.clone());
        let server = tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap();
        });
        Self {
            addr,
            base: format!("http://{addr}"),
            state,
            data_dir,
            logs,
            clock,
            _log_guard: guard,
            server,
        }
    }

    /// A server whose setup is done, with admin `alice`, and her signed-in client.
    pub async fn with_admin() -> (Self, Client) {
        let server = Self::start().await;
        let client = server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
        (server, client)
    }

    pub fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    pub fn api(&self, path: &str) -> String {
        format!("{}/api/v1{path}", self.base)
    }

    pub fn logs(&self) -> String {
        self.logs.text()
    }

    pub fn setup_token_path(&self) -> std::path::PathBuf {
        self.data_dir.path().join("setup-token")
    }

    pub fn setup_token(&self) -> String {
        std::fs::read_to_string(self.setup_token_path())
            .unwrap()
            .trim()
            .to_string()
    }

    /// `users/<name>/files` on disk.
    pub fn files_dir(&self, user: &str) -> std::path::PathBuf {
        self.data_dir.path().join("users").join(user).join("files")
    }

    pub fn trash_dir(&self, user: &str) -> std::path::PathBuf {
        self.data_dir.path().join("users").join(user).join("trash")
    }

    pub fn uploads_dir(&self, user: &str) -> std::path::PathBuf {
        self.data_dir
            .path()
            .join("users")
            .join(user)
            .join("uploads")
    }

    /// Completes first-run setup and returns the admin's signed-in client.
    pub async fn setup_admin(&self, username: &str, password: &str) -> Client {
        let client = client();
        let res = client
            .post(self.api("/setup"))
            .json(&json!({"token": self.setup_token(), "username": username, "password": password}))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            StatusCode::CREATED,
            "setup failed: {}",
            res.text().await.unwrap()
        );
        client
    }

    /// Signs in and returns a client holding the session cookie.
    pub async fn login(&self, username: &str, password: &str) -> Client {
        let client = client();
        let res = client
            .post(self.api("/session"))
            .json(&json!({"username": username, "password": password}))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            StatusCode::OK,
            "login failed: {}",
            res.text().await.unwrap()
        );
        client
    }

    /// Creates a regular user directly through the core (works in every phase).
    pub async fn create_user(&self, username: &str, password: &str, quota: Option<i64>) -> i64 {
        let hash = self.state.hasher.hash(password).await.unwrap();
        users::create(
            &self.state.pool,
            &self.state.storage,
            username,
            &hash,
            Role::User,
            quota,
            self.state.clock.now(),
        )
        .await
        .unwrap()
        .id
    }

    /// Creates `username` and returns their signed-in client.
    pub async fn user_client(&self, username: &str, password: &str, quota: Option<i64>) -> Client {
        self.create_user(username, password, quota).await;
        self.login(username, password).await
    }

    /// Creates an app password through the API and returns the secret.
    pub async fn app_password(&self, client: &Client, name: &str) -> String {
        let res = client
            .post(self.api("/me/app-passwords"))
            .json(&json!({"name": name}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let v: Value = res.json().await.unwrap();
        v["secret"].as_str().unwrap().to_string()
    }

    pub fn dav_client(&self, user: &str, app_password: &str) -> DavClient {
        DavClient {
            base: format!("{}/dav", self.base),
            user: user.to_string(),
            password: app_password.to_string(),
            client: client(),
        }
    }

    pub fn advance_clock(&self, by: Duration) {
        self.clock.advance(by);
    }

    /// Runs the hourly jobs now (trash purge, session purge).
    pub async fn run_trash_purge(&self) {
        rustycloud::tasks::hourly_jobs(&self.state).await;
    }
}

/// A client with a cookie store and no proxy.
pub fn client() -> Client {
    Client::builder()
        .cookie_store(true)
        .no_proxy()
        .build()
        .unwrap()
}

/// WebDAV requests with HTTP Basic auth.
pub struct DavClient {
    pub base: String,
    pub user: String,
    pub password: String,
    pub client: Client,
}

impl DavClient {
    pub fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    pub fn request(&self, method: &str, path: &str) -> reqwest::RequestBuilder {
        self.client
            .request(
                Method::from_bytes(method.as_bytes()).unwrap(),
                self.url(path),
            )
            .basic_auth(&self.user, Some(&self.password))
    }

    pub async fn send(&self, method: &str, path: &str) -> Response {
        self.request(method, path).send().await.unwrap()
    }
}

/// Percent-encodes each segment of a `/`-separated path for a URL.
pub fn enc(path: &str) -> String {
    path.split('/')
        .map(|s| {
            percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string()
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Asserts an API error response and returns its body.
pub async fn expect_error(res: Response, status: StatusCode, code: &str) -> Value {
    assert_eq!(res.status(), status, "unexpected status for {}", res.url());
    let body: Value = res.json().await.unwrap();
    assert_eq!(body["code"], code, "body: {body}");
    body
}
