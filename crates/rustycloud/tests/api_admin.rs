//! Account administration (Story 3 scenarios 1–5, FR-013–FR-016, edge cases "Last
//! administrator" and "Deleting an account").

mod common;

use common::*;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};

const BOB_PASSWORD: &str = "bob-password-123";

async fn admin_get(server: &TestServer, client: &Client, path: &str) -> reqwest::Response {
    client.get(server.api(path)).send().await.unwrap()
}

async fn patch(server: &TestServer, client: &Client, id: i64, body: Value) -> reqwest::Response {
    client
        .patch(server.api(&format!("/admin/users/{id}")))
        .json(&body)
        .send()
        .await
        .unwrap()
}

async fn delete_user(
    server: &TestServer,
    client: &Client,
    id: i64,
    confirm: &str,
) -> reqwest::Response {
    client
        .delete(server.api(&format!("/admin/users/{id}")))
        .json(&json!({"confirm_username": confirm}))
        .send()
        .await
        .unwrap()
}

async fn reset_password(
    server: &TestServer,
    client: &Client,
    id: i64,
    new_password: &str,
) -> reqwest::Response {
    post_json(
        server,
        client,
        &format!("/admin/users/{id}/password"),
        json!({"new_password": new_password}),
    )
    .await
}

/// Creates an account through the admin API and returns the `AdminUser` body.
async fn create(server: &TestServer, admin: &Client, body: Value) -> Value {
    let res = post_json(server, admin, "/admin/users", body).await;
    assert_eq!(
        res.status(),
        StatusCode::CREATED,
        "{}",
        res.text().await.unwrap()
    );
    res.json().await.unwrap()
}

async fn list(server: &TestServer, admin: &Client) -> Vec<Value> {
    let res = admin_get(server, admin, "/admin/users").await;
    assert_eq!(res.status(), StatusCode::OK);
    res.json().await.unwrap()
}

async fn find(server: &TestServer, admin: &Client, username: &str) -> Option<Value> {
    list(server, admin)
        .await
        .into_iter()
        .find(|u| u["username"] == username)
}

async fn rows(server: &TestServer, table: &str, user_id: i64) -> i64 {
    // `table` is one of a fixed set of names in this file.
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT COUNT(*) FROM {table} WHERE user_id = ?"
    )))
    .bind(user_id)
    .fetch_one(&server.state.pool)
    .await
    .unwrap()
}

/// Admin `alice` and a regular user `bob` (created through the API) with his signed-in client.
async fn with_bob(quota: Option<i64>) -> (TestServer, Client, i64, Client) {
    let (server, alice) = TestServer::with_admin().await;
    let bob = create(
        &server,
        &alice,
        json!({"username": "bob", "password": BOB_PASSWORD, "quota_bytes": quota}),
    )
    .await;
    let id = bob["id"].as_i64().unwrap();
    let bob_client = server.login("bob", BOB_PASSWORD).await;
    (server, alice, id, bob_client)
}

#[tokio::test]
async fn only_admins_reach_admin_routes() {
    let (server, _alice, bob_id, bob) = with_bob(None).await;
    let alice_id = 1;

    let checks = [
        bob.get(server.api("/admin/users")).send().await.unwrap(),
        bob.post(server.api("/admin/users"))
            .json(&json!({"username": "eve", "password": "eve-password-1"}))
            .send()
            .await
            .unwrap(),
        patch(&server, &bob, bob_id, json!({"quota_bytes": null})).await,
        patch(&server, &bob, alice_id, json!({"enabled": false})).await,
        delete_user(&server, &bob, alice_id, ADMIN).await,
        reset_password(&server, &bob, alice_id, "bob-owns-alice-now").await,
    ];
    for res in checks {
        expect_error(res, StatusCode::FORBIDDEN, "forbidden").await;
    }
    // Nothing changed: bob created no account.
    let eve: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE username = 'eve'")
        .fetch_one(&server.state.pool)
        .await
        .unwrap();
    assert_eq!(eve, 0);

    // Signed out: 401, not 403.
    let anon = client();
    let res = anon.get(server.api("/admin/users")).send().await.unwrap();
    expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
}

#[tokio::test]
async fn admin_creates_accounts_with_validation() {
    let (server, alice) = TestServer::with_admin().await;

    // Story 3 scenario 1: no self-service sign-up exists; the admin creates accounts.
    let bob = create(
        &server,
        &alice,
        json!({"username": "bob", "password": BOB_PASSWORD, "quota_bytes": 100_000_000}),
    )
    .await;
    assert!(bob["id"].as_i64().unwrap() > 1);
    assert_eq!(bob["username"], "bob");
    assert_eq!(bob["role"], "user", "role defaults to user");
    assert_eq!(bob["enabled"], true);
    assert_eq!(bob["quota_bytes"], 100_000_000);
    assert_eq!(bob["used_bytes"], 0);
    assert!(bob["created_at"].as_str().unwrap().ends_with('Z'));
    assert!(server.files_dir("bob").is_dir());
    assert!(server.trash_dir("bob").is_dir());
    let me = me(&server, &server.login("bob", BOB_PASSWORD).await).await;
    assert_eq!(me["username"], "bob");
    assert_eq!(me["role"], "user");

    let carol = create(
        &server,
        &alice,
        json!({"username": "carol", "password": "carol-password-1", "role": "admin"}),
    )
    .await;
    assert_eq!(carol["role"], "admin");
    assert_eq!(carol["quota_bytes"], Value::Null);

    for (body, what) in [
        (
            json!({"username": "Bad Name", "password": BOB_PASSWORD}),
            "username:",
        ),
        (
            json!({"username": "../x", "password": BOB_PASSWORD}),
            "username:",
        ),
        (
            json!({"username": "dave", "password": "short"}),
            "password:",
        ),
        (
            json!({"username": "dave", "password": "x".repeat(257)}),
            "password:",
        ),
        (
            json!({"username": "dave", "password": BOB_PASSWORD, "quota_bytes": 0}),
            "quota_bytes:",
        ),
        (
            json!({"username": "dave", "password": BOB_PASSWORD, "quota_bytes": -5}),
            "quota_bytes:",
        ),
        (
            json!({"username": "dave", "password": BOB_PASSWORD, "role": "root"}),
            "role:",
        ),
    ] {
        let res = post_json(&server, &alice, "/admin/users", body.clone()).await;
        let err = expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;
        assert!(
            err["message"].as_str().unwrap().contains(what),
            "{body}: {err}"
        );
    }
    assert!(!server.data_dir.path().join("users/dave").exists());

    let res = post_json(
        &server,
        &alice,
        "/admin/users",
        json!({"username": "bob", "password": BOB_PASSWORD}),
    )
    .await;
    expect_error(res, StatusCode::CONFLICT, "already_exists").await;

    // The password never appears in the logs.
    assert!(!server.logs().contains(BOB_PASSWORD));
}

#[tokio::test]
async fn list_shows_every_account_with_usage() {
    let (server, alice, bob_id, bob) = with_bob(Some(1_000_000)).await;
    upload(&server, &bob, "/a.bin", vec![1u8; 1500]).await;
    upload(&server, &bob, "/dir/b.bin", vec![2u8; 500]).await;
    upload(&server, &alice, "/x.bin", vec![3u8; 10]).await;

    let users = list(&server, &alice).await;
    let names: Vec<&str> = users
        .iter()
        .map(|u| u["username"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["alice", "bob"]);
    let bob_row = &users[1];
    assert_eq!(bob_row["id"], bob_id);
    assert_eq!(bob_row["used_bytes"], 2000);
    assert_eq!(bob_row["quota_bytes"], 1_000_000);
    assert_eq!(bob_row["enabled"], true);
    assert_eq!(users[0]["used_bytes"], 10);
    assert_eq!(users[0]["role"], "admin");
    // `/me` reports the same number.
    assert_eq!(me(&server, &bob).await["used_bytes"], 2000);
    // Never the password hash.
    let text = serde_json::to_string(&users).unwrap();
    assert!(!text.contains("argon2") && !text.contains("password"));
}

#[tokio::test]
async fn uploads_past_the_limit_are_refused_and_existing_files_stay() {
    let (server, alice, _bob_id, bob) = with_bob(Some(1000)).await;
    upload(&server, &bob, "/keep.bin", vec![7u8; 600]).await;

    // Story 3 scenario 3: the message states usage and limit.
    let res = put(&server, &bob, "/more.bin", vec![8u8; 600]).await;
    let err = expect_error(res, StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded").await;
    assert_eq!(
        err["message"], "Storage limit reached: 600 B of 1 KB used.",
        "{err}"
    );
    assert!(!server.files_dir("bob").join("more.bin").exists());
    assert_eq!(
        std::fs::read(server.files_dir("bob").join("keep.bin")).unwrap(),
        vec![7u8; 600]
    );
    // Replacing a file counts only the difference; a copy counts in full.
    let res = bob
        .put(server.api("/content/keep.bin?conflict=replace"))
        .body(vec![9u8; 900])
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success(), "{}", res.status());
    let res = post_json(
        &server,
        &bob,
        "/copy",
        json!({"from": "/keep.bin", "to": "/copy.bin"}),
    )
    .await;
    expect_error(res, StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded").await;
    assert!(!server.files_dir("bob").join("copy.bin").exists());

    // WebDAV is refused the same way (507, RFC 4331).
    let secret = server.app_password(&bob, "laptop").await;
    let dav = server.dav_client("bob", &secret);
    let res = dav
        .request("PUT", "/dav-more.bin")
        .body(vec![1u8; 200])
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::INSUFFICIENT_STORAGE);
    assert!(!server.files_dir("bob").join("dav-more.bin").exists());
    assert!(
        server
            .uploads_dir("bob")
            .read_dir()
            .unwrap()
            .next()
            .is_none()
    );
    // `/me`, the admin list and the WebDAV quota properties report the same usage.
    let res = dav
        .request("PROPFIND", "/")
        .header("Depth", "0")
        .body(r#"<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:quota-used-bytes/><D:quota-available-bytes/></D:prop></D:propfind>"#)
        .send()
        .await
        .unwrap();
    let props = res.text().await.unwrap();
    assert_eq!(me(&server, &bob).await["used_bytes"], 900);
    assert_eq!(
        find(&server, &alice, "bob").await.unwrap()["used_bytes"],
        900
    );
    assert!(props.contains(">900<"), "quota-used-bytes: {props}");
    assert!(props.contains(">100<"), "quota-available-bytes: {props}");
}

#[tokio::test]
async fn limit_changes_apply_at_once() {
    let (server, alice, bob_id, bob) = with_bob(Some(1000)).await;
    upload(&server, &bob, "/keep.bin", vec![7u8; 900]).await;

    // Raising the limit applies at once; removing it makes the account unlimited.
    let res = patch(&server, &alice, bob_id, json!({"quota_bytes": 2000})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let row: Value = res.json().await.unwrap();
    assert_eq!(row["quota_bytes"], 2000);
    assert_eq!(row["used_bytes"], 900);
    upload(&server, &bob, "/more.bin", vec![8u8; 600]).await;
    let res = put(&server, &bob, "/big.bin", vec![1u8; 1000]).await;
    expect_error(res, StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded").await;
    let res = patch(&server, &alice, bob_id, json!({"quota_bytes": null})).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.json::<Value>().await.unwrap()["quota_bytes"],
        Value::Null
    );
    upload(&server, &bob, "/big.bin", vec![1u8; 1000]).await;

    // Lowering the limit below current usage keeps every file, and refuses new bytes.
    let res = patch(&server, &alice, bob_id, json!({"quota_bytes": 100})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = put(&server, &bob, "/one.bin", vec![1u8; 1]).await;
    let err = expect_error(res, StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded").await;
    assert_eq!(
        err["message"],
        "Storage limit reached: 2.5 KB of 100 B used."
    );
    assert_eq!(
        names(&server, &bob, "/").await,
        ["big.bin", "keep.bin", "more.bin"]
    );
    // Deleting and restoring is still possible at the limit.
    let res = post_json(&server, &bob, "/delete", json!({"paths": ["/more.bin"]})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let trash: Value = bob
        .get(server.api("/trash"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = trash.as_array().unwrap()[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let res = bob
        .post(server.api(&format!("/trash/{id}/restore")))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

#[tokio::test]
async fn patch_validates_and_changes_only_given_fields() {
    let (server, alice, bob_id, _bob) = with_bob(Some(5000)).await;
    let res = patch(&server, &alice, bob_id, json!({"quota_bytes": 0})).await;
    expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;
    let res = patch(&server, &alice, bob_id, json!({"role": "root"})).await;
    expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;
    let res = patch(&server, &alice, 9999, json!({"enabled": false})).await;
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;

    // Only `role` is given: enabled and quota stay as they were.
    let res = patch(&server, &alice, bob_id, json!({"role": "admin"})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let row: Value = res.json().await.unwrap();
    assert_eq!(row["role"], "admin");
    assert_eq!(row["quota_bytes"], 5000);
    assert_eq!(row["enabled"], true);
    let res = patch(&server, &alice, bob_id, json!({})).await;
    assert_eq!(res.json::<Value>().await.unwrap()["quota_bytes"], 5000);
}

#[tokio::test]
async fn disabling_ends_web_and_webdav_access_at_once_and_keeps_files() {
    let (server, alice, bob_id, bob) = with_bob(None).await;
    upload(&server, &bob, "/notes.txt", "bob's notes").await;
    let secret = server.app_password(&bob, "phone").await;
    let dav = server.dav_client("bob", &secret);
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);
    let second_session = server.login("bob", BOB_PASSWORD).await;

    // Story 3 scenario 4.
    let res = patch(&server, &alice, bob_id, json!({"enabled": false})).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.json::<Value>().await.unwrap()["enabled"], false);

    for c in [&bob, &second_session] {
        let res = c.get(server.api("/me")).send().await.unwrap();
        expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
    }
    assert_eq!(
        dav.send("PROPFIND", "/").await.status(),
        StatusCode::UNAUTHORIZED
    );
    let res = post_json(
        &server,
        &client(),
        "/session",
        json!({"username": "bob", "password": BOB_PASSWORD}),
    )
    .await;
    expect_error(res, StatusCode::UNAUTHORIZED, "invalid_credentials").await;
    assert_eq!(rows(&server, "sessions", bob_id).await, 0, "sessions ended");
    assert_eq!(
        rows(&server, "app_passwords", bob_id).await,
        1,
        "app passwords kept"
    );
    assert_eq!(
        std::fs::read_to_string(server.files_dir("bob").join("notes.txt")).unwrap(),
        "bob's notes"
    );
    assert_eq!(
        find(&server, &alice, "bob").await.unwrap()["enabled"],
        false
    );

    // Re-enabled: the password and the kept app password work again.
    let res = patch(&server, &alice, bob_id, json!({"enabled": true})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let bob = server.login("bob", BOB_PASSWORD).await;
    assert_eq!(names(&server, &bob, "/").await, ["notes.txt"]);
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);
}

#[tokio::test]
async fn admin_password_reset_ends_sessions() {
    let (server, alice, bob_id, bob) = with_bob(None).await;
    let secret = server.app_password(&bob, "laptop").await;
    let new_password = "bob-new-password-9";

    let res = reset_password(&server, &alice, bob_id, "short").await;
    expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;
    let res = reset_password(&server, &alice, 9999, new_password).await;
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;

    // Story 3 scenario 5.
    let res = reset_password(&server, &alice, bob_id, new_password).await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let res = bob.get(server.api("/me")).send().await.unwrap();
    expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
    let res = post_json(
        &server,
        &client(),
        "/session",
        json!({"username": "bob", "password": BOB_PASSWORD}),
    )
    .await;
    expect_error(res, StatusCode::UNAUTHORIZED, "invalid_credentials").await;
    let bob = server.login("bob", new_password).await;
    assert_eq!(me(&server, &bob).await["username"], "bob");
    // App passwords are separate credentials and keep working.
    let dav = server.dav_client("bob", &secret);
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);
    // The admin's own session is untouched.
    assert!(
        alice
            .get(server.api("/me"))
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    assert!(!server.logs().contains(new_password));
}

#[tokio::test]
async fn deleting_needs_confirmation_and_removes_everything() {
    let (server, alice, bob_id, bob) = with_bob(None).await;
    upload(&server, &bob, "/keep.txt", "k").await;
    upload(&server, &bob, "/gone.txt", "g").await;
    let res = post_json(&server, &bob, "/delete", json!({"paths": ["/gone.txt"]})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let secret = server.app_password(&bob, "laptop").await;
    let dav = server.dav_client("bob", &secret);
    assert_eq!(rows(&server, "trash_entries", bob_id).await, 1);

    let res = delete_user(&server, &alice, bob_id, "Bob").await;
    expect_error(res, StatusCode::BAD_REQUEST, "confirmation_mismatch").await;
    let res = alice
        .delete(server.api(&format!("/admin/users/{bob_id}")))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert!(
        server.files_dir("bob").join("keep.txt").exists(),
        "nothing deleted yet"
    );
    assert!(find(&server, &alice, "bob").await.is_some());

    let res = delete_user(&server, &alice, bob_id, "bob").await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert!(!server.data_dir.path().join("users/bob").exists());
    for table in ["sessions", "app_passwords", "trash_entries"] {
        assert_eq!(rows(&server, table, bob_id).await, 0, "{table}");
    }
    assert!(find(&server, &alice, "bob").await.is_none());
    let res = bob.get(server.api("/me")).send().await.unwrap();
    expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
    assert_eq!(
        dav.send("PROPFIND", "/").await.status(),
        StatusCode::UNAUTHORIZED
    );
    let res = delete_user(&server, &alice, bob_id, "bob").await;
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;

    // The name can be used again, for a fresh empty account.
    let bob2 = create(
        &server,
        &alice,
        json!({"username": "bob", "password": BOB_PASSWORD}),
    )
    .await;
    assert_ne!(bob2["id"], bob_id);
    assert_eq!(bob2["used_bytes"], 0);
    let bob2 = server.login("bob", BOB_PASSWORD).await;
    assert_eq!(names(&server, &bob2, "/").await, Vec::<String>::new());
    let trash: Value = bob2
        .get(server.api("/trash"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(trash, json!([]));
}

#[tokio::test]
async fn the_last_enabled_admin_is_protected() {
    let (server, alice) = TestServer::with_admin().await;
    let alice_id = me(&server, &alice).await["id"].as_i64().unwrap();

    for body in [json!({"enabled": false}), json!({"role": "user"})] {
        let res = patch(&server, &alice, alice_id, body.clone()).await;
        expect_error(res, StatusCode::CONFLICT, "last_admin").await;
    }
    let res = delete_user(&server, &alice, alice_id, ADMIN).await;
    expect_error(res, StatusCode::CONFLICT, "last_admin").await;
    // Harmless changes to the last admin still work.
    let res = patch(
        &server,
        &alice,
        alice_id,
        json!({"quota_bytes": 10_000, "enabled": true, "role": "admin"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);

    // A disabled admin does not count.
    let carol = create(
        &server,
        &alice,
        json!({"username": "carol", "password": "carol-password-1", "role": "admin"}),
    )
    .await;
    let carol_id = carol["id"].as_i64().unwrap();
    let res = patch(&server, &alice, carol_id, json!({"enabled": false})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = patch(&server, &alice, alice_id, json!({"role": "user"})).await;
    expect_error(res, StatusCode::CONFLICT, "last_admin").await;

    // With a second enabled admin, alice may step down.
    let res = patch(&server, &alice, carol_id, json!({"enabled": true})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = patch(&server, &alice, alice_id, json!({"role": "user"})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let res = alice.get(server.api("/admin/users")).send().await.unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "forbidden").await;

    // Now carol is the last one.
    let carol = server.login("carol", "carol-password-1").await;
    let res = patch(&server, &carol, carol_id, json!({"enabled": false})).await;
    expect_error(res, StatusCode::CONFLICT, "last_admin").await;
    let res = delete_user(&server, &carol, carol_id, "carol").await;
    expect_error(res, StatusCode::CONFLICT, "last_admin").await;
    // Deleting a regular user (alice, now) is fine.
    let res = delete_user(&server, &carol, alice_id, ADMIN).await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}
