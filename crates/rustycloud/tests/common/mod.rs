//! Integration-test harness: the real router on `127.0.0.1:0` with a temporary data directory,
//! logs captured from `AppState::prepare` onward.
//!
//! Tests run on tokio's current-thread runtime (the `#[tokio::test]` default), so the
//! thread-local log subscriber set here sees every task of the server.
#![allow(dead_code)]

use std::fmt::Write as _;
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
    capture_logs_at(tracing::Level::DEBUG)
}

/// A subscriber that writes every event at `level` and above into a buffer.
pub fn capture_logs_at(level: tracing::Level) -> (tracing::Dispatch, LogBuffer) {
    let buf = LogBuffer::default();
    let inner = Arc::clone(&buf.0);
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_max_level(level)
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
        Self::start_logging_at(tracing::Level::DEBUG, customize).await
    }

    /// A fresh server whose logs are captured at `level` and above.
    pub async fn start_logging_at(
        level: tracing::Level,
        customize: impl FnOnce(&mut Config),
    ) -> Self {
        let (dispatch, logs) = capture_logs_at(level);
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

/// Signs in with a client that keeps no cookies and returns the raw `rc_session=…` pair, for
/// hand-written requests.
pub async fn session_cookie(server: &TestServer, username: &str, password: &str) -> String {
    let res = Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(server.api("/session"))
        .json(&json!({"username": username, "password": password}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    res.headers()
        .get_all("set-cookie")
        .iter()
        .map(|v| v.to_str().unwrap().split(';').next().unwrap().to_string())
        .find(|c| c.starts_with("rc_session="))
        .unwrap()
}

/// Sends a request byte-for-byte, so that `..` and `%2e%2e` reach the server unnormalized
/// (URL libraries resolve them). Returns the status and body.
pub async fn raw_request(
    server: &TestServer,
    method: &str,
    target: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> (u16, String) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(server.addr).await.unwrap();
    let mut req = format!(
        "{method} {target} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nContent-Length: {}\r\n",
        server.addr,
        body.len()
    );
    for (k, v) in headers {
        let _ = write!(req, "{k}: {v}\r\n");
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).await.unwrap();
    stream.write_all(body).await.unwrap();
    let mut out = Vec::new();
    stream.read_to_end(&mut out).await.unwrap();
    let text = String::from_utf8_lossy(&out).into_owned();
    let status = text
        .split(' ')
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let body = text
        .split_once("\r\n\r\n")
        .map(|(_, b)| b.to_string())
        .unwrap_or_default();
    (status, body)
}

/// A request body the test feeds chunk by chunk, to hold an upload open.
pub fn held_body() -> (tokio::sync::mpsc::Sender<Vec<u8>>, reqwest::Body) {
    let (tx, rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv()
            .await
            .map(|chunk| (Ok::<_, std::io::Error>(chunk), rx))
    });
    (tx, reqwest::Body::wrap_stream(stream))
}

/// Waits until `dir` holds `n` entries (e.g. in-progress `.part` files).
pub async fn wait_for_entries(dir: &std::path::Path, n: usize) {
    for _ in 0..200 {
        if std::fs::read_dir(dir).map_or(0, Iterator::count) >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("{} never held {n} entries", dir.display());
}

/// Uploads `data` to `path` and returns the response.
pub async fn put(
    server: &TestServer,
    client: &Client,
    path: &str,
    data: impl Into<reqwest::Body>,
) -> Response {
    client
        .put(server.api(&format!("/content/{}", enc(path.trim_start_matches('/')))))
        .body(data)
        .send()
        .await
        .unwrap()
}

/// Uploads `data` to `path`, expecting success, and returns the Entry.
pub async fn upload(
    server: &TestServer,
    client: &Client,
    path: &str,
    data: impl Into<reqwest::Body>,
) -> Value {
    let res = put(server, client, path, data).await;
    assert!(
        res.status().is_success(),
        "upload of {path} failed: {} {}",
        res.status(),
        res.text().await.unwrap()
    );
    res.json().await.unwrap()
}

pub async fn download(server: &TestServer, client: &Client, path: &str) -> Response {
    client
        .get(server.api(&format!("/content/{}", enc(path.trim_start_matches('/')))))
        .send()
        .await
        .unwrap()
}

pub async fn tree(server: &TestServer, client: &Client, path: &str) -> Response {
    client
        .get(server.api(&format!("/tree/{}", enc(path.trim_start_matches('/')))))
        .send()
        .await
        .unwrap()
}

/// Names in a folder listing.
pub async fn names(server: &TestServer, client: &Client, path: &str) -> Vec<String> {
    let res = tree(server, client, path).await;
    assert_eq!(res.status(), StatusCode::OK);
    let v: Value = res.json().await.unwrap();
    let mut names: Vec<String> = v["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap().to_string())
        .collect();
    names.sort();
    names
}

pub async fn post_json(server: &TestServer, client: &Client, path: &str, body: Value) -> Response {
    client
        .post(server.api(path))
        .json(&body)
        .send()
        .await
        .unwrap()
}

pub async fn me(server: &TestServer, client: &Client) -> Value {
    client
        .get(server.api("/me"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

// ── Share links (spec 008) ─────────────────────────────────────────────────────────────────

/// Creates a link with `POST /shares` (`body` must contain `path`), expecting `201`.
pub async fn create_share(server: &TestServer, client: &Client, body: Value) -> Value {
    let res = client
        .post(server.api("/shares"))
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::CREATED,
        "create share {body}: {}",
        res.text().await.unwrap()
    );
    res.json().await.unwrap()
}

/// Shorthand: a link on `path` with no options.
pub async fn share(server: &TestServer, client: &Client, path: &str) -> Value {
    create_share(server, client, json!({ "path": path })).await
}

/// The secret part of a link's `url` (after `/s/`).
pub fn token_of(share: &Value) -> String {
    let url = share["url"].as_str().unwrap();
    url.rsplit_once("/s/").unwrap().1.to_string()
}

/// `/api/v1/public/s/<token><tail>` on this server.
pub fn public(server: &TestServer, token: &str, tail: &str) -> String {
    server.api(&format!("/public/s/{token}{tail}"))
}

/// A visitor: its own cookie jar (for unlock cookies), no session.
pub fn visitor() -> Client {
    client()
}

/// A random, well-formed token that is no link.
pub fn random_token() -> String {
    rustycloud_core::auth::tokens::random_token()
}

/// `GET` a public link route.
pub async fn visit(server: &TestServer, client: &Client, token: &str, tail: &str) -> Response {
    client
        .get(public(server, token, tail))
        .send()
        .await
        .unwrap()
}

/// Headers and body of a response, without the ones that differ per request.
pub async fn comparable(res: Response) -> (u16, Vec<(String, String)>, String) {
    let status = res.status().as_u16();
    let mut headers: Vec<(String, String)> = res
        .headers()
        .iter()
        .filter(|(k, _)| !matches!(k.as_str(), "date" | "x-request-id"))
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    headers.sort();
    (status, headers, res.text().await.unwrap())
}
