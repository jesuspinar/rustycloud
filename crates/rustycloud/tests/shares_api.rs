//! Spec 008: the owner's share-link API (`/api/v1/shares…`), `Entry.shared` and
//! `Me.public_links`.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{Value, json};

async fn shares(server: &TestServer, client: &reqwest::Client) -> Value {
    let res = client.get(server.api("/shares")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    res.json().await.unwrap()
}

// ── Story 1 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn create_list_and_revoke_links() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Holiday 2026/a.jpg", "a").await;
    upload(&server, &alice, "/big.bin", "b").await;

    let folder = share(&server, &alice, "/Holiday 2026").await;
    let token = token_of(&folder);
    assert_eq!(token.len(), 43);
    assert_eq!(folder["url"], format!("/s/{token}"));
    assert_eq!(folder["path"], "/Holiday 2026");
    assert_eq!(folder["name"], "Holiday 2026");
    assert_eq!(folder["kind"], "folder");
    assert_eq!(folder["state"], "active");
    assert_eq!(folder["has_password"], false);
    assert_eq!(folder["allow_upload"], false);
    assert_eq!(folder["expires_at"], Value::Null);
    assert_eq!(folder["last_opened_at"], Value::Null);
    assert!(folder["created_at"].as_str().unwrap().ends_with('Z'));
    assert!(folder.get("token").is_none() && folder.get("password_hash").is_none());

    let file = share(&server, &alice, "/big.bin").await;
    assert_eq!(file["kind"], "file");
    // Several links per item (FR-002).
    let second = share(&server, &alice, "/Holiday 2026").await;
    assert_ne!(token_of(&second), token);

    let list = shares(&server, &alice).await;
    assert_eq!(list["sharing_enabled"], true);
    let ids: Vec<i64> = list["shares"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_i64().unwrap())
        .collect();
    assert_eq!(
        ids,
        [
            second["id"].as_i64().unwrap(),
            file["id"].as_i64().unwrap(),
            folder["id"].as_i64().unwrap()
        ],
        "newest first"
    );

    let res = alice
        .delete(server.api(&format!("/shares/{}", folder["id"])))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        shares(&server, &alice).await["shares"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let res = alice
        .delete(server.api(&format!("/shares/{}", folder["id"])))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
}

#[tokio::test]
async fn create_refuses_root_missing_and_bad_input() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/a.txt", "a").await;
    let post = |body: Value| alice.post(server.api("/shares")).json(&body).send();

    expect_error(
        post(json!({"path": "/"})).await.unwrap(),
        StatusCode::BAD_REQUEST,
        "invalid_request",
    )
    .await;
    expect_error(
        post(json!({"path": "/nope"})).await.unwrap(),
        StatusCode::NOT_FOUND,
        "not_found",
    )
    .await;
    expect_error(
        post(json!({"path": "a.txt"})).await.unwrap(),
        StatusCode::BAD_REQUEST,
        "invalid_path",
    )
    .await;
    expect_error(
        post(json!({"path": "/../x"})).await.unwrap(),
        StatusCode::BAD_REQUEST,
        "invalid_path",
    )
    .await;
    expect_error(
        post(json!({})).await.unwrap(),
        StatusCode::BAD_REQUEST,
        "invalid_request",
    )
    .await;
    // Unauthenticated.
    let res = client()
        .post(server.api("/shares"))
        .json(&json!({"path": "/a.txt"}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::UNAUTHORIZED, "unauthenticated").await;
}

#[tokio::test]
async fn links_are_per_owner() {
    let (server, alice) = TestServer::with_admin().await;
    let bob = server.user_client("bob", "bob-password-1", None).await;
    upload(&server, &alice, "/a.txt", "alice").await;
    upload(&server, &bob, "/a.txt", "bob").await;
    let a = share(&server, &alice, "/a.txt").await;
    // Bob's `/a.txt` is his own file.
    let b = share(&server, &bob, "/a.txt").await;
    let res = visit(&server, &visitor(), &token_of(&b), "/content/").await;
    assert_eq!(res.text().await.unwrap(), "bob");

    assert_eq!(
        shares(&server, &bob).await["shares"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    for (method, ok) in [
        ("DELETE", StatusCode::NOT_FOUND),
        ("PATCH", StatusCode::NOT_FOUND),
    ] {
        let res = bob
            .request(
                method.parse().unwrap(),
                server.api(&format!("/shares/{}", a["id"])),
            )
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        expect_error(res, ok, "not_found").await;
    }
}

#[tokio::test]
async fn listings_mark_items_with_active_links() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Photos/a.jpg", "a").await;
    upload(&server, &alice, "/Photos/b.jpg", "b").await;
    upload(&server, &alice, "/notes.txt", "n").await;
    share(&server, &alice, "/Photos").await;
    share(&server, &alice, "/Photos/a.jpg").await;

    let root: Value = tree(&server, &alice, "/").await.json().await.unwrap();
    let shared = |v: &Value, name: &str| {
        v["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["name"] == name)
            .unwrap()["shared"]
            .clone()
    };
    assert_eq!(shared(&root, "Photos"), true);
    assert_eq!(shared(&root, "notes.txt"), false);
    let photos: Value = tree(&server, &alice, "/Photos").await.json().await.unwrap();
    assert_eq!(shared(&photos, "a.jpg"), true);
    assert_eq!(shared(&photos, "b.jpg"), false);
}

// ── Story 2 ────────────────────────────────────────────────────────────────────────────────

fn find<'a>(list: &'a Value, id: &Value) -> &'a Value {
    list["shares"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == *id)
        .unwrap()
}

#[tokio::test]
async fn the_list_shows_states_and_last_opened_times() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Holiday/a.jpg", "a").await;
    upload(&server, &alice, "/big.bin", "b").await;
    upload(&server, &alice, "/gone.txt", "g").await;
    let opened = share(&server, &alice, "/Holiday").await;
    let in_an_hour =
        rustycloud_core::clock::format_rfc3339(server.clock.now() + time::Duration::hours(1));
    let expiring = create_share(
        &server,
        &alice,
        json!({"path": "/big.bin", "expires_at": in_an_hour}),
    )
    .await;
    let gone = share(&server, &alice, "/gone.txt").await;
    let t = token_of(&opened);

    let list = shares(&server, &alice).await;
    assert_eq!(find(&list, &opened["id"])["last_opened_at"], Value::Null);

    // Opening the share page records the time; files and listings do not.
    let v = visitor();
    for tail in ["/tree/", "/content/a.jpg", "/archive"] {
        assert_eq!(visit(&server, &v, &t, tail).await.status(), StatusCode::OK);
    }
    let list = shares(&server, &alice).await;
    assert_eq!(find(&list, &opened["id"])["last_opened_at"], Value::Null);
    assert_eq!(visit(&server, &v, &t, "").await.status(), StatusCode::OK);
    let first = shares(&server, &alice).await;
    let first = find(&first, &opened["id"])["last_opened_at"].clone();
    assert!(first.is_string());
    // At most once a minute.
    server.advance_clock(std::time::Duration::from_secs(30));
    visit(&server, &v, &t, "").await;
    let list = shares(&server, &alice).await;
    assert_eq!(find(&list, &opened["id"])["last_opened_at"], first);
    server.advance_clock(std::time::Duration::from_secs(31));
    visit(&server, &v, &t, "").await;
    let list = shares(&server, &alice).await;
    assert_ne!(find(&list, &opened["id"])["last_opened_at"], first);

    // Expired, and item unavailable.
    std::fs::remove_file(server.files_dir(ADMIN).join("gone.txt")).unwrap();
    server.advance_clock(std::time::Duration::from_hours(2));
    let list = shares(&server, &alice).await;
    assert_eq!(find(&list, &expiring["id"])["state"], "expired");
    assert_eq!(find(&list, &expiring["id"])["expires_at"], in_an_hour);
    assert_eq!(find(&list, &gone["id"])["state"], "unavailable");
    assert_eq!(find(&list, &opened["id"])["state"], "active");
    // Copy again: the same address every time.
    assert_eq!(find(&list, &opened["id"])["url"], opened["url"]);
}

#[tokio::test]
async fn urls_use_public_url_when_configured() {
    let server =
        TestServer::start_with(|c| c.public_url = Some("https://cloud.example.com".into())).await;
    let alice = server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
    upload(&server, &alice, "/a.txt", "a").await;
    let s = share(&server, &alice, "/a.txt").await;
    assert_eq!(
        s["url"],
        format!("https://cloud.example.com/s/{}", token_of(&s))
    );
}

// ── Story 3 ────────────────────────────────────────────────────────────────────────────────

async fn patch(
    server: &TestServer,
    client: &reqwest::Client,
    id: &Value,
    body: Value,
) -> reqwest::Response {
    client
        .patch(server.api(&format!("/shares/{id}")))
        .json(&body)
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn expiry_and_password_can_be_set_changed_and_removed() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/a.txt", "a").await;
    let s = share(&server, &alice, "/a.txt").await;
    let id = &s["id"];
    let future =
        rustycloud_core::clock::format_rfc3339(server.clock.now() + time::Duration::days(2));
    let past =
        rustycloud_core::clock::format_rfc3339(server.clock.now() - time::Duration::seconds(5));

    let v: Value = patch(&server, &alice, id, json!({"expires_at": future}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(v["expires_at"], future);
    assert_eq!(v["has_password"], false, "absent fields stay unchanged");
    expect_error(
        patch(&server, &alice, id, json!({"expires_at": past})).await,
        StatusCode::BAD_REQUEST,
        "invalid_request",
    )
    .await;
    expect_error(
        patch(&server, &alice, id, json!({"expires_at": "tomorrow"})).await,
        StatusCode::BAD_REQUEST,
        "invalid_request",
    )
    .await;

    expect_error(
        patch(&server, &alice, id, json!({"password": "123456789"})).await,
        StatusCode::BAD_REQUEST,
        "invalid_request",
    )
    .await;
    let res = patch(&server, &alice, id, json!({"password": "1234567890"})).await;
    assert_eq!(res.status(), StatusCode::OK);
    let text = res.text().await.unwrap();
    assert!(
        !text.contains("1234567890") && !text.contains("argon2"),
        "{text}"
    );
    let v: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(v["has_password"], true);
    assert_eq!(v["expires_at"], future);

    let v: Value = patch(
        &server,
        &alice,
        id,
        json!({"password": null, "expires_at": null}),
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(v["has_password"], false);
    assert_eq!(v["expires_at"], Value::Null);

    // Both can be given when creating.
    let c = create_share(
        &server,
        &alice,
        json!({"path": "/a.txt", "password": "correct horse battery", "expires_at": future}),
    )
    .await;
    assert_eq!(c["has_password"], true);
    assert_eq!(c["expires_at"], future);
    let list = shares(&server, &alice).await.to_string();
    assert!(!list.contains("correct horse") && !list.contains("argon2"));
}

// ── Story 4 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn uploads_are_a_per_link_choice_for_folders_only() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Drop/.keep", "").await;
    upload(&server, &alice, "/a.txt", "a").await;
    let folder = share(&server, &alice, "/Drop").await;
    let file = share(&server, &alice, "/a.txt").await;
    assert_eq!(folder["allow_upload"], false, "off for new links");

    let v: Value = patch(
        &server,
        &alice,
        &folder["id"],
        json!({"allow_upload": true}),
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(v["allow_upload"], true);
    let v: Value = patch(
        &server,
        &alice,
        &folder["id"],
        json!({"allow_upload": false}),
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(v["allow_upload"], false);
    expect_error(
        patch(&server, &alice, &file["id"], json!({"allow_upload": true})).await,
        StatusCode::BAD_REQUEST,
        "invalid_request",
    )
    .await;
    let res = alice
        .post(server.api("/shares"))
        .json(&json!({"path": "/a.txt", "allow_upload": true}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::BAD_REQUEST, "invalid_request").await;
    let c = create_share(
        &server,
        &alice,
        json!({"path": "/Drop", "allow_upload": true}),
    )
    .await;
    assert_eq!(c["allow_upload"], true);
}

// ── Story 5 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn the_operator_switch_turns_links_off_and_back_on() {
    // Links made while sharing is on…
    let server = TestServer::start().await;
    let alice = server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
    upload(&server, &alice, "/Holiday/a.txt", "a").await;
    let s = share(&server, &alice, "/Holiday").await;
    let t = token_of(&s);
    assert_eq!(me(&server, &alice).await["public_links"], true);
    let data_dir = server.data_dir.path().to_path_buf();
    // Keep the directory; restart on it with sharing off.
    let kept = tempfile::tempdir().unwrap();
    let copy = kept.path().join("data");
    copy_dir(&data_dir, &copy);
    drop(server);

    let off = TestServer::start_with(|c| {
        c.data_dir = copy.clone();
        c.sharing.public_links = false;
    })
    .await;
    let alice = off.login(ADMIN, ADMIN_PASSWORD).await;
    assert_eq!(me(&off, &alice).await["public_links"], false);
    let res = alice
        .post(off.api("/shares"))
        .json(&json!({"path": "/Holiday"}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "sharing_disabled").await;
    let list = shares(&off, &alice).await;
    assert_eq!(list["sharing_enabled"], false);
    assert_eq!(
        list["shares"].as_array().unwrap().len(),
        1,
        "links are kept and listed"
    );
    let reference = comparable(visit(&off, &visitor(), &random_token(), "").await).await;
    for tail in ["", "/tree/", "/content/a.txt"] {
        assert_eq!(
            comparable(visit(&off, &visitor(), &t, tail).await).await,
            reference,
            "{tail}"
        );
    }
    drop(off);
    // The stopped server's aborted tasks release the data directory once the runtime drops them.
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;

    // …work again with the same address once it is back on.
    let on = TestServer::start_with(|c| c.data_dir = copy.clone()).await;
    let res = visit(&on, &visitor(), &t, "/content/a.txt").await;
    assert_eq!(res.text().await.unwrap(), "a");
}

/// Copies a stopped server's data directory (minus its lock file).
fn copy_dir(from: &std::path::Path, to: &std::path::Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let target = to.join(e.file_name());
        let md = std::fs::symlink_metadata(e.path()).unwrap();
        if md.is_dir() {
            copy_dir(&e.path(), &target);
        } else if md.is_file() && e.file_name() != "rustycloud.lock" {
            std::fs::copy(e.path(), &target).unwrap();
        }
    }
}
