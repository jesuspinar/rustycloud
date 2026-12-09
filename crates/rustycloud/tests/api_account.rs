//! Changing one's own password (FR-015, research R6).

mod common;

use common::*;
use reqwest::{Client, StatusCode};
use serde_json::json;

const NEW_PASSWORD: &str = "alice-new-password-2";

async fn change(
    server: &TestServer,
    client: &Client,
    current: &str,
    new: &str,
) -> reqwest::Response {
    client
        .put(server.api("/me/password"))
        .json(&json!({"current_password": current, "new_password": new}))
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn wrong_current_password_is_refused() {
    let (server, alice) = TestServer::with_admin().await;
    let res = change(&server, &alice, "not-my-password", NEW_PASSWORD).await;
    expect_error(res, StatusCode::FORBIDDEN, "invalid_credentials").await;
    // Still signed in, and the old password still works.
    assert!(
        alice
            .get(server.api("/me"))
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    server.login(ADMIN, ADMIN_PASSWORD).await;
    assert!(server.logs().contains("auth.failed"));
    assert!(!server.logs().contains("not-my-password"));
}

#[tokio::test]
async fn new_password_length_rules() {
    let (server, alice) = TestServer::with_admin().await;
    for (new, rule) in [("short", "at least 10"), (&*"x".repeat(257), "at most 256")] {
        let res = change(&server, &alice, ADMIN_PASSWORD, new).await;
        let err = expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;
        let msg = err["message"].as_str().unwrap();
        assert!(msg.starts_with("password:") && msg.contains(rule), "{msg}");
    }
    // 10 and 256 characters (not bytes) are both accepted.
    let res = change(&server, &alice, ADMIN_PASSWORD, "ünïcødé-10").await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let res = change(&server, &alice, "ünïcødé-10", &"é".repeat(256)).await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    // A missing field is a bad request too.
    let res = alice
        .put(server.api("/me/password"))
        .json(&json!({"new_password": NEW_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn success_ends_other_sessions_and_keeps_this_one() {
    let (server, alice) = TestServer::with_admin().await;
    let laptop = server.login(ADMIN, ADMIN_PASSWORD).await;
    let phone = server.login(ADMIN, ADMIN_PASSWORD).await;
    let secret = server.app_password(&alice, "sync").await;
    let bob = server.user_client("bob", "bob-password-123", None).await;

    let res = change(&server, &alice, ADMIN_PASSWORD, NEW_PASSWORD).await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);

    assert!(
        alice
            .get(server.api("/me"))
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    for other in [&laptop, &phone] {
        let res = other.get(server.api("/me")).send().await.unwrap();
        expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
    }
    // Other users are not affected, and app passwords are separate credentials.
    assert!(
        bob.get(server.api("/me"))
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    let dav = server.dav_client(ADMIN, &secret);
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);

    let res = post_json(
        &server,
        &client(),
        "/session",
        json!({"username": ADMIN, "password": ADMIN_PASSWORD}),
    )
    .await;
    expect_error(res, StatusCode::UNAUTHORIZED, "invalid_credentials").await;
    server.login(ADMIN, NEW_PASSWORD).await;
    assert!(!server.logs().contains(NEW_PASSWORD));
}

#[tokio::test]
async fn signed_out_requests_are_refused() {
    let server = TestServer::start().await;
    let res = change(&server, &client(), ADMIN_PASSWORD, NEW_PASSWORD).await;
    expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
}
