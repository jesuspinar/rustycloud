//! First-run setup, sign-in, sessions, throttling, CSRF and security headers
//! (FR-014, FR-018, FR-019, FR-020; research R6, R7, R8, R13).

mod common;

use std::os::unix::fs::PermissionsExt;

use common::*;
use reqwest::StatusCode;
use serde_json::{Value, json};

#[tokio::test]
async fn setup_needs_the_token_and_works_only_once() {
    let server = TestServer::start().await;
    let c = client();

    let status: Value = c
        .get(server.api("/setup"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["required"], true);

    // No default credentials: nobody can sign in before setup.
    let res = c
        .post(server.api("/session"))
        .json(&json!({"username": "admin", "password": "admin"}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::UNAUTHORIZED, "invalid_credentials").await;

    let res = c
        .post(server.api("/setup"))
        .json(&json!({"token": "wrong", "username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "setup_token_invalid").await;

    let token = server.setup_token();
    let res = c
        .post(server.api("/setup"))
        .json(&json!({"token": token, "username": "Bad Name", "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;
    let res = c
        .post(server.api("/setup"))
        .json(&json!({"token": token, "username": ADMIN, "password": "short"}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;

    let res = c
        .post(server.api("/setup"))
        .json(&json!({"token": token, "username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let me: Value = res.json().await.unwrap();
    assert_eq!(me["username"], ADMIN);
    assert_eq!(me["role"], "admin");
    assert_eq!(me["used_bytes"], 0);

    // Signed in by setup.
    let me: Value = c
        .get(server.api("/me"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me["username"], ADMIN);

    // Single use.
    let res = client()
        .post(server.api("/setup"))
        .json(&json!({"token": token, "username": "mallory", "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::CONFLICT, "setup_done").await;
    let status: Value = c
        .get(server.api("/setup"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["required"], false);
}

#[tokio::test]
async fn setup_token_file_is_private_deleted_after_use_and_never_logged() {
    let server = TestServer::start().await;
    let path = server.setup_token_path();
    let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);
    let token = server.setup_token();
    assert_eq!(token.len(), 43);

    let logs = server.logs();
    assert!(logs.contains("First-run setup"), "{logs}");
    assert!(
        logs.contains(&path.display().to_string()),
        "log names the file: {logs}"
    );
    assert!(
        logs.contains("(or print it with: rustycloud setup-token)"),
        "log names the command that prints the token: {logs}"
    );
    assert!(!logs.contains(&token), "setup token leaked into logs");
    assert!(logs.contains("https://"), "HTTPS recommendation: {logs}");

    server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
    assert!(!path.exists(), "token file deleted once setup completes");

    let logs = server.logs();
    assert!(!logs.contains(&token), "setup token leaked into logs");
    assert!(!logs.contains(ADMIN_PASSWORD), "password leaked into logs");
}

#[tokio::test]
async fn spa_responses_carry_security_headers() {
    let server = TestServer::start().await;
    for path in ["/", "/files/some/folder", "/login"] {
        let res = client().get(server.url(path)).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::OK, "{path}");
        let h = res.headers();
        let csp = h["content-security-policy"].to_str().unwrap();
        assert!(csp.contains("default-src 'self'"), "{csp}");
        assert!(csp.contains("frame-ancestors 'none'"), "{csp}");
        assert_eq!(h["referrer-policy"], "no-referrer");
        assert_eq!(h["x-content-type-options"], "nosniff");
        assert!(h["content-type"].to_str().unwrap().starts_with("text/html"));
    }
}

fn session_cookie(res: &reqwest::Response) -> String {
    res.headers()
        .get_all("set-cookie")
        .iter()
        .map(|v| v.to_str().unwrap().to_string())
        .find(|c| c.starts_with("rc_session="))
        .expect("rc_session cookie")
}

#[tokio::test]
async fn session_cookie_flags_follow_the_browser_scheme() {
    let (server, _) = TestServer::with_admin().await;
    let login = |origin: Option<String>| {
        let mut req = client()
            .post(server.api("/session"))
            .json(&json!({"username": ADMIN, "password": ADMIN_PASSWORD}));
        if let Some(o) = origin {
            req = req.header("origin", o);
        }
        req.send()
    };

    let res = login(None).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = session_cookie(&res);
    assert!(cookie.contains("HttpOnly"), "{cookie}");
    assert!(cookie.contains("SameSite=Lax"), "{cookie}");
    assert!(cookie.contains("Path=/"), "{cookie}");
    assert!(!cookie.contains("Secure"), "{cookie}");

    let res = login(Some(format!("http://{}", server.addr)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(!session_cookie(&res).contains("Secure"));

    let res = login(Some(format!("https://{}", server.addr)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = session_cookie(&res);
    assert!(
        cookie.contains("Secure") && cookie.contains("HttpOnly"),
        "{cookie}"
    );
}

#[tokio::test]
async fn public_url_https_forces_secure_cookies() {
    let server =
        TestServer::start_with(|c| c.public_url = Some("https://cloud.example.com".into())).await;
    let res = client()
        .post(server.api("/setup"))
        .json(
            &json!({"token": server.setup_token(), "username": ADMIN, "password": ADMIN_PASSWORD}),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    assert!(session_cookie(&res).contains("Secure"));
    assert!(
        !server.logs().contains("not an https:// URL"),
        "no HTTPS warning when public_url is https"
    );
}

#[tokio::test]
async fn logout_ends_the_session() {
    let (server, alice) = TestServer::with_admin().await;
    assert_eq!(
        alice.get(server.api("/me")).send().await.unwrap().status(),
        StatusCode::OK
    );
    let res = alice.delete(server.api("/session")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let res = alice.get(server.api("/me")).send().await.unwrap();
    expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
}

#[tokio::test]
async fn every_data_route_requires_a_session() {
    let (server, _) = TestServer::with_admin().await;
    let anon = client();
    let routes = [
        ("GET", "/me"),
        ("PUT", "/me/password"),
        ("GET", "/me/app-passwords"),
        ("POST", "/me/app-passwords"),
        ("DELETE", "/me/app-passwords/1"),
        ("GET", "/tree/"),
        ("GET", "/tree/Photos"),
        ("GET", "/content/a.txt"),
        ("PUT", "/content/a.txt"),
        ("POST", "/folders"),
        ("POST", "/move"),
        ("POST", "/copy"),
        ("POST", "/delete"),
        ("GET", "/archive?dir=/"),
        ("GET", "/trash"),
        ("DELETE", "/trash"),
        ("DELETE", "/trash/00000000-0000-0000-0000-000000000000"),
        (
            "POST",
            "/trash/00000000-0000-0000-0000-000000000000/restore",
        ),
        ("GET", "/admin/users"),
        ("POST", "/admin/users"),
        ("PATCH", "/admin/users/1"),
        ("DELETE", "/admin/users/1"),
        ("POST", "/admin/users/1/password"),
        ("DELETE", "/session"),
        ("GET", "/no-such-route"),
    ];
    for (method, path) in routes {
        let res = anon
            .request(
                reqwest::Method::from_bytes(method.as_bytes()).unwrap(),
                server.api(path),
            )
            .header("content-type", "application/json")
            .body("{}")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "{method} {path}");
        let body: Value = res.json().await.unwrap();
        assert_eq!(body["code"], "unauthenticated", "{method} {path}");
    }
    // A made-up cookie does not help.
    let res = reqwest::Client::new()
        .get(server.api("/me"))
        .header("cookie", "rc_session=forged")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn healthz_is_public() {
    let server = TestServer::start().await;
    let res = client().get(server.url("/healthz")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.text().await.unwrap(), "ok");
}

#[tokio::test]
async fn repeated_failed_sign_ins_are_throttled_and_logged() {
    let (server, _) = TestServer::with_admin().await;
    let c = client();
    for i in 0..10 {
        let res = c
            .post(server.api("/session"))
            .json(&json!({"username": ADMIN, "password": format!("wrong-password-{i}")}))
            .send()
            .await
            .unwrap();
        expect_error(res, StatusCode::UNAUTHORIZED, "invalid_credentials").await;
    }
    // Over the limit: refused before the password is checked, even the right one.
    let res = c
        .post(server.api("/session"))
        .json(&json!({"username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry: u64 = res.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(retry >= 1);
    expect_error(res, StatusCode::TOO_MANY_REQUESTS, "rate_limited").await;

    let logs = server.logs();
    assert_eq!(
        logs.lines().filter(|l| l.contains("auth.failed")).count(),
        10,
        "{logs}"
    );
    assert!(
        logs.contains("username=alice") || logs.contains("username=\"alice\""),
        "{logs}"
    );
    assert!(
        logs.contains("interface=\"web\"") || logs.contains("interface=web"),
        "{logs}"
    );
    assert!(
        !logs.contains("wrong-password-"),
        "attempted passwords must not be logged"
    );
}

#[tokio::test]
async fn cross_site_state_changes_are_rejected() {
    let (server, alice) = TestServer::with_admin().await;
    let res = client()
        .post(server.api("/session"))
        .header("origin", "http://evil.example")
        .json(&json!({"username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "csrf_rejected").await;

    let res = alice
        .delete(server.api("/session"))
        .header("sec-fetch-site", "cross-site")
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "csrf_rejected").await;
    // The session survived the rejected request.
    assert_eq!(
        alice.get(server.api("/me")).send().await.unwrap().status(),
        StatusCode::OK
    );

    // Same-origin browser requests pass.
    let res = alice
        .delete(server.api("/session"))
        .header("origin", server.base.clone())
        .header("sec-fetch-site", "same-origin")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn logs_never_contain_credentials() {
    let (server, alice) = TestServer::with_admin().await;
    let res = alice
        .post(server.api("/session"))
        .json(&json!({"username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    let cookie = session_cookie(&res);
    let token = cookie
        .trim_start_matches("rc_session=")
        .split(';')
        .next()
        .unwrap()
        .to_string();
    client()
        .post(server.api("/session"))
        .json(&json!({"username": "nobody", "password": "secret-guess-123"}))
        .send()
        .await
        .unwrap();
    let logs = server.logs();
    assert!(logs.contains("auth.failed"));
    for secret in [ADMIN_PASSWORD, token.as_str(), "secret-guess-123"] {
        assert!(!logs.contains(secret), "{secret} leaked into logs");
    }
}
