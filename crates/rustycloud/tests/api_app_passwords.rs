//! App passwords for third-party clients (FR-011, research R6).

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{Value, json};

fn is_app_password(s: &str) -> bool {
    let groups: Vec<&str> = s.split('-').collect();
    groups.len() == 6
        && groups.iter().all(|g| {
            g.len() == 5
                && g.bytes()
                    .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
        })
}

#[tokio::test]
async fn create_returns_the_secret_once() {
    let (server, alice) = TestServer::with_admin().await;
    let res = post_json(
        &server,
        &alice,
        "/me/app-passwords",
        json!({"name": "Laptop – Dolphin"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let created: Value = res.json().await.unwrap();
    let secret = created["secret"].as_str().unwrap();
    assert!(is_app_password(secret), "{secret}");
    assert_eq!(created["name"], "Laptop – Dolphin");
    assert!(created["id"].is_i64());
    assert!(created["created_at"].as_str().unwrap().ends_with('Z'));
    assert!(created["last_used_at"].is_null());

    let other = server.app_password(&alice, "Phone").await;
    assert_ne!(other, secret);

    let list: Vec<Value> = alice
        .get(server.api("/me/app-passwords"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list.len(), 2);
    for item in &list {
        assert!(item.get("secret").is_none(), "secrets are never listed");
        assert!(item.get("token_hash").is_none());
    }
    let text = serde_json::to_string(&list).unwrap();
    assert!(!text.contains(secret) && !text.contains(&other));
    // Nor are they logged (FR-020).
    assert!(!server.logs().contains(secret));
}

#[tokio::test]
async fn names_are_validated() {
    let (server, alice) = TestServer::with_admin().await;
    for bad in [
        json!({"name": ""}),
        json!({"name": "   "}),
        json!({"name": "x".repeat(65)}),
        json!({}),
    ] {
        let res = post_json(&server, &alice, "/me/app-passwords", bad.clone()).await;
        assert_eq!(res.status().as_u16() / 100, 4, "{bad}: {}", res.status());
        if res.status() == StatusCode::BAD_REQUEST {
            let body: Value = res.json().await.unwrap();
            assert_eq!(body["code"], "invalid_request");
            assert!(body["message"].as_str().unwrap().contains("name"), "{body}");
        }
    }
    // 64 characters, counted as characters rather than bytes.
    let res = post_json(
        &server,
        &alice,
        "/me/app-passwords",
        json!({"name": "é".repeat(64)}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
}

#[tokio::test]
async fn revoke_and_ownership() {
    let (server, alice) = TestServer::with_admin().await;
    let bob = server.user_client("bob", "bob-password-1", None).await;
    let res = post_json(
        &server,
        &alice,
        "/me/app-passwords",
        json!({"name": "Laptop"}),
    )
    .await;
    let id = res.json::<Value>().await.unwrap()["id"].as_i64().unwrap();

    // Bob cannot see or revoke Alice's app passwords.
    let list: Vec<Value> = bob
        .get(server.api("/me/app-passwords"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list, Vec::<Value>::new());
    let res = bob
        .delete(server.api(&format!("/me/app-passwords/{id}")))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;

    let res = alice
        .delete(server.api(&format!("/me/app-passwords/{id}")))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let res = alice
        .delete(server.api(&format!("/me/app-passwords/{id}")))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
    let list: Vec<Value> = alice
        .get(server.api("/me/app-passwords"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list, Vec::<Value>::new());
}

#[tokio::test]
async fn requires_a_session() {
    let (server, _alice) = TestServer::with_admin().await;
    let anon = client();
    assert_eq!(
        anon.get(server.api("/me/app-passwords"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let res = anon
        .post(server.api("/me/app-passwords"))
        .json(&json!({"name": "x"}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn last_used_is_recorded_after_webdav_use() {
    let (server, alice) = TestServer::with_admin().await;
    let secret = server.app_password(&alice, "Laptop").await;
    let dav = server.dav_client(ADMIN, &secret);
    let res = dav
        .request("PROPFIND", "/")
        .header("depth", "0")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 207);

    let list: Vec<Value> = alice
        .get(server.api("/me/app-passwords"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let used = list[0]["last_used_at"]
        .as_str()
        .expect("last_used_at is set");
    assert!(used.ends_with('Z'));
}
