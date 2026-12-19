//! FR-020: no password, app password, session token, setup token, `Authorization` value or file
//! content ever reaches the logs. Logs are captured at TRACE from `AppState::prepare` onward
//! while the test drives every flow that handles a secret.

mod common;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use common::{TestServer, client, enc, post_json, put};
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};

const ADMIN: &str = "root-admin";
const ADMIN_PASSWORD: &str = "SECRET-admin-password-41";
const WRONG_PASSWORD: &str = "SECRET-wrong-password-42";
const UNKNOWN_USER_PASSWORD: &str = "SECRET-unknown-user-pw-43";
const USER_PASSWORD: &str = "SECRET-user-password-44";
const CHANGED_PASSWORD: &str = "SECRET-changed-password-45";
const RESET_PASSWORD: &str = "SECRET-admin-reset-pw-46";
const GUESSED_TOKEN: &str = "SECRET-guessed-setup-token";
const API_CONTENT: &str = "CONTENT-uploaded-through-the-api-7f3a";
const DAV_CONTENT: &str = "CONTENT-uploaded-through-webdav-9c1e";
const LINK_PASSWORD: &str = "SECRET-link-password-47";
const NEW_LINK_PASSWORD: &str = "SECRET-new-link-password-48";
const WRONG_LINK_PASSWORD: &str = "SECRET-wrong-link-pw-49";

/// Every secret value the test handled, with a description for the failure message.
#[derive(Default)]
struct Secrets(Vec<(String, String)>);

impl Secrets {
    fn add(&mut self, what: &str, value: &str) {
        self.0.push((what.into(), value.into()));
    }
}

fn session_value(res: &reqwest::Response) -> Option<String> {
    res.headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|c| c.split(';').next()?.strip_prefix("rc_session="))
        .find(|v| !v.is_empty())
        .map(str::to_string)
}

/// First-run setup with the token, a wrong token, and failed sign-ins. Returns the admin's
/// signed-in client.
async fn setup_and_failed_sign_ins(server: &TestServer, secrets: &mut Secrets) -> Client {
    let token = server.setup_token();
    secrets.add("setup token", &token);
    let admin = client();
    let res = admin
        .post(server.api("/setup"))
        .json(&json!({"token": token, "username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    secrets.add(
        "setup session",
        &session_value(&res).expect("setup signs in"),
    );

    let res = client()
        .post(server.api("/setup"))
        .json(&json!({"token": GUESSED_TOKEN, "username": "x", "password": WRONG_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_client_error());

    for (user, password) in [(ADMIN, WRONG_PASSWORD), ("nobody", UNKNOWN_USER_PASSWORD)] {
        let res = client()
            .post(server.api("/session"))
            .json(&json!({"username": user, "password": password}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }
    admin
}

/// An account created by the admin signs in and changes its password; the admin resets it.
async fn account_passwords(server: &TestServer, admin: &Client, secrets: &mut Secrets) {
    let res = post_json(
        server,
        admin,
        "/admin/users",
        json!({"username": "bob", "password": USER_PASSWORD, "role": "user"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let bob_id = res.json::<Value>().await.unwrap()["id"].as_i64().unwrap();
    let bob = client();
    let res = bob
        .post(server.api("/session"))
        .json(&json!({"username": "bob", "password": USER_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    secrets.add("bob's session", &session_value(&res).unwrap());
    let res = bob
        .put(server.api("/me/password"))
        .json(&json!({"current_password": USER_PASSWORD, "new_password": CHANGED_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let res = post_json(
        server,
        admin,
        &format!("/admin/users/{bob_id}/password"),
        json!({"new_password": RESET_PASSWORD}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}

/// Uploads and downloads through the API, including a refused upload.
async fn api_transfers(server: &TestServer, admin: &Client) {
    let res = put(server, admin, "/notes.txt", API_CONTENT).await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let res = put(server, admin, "/bad\u{0}name.txt", API_CONTENT).await;
    assert!(res.status().is_client_error());
    let body = admin
        .get(server.api(&format!("/content/{}", enc("notes.txt"))))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert_eq!(body, API_CONTENT);
}

/// An app password, and WebDAV with it: Basic auth success and failures, upload and download.
async fn webdav(server: &TestServer, admin: &Client, secrets: &mut Secrets) {
    let app_password = server.app_password(admin, "Phone").await;
    secrets.add("app password", &app_password);
    let dav = server.dav_client(ADMIN, &app_password);
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);
    let res = dav
        .request("PUT", "/dav.txt")
        .body(DAV_CONTENT)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    assert_eq!(
        dav.send("GET", "/dav.txt").await.text().await.unwrap(),
        DAV_CONTENT
    );
    // The account password is refused over WebDAV, as is a wrong app password.
    for password in [ADMIN_PASSWORD, WRONG_PASSWORD] {
        let res = server
            .dav_client(ADMIN, password)
            .send("PROPFIND", "/")
            .await;
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    }
    for password in [app_password.as_str(), ADMIN_PASSWORD, WRONG_PASSWORD] {
        let credentials = STANDARD.encode(format!("{ADMIN}:{password}"));
        secrets.add("Authorization header", &format!("Basic {credentials}"));
        secrets.add("Authorization credentials", &credentials);
    }
}

/// Spec 008 SC-008: share links. Creates, opens, downloads through and revokes links; every
/// link secret goes into `secrets`.
async fn share_links(server: &TestServer, admin: &Client, secrets: &mut Secrets) {
    let res = put(server, admin, "/Shared/a.txt", API_CONTENT).await;
    assert!(res.status().is_success());
    let visitor = client();
    let mut ids = Vec::new();
    for path in ["/Shared", "/Shared/a.txt"] {
        let res = post_json(server, admin, "/shares", json!({"path": path})).await;
        assert_eq!(res.status(), StatusCode::CREATED);
        let share: Value = res.json().await.unwrap();
        let url = share["url"].as_str().unwrap();
        let token = url.rsplit_once("/s/").unwrap().1.to_string();
        secrets.add("share link", url);
        secrets.add("share token", &token);
        ids.push(share["id"].as_i64().unwrap());
        for tail in [
            "",
            "/tree/",
            "/content/",
            "/content/a.txt",
            "/archive",
            "/content/..%2f..%2fx",
        ] {
            visitor
                .get(server.api(&format!("/public/s/{token}{tail}")))
                .send()
                .await
                .unwrap();
        }
        // The share page itself.
        visitor
            .get(server.url(&format!("/s/{token}/sub")))
            .send()
            .await
            .unwrap();
    }
    // A password-protected link: wrong and right passwords, the unlock cookie, a change.
    let res = post_json(
        server,
        admin,
        "/shares",
        json!({"path": "/Shared", "password": LINK_PASSWORD}),
    )
    .await;
    let locked: Value = res.json().await.unwrap();
    let token = locked["url"]
        .as_str()
        .unwrap()
        .rsplit_once("/s/")
        .unwrap()
        .1
        .to_string();
    secrets.add("share token", &token);
    for password in [WRONG_LINK_PASSWORD, LINK_PASSWORD] {
        let res = visitor
            .post(server.api(&format!("/public/s/{token}/unlock")))
            .json(&json!({ "password": password }))
            .send()
            .await
            .unwrap();
        if let Some(cookie) = res.headers().get("set-cookie") {
            let value = cookie.to_str().unwrap().split(';').next().unwrap();
            secrets.add("unlock cookie", value.strip_prefix("rc_share=").unwrap());
        }
    }
    visitor
        .get(server.api(&format!("/public/s/{token}/tree/")))
        .send()
        .await
        .unwrap();
    let res = admin
        .patch(server.api(&format!("/shares/{}", locked["id"])))
        .json(&json!({ "password": NEW_LINK_PASSWORD }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    // Unknown links are logged without the guessed secret.
    let guessed = "G".repeat(43);
    secrets.add("guessed share token", &guessed);
    visitor
        .get(server.api(&format!("/public/s/{guessed}")))
        .send()
        .await
        .unwrap();
    let res = admin
        .delete(server.api(&format!("/shares/{}", ids[0])))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn logs_never_contain_credentials_or_file_content() {
    let server = TestServer::start_logging_at(tracing::Level::TRACE, |_| {}).await;
    let mut secrets = Secrets::default();
    for (what, value) in [
        ("admin password", ADMIN_PASSWORD),
        ("wrong password", WRONG_PASSWORD),
        ("unknown-user password", UNKNOWN_USER_PASSWORD),
        ("user password", USER_PASSWORD),
        ("changed password", CHANGED_PASSWORD),
        ("admin-reset password", RESET_PASSWORD),
        ("guessed setup token", GUESSED_TOKEN),
        ("API file content", API_CONTENT),
        ("WebDAV file content", DAV_CONTENT),
        ("link password", LINK_PASSWORD),
        ("new link password", NEW_LINK_PASSWORD),
        ("wrong link password", WRONG_LINK_PASSWORD),
    ] {
        secrets.add(what, value);
    }

    let admin = setup_and_failed_sign_ins(&server, &mut secrets).await;
    account_passwords(&server, &admin, &mut secrets).await;
    api_transfers(&server, &admin).await;
    webdav(&server, &admin, &mut secrets).await;
    share_links(&server, &admin, &mut secrets).await;

    let logs = server.logs();
    assert!(logs.contains("auth.failed"), "failures are logged: {logs}");
    assert!(logs.len() > 1000, "logs were captured: {logs}");
    assert!(
        logs.contains("/s/[link]"),
        "share paths are logged redacted: {logs}"
    );
    assert!(
        logs.contains("share revoked"),
        "share events are logged: {logs}"
    );
    let leaked: Vec<&str> = secrets
        .0
        .iter()
        .filter(|(_, value)| logs.contains(value.as_str()))
        .map(|(what, _)| what.as_str())
        .collect();
    assert!(
        leaked.is_empty(),
        "leaked into the logs: {leaked:?}\n{logs}"
    );
}
