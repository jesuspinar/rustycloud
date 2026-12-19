//! Spec 008 FR-022–FR-024 and Edge Cases: links follow moves and renames within rustycloud,
//! end for good when their item goes to the trash, and never serve another item that later
//! appears at the same place.

mod common;

use common::*;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};

async fn status(server: &TestServer, token: &str, tail: &str) -> StatusCode {
    visit(server, &visitor(), token, tail).await.status()
}

async fn body(server: &TestServer, token: &str, tail: &str) -> String {
    let res = visit(server, &visitor(), token, tail).await;
    assert_eq!(res.status(), StatusCode::OK, "{tail}");
    res.text().await.unwrap()
}

async fn info_name(server: &TestServer, token: &str) -> String {
    let v: Value = serde_json::from_str(&body(server, token, "").await).unwrap();
    v["name"].as_str().unwrap().to_string()
}

async fn move_item(
    server: &TestServer,
    alice: &Client,
    from: &str,
    to: &str,
    conflict: &str,
) -> Value {
    let res = post_json(
        server,
        alice,
        "/move",
        json!({"from": from, "to": to, "conflict": conflict}),
    )
    .await;
    assert!(
        res.status().is_success(),
        "move {from} → {to}: {}",
        res.status()
    );
    res.json().await.unwrap()
}

async fn trash(server: &TestServer, alice: &Client, path: &str) -> String {
    let v: Value = post_json(server, alice, "/delete", json!({"paths": [path]}))
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(v["failed"].as_array().unwrap().len(), 0, "{v}");
    v["trashed"][0]["id"].as_str().unwrap().to_string()
}

async fn share_states(server: &TestServer, alice: &Client) -> Vec<(String, String)> {
    let v: Value = alice
        .get(server.api("/shares"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    v["shares"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["path"].as_str().unwrap().to_string(),
                s["state"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

#[tokio::test]
async fn links_follow_renames_and_moves() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Holiday/a.txt", "a").await;
    upload(&server, &alice, "/Docs/report.txt", "report").await;
    upload(&server, &alice, "/Archive/.keep", "").await;
    let folder = token_of(&share(&server, &alice, "/Holiday").await);
    let file = token_of(&share(&server, &alice, "/Docs/report.txt").await);

    // Rename through the web API: same address, new name.
    move_item(&server, &alice, "/Holiday", "/Holiday (old)", "fail").await;
    assert_eq!(info_name(&server, &folder).await, "Holiday (old)");
    assert_eq!(body(&server, &folder, "/content/a.txt").await, "a");

    // Move through WebDAV.
    let dav = server.dav_client(ADMIN, &server.app_password(&alice, "dav").await);
    let res = dav
        .request("MOVE", "/Holiday%20(old)")
        .header("destination", dav.url("/Archive/Holiday"))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success(), "{}", res.status());
    assert_eq!(info_name(&server, &folder).await, "Holiday");
    assert_eq!(body(&server, &folder, "/content/a.txt").await, "a");

    // Moving a parent folder moves the link inside it.
    move_item(&server, &alice, "/Docs", "/Archive/Docs", "fail").await;
    assert_eq!(body(&server, &file, "/content/").await, "report");

    // `keep_both` follows the final name.
    upload(&server, &alice, "/Elsewhere/report.txt", "other").await;
    let moved = move_item(
        &server,
        &alice,
        "/Archive/Docs/report.txt",
        "/Elsewhere/report.txt",
        "keep_both",
    )
    .await;
    assert_eq!(moved["path"], "/Elsewhere/report (1).txt");
    assert_eq!(body(&server, &file, "/content/").await, "report");
    assert_eq!(info_name(&server, &file).await, "report (1).txt");

    let mut states = share_states(&server, &alice).await;
    states.sort();
    assert_eq!(
        states,
        [
            ("/Archive/Holiday".to_string(), "active".to_string()),
            (
                "/Elsewhere/report (1).txt".to_string(),
                "active".to_string()
            )
        ]
    );
}

#[tokio::test]
async fn trashing_ends_links_for_good() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Holiday/a.txt", "a").await;
    upload(&server, &alice, "/Holiday/Day 2/b.txt", "b").await;
    upload(&server, &alice, "/Other/x.txt", "x").await;
    let folder = token_of(&share(&server, &alice, "/Holiday").await);
    let inner = token_of(&share(&server, &alice, "/Holiday/Day 2/b.txt").await);
    let other = token_of(&share(&server, &alice, "/Other").await);

    let id = trash(&server, &alice, "/Holiday").await;
    for t in [&folder, &inner] {
        assert_eq!(status(&server, t, "").await, StatusCode::NOT_FOUND);
    }
    assert_eq!(
        status(&server, &other, "").await,
        StatusCode::OK,
        "siblings keep their links"
    );
    assert_eq!(
        share_states(&server, &alice).await,
        [("/Other".to_string(), "active".to_string())]
    );

    // Restoring does not bring them back, and neither does a new item at the same path.
    let res = alice
        .post(server.api(&format!("/trash/{id}/restore")))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
    assert_eq!(status(&server, &folder, "").await, StatusCode::NOT_FOUND);
    assert_eq!(
        status(&server, &inner, "/content/").await,
        StatusCode::NOT_FOUND
    );
    upload(&server, &alice, "/New/n.txt", "n").await;
    move_item(&server, &alice, "/Holiday", "/Holiday-restored", "fail").await;
    move_item(&server, &alice, "/New", "/Holiday", "fail").await;
    assert_eq!(
        status(&server, &folder, "/tree/").await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn replaced_items_never_inherit_links() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/shared.txt", "shared").await;
    upload(&server, &alice, "/other.txt", "other").await;
    upload(&server, &alice, "/dav-target.txt", "dav target").await;
    upload(&server, &alice, "/dav-source.txt", "dav source").await;
    let t = token_of(&share(&server, &alice, "/shared.txt").await);
    let dav_t = token_of(&share(&server, &alice, "/dav-target.txt").await);

    // A `replace` move onto the shared item trashes it first: the link ends.
    move_item(&server, &alice, "/other.txt", "/shared.txt", "replace").await;
    assert_eq!(
        status(&server, &t, "/content/").await,
        StatusCode::NOT_FOUND
    );

    // WebDAV MOVE with Overwrite: T, the same.
    let dav = server.dav_client(ADMIN, &server.app_password(&alice, "dav").await);
    let res = dav
        .request("MOVE", "/dav-source.txt")
        .header("destination", dav.url("/dav-target.txt"))
        .header("overwrite", "T")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success(), "{}", res.status());
    assert_eq!(
        status(&server, &dav_t, "/content/").await,
        StatusCode::NOT_FOUND
    );

    // WebDAV DELETE.
    upload(&server, &alice, "/gone.txt", "g").await;
    let gone = token_of(&share(&server, &alice, "/gone.txt").await);
    assert_eq!(
        dav.send("DELETE", "/gone.txt").await.status(),
        StatusCode::NO_CONTENT
    );
    upload(&server, &alice, "/gone.txt", "a new file").await;
    assert_eq!(
        status(&server, &gone, "/content/").await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn new_contents_are_served_by_the_same_link() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/notes.txt", "v1").await;
    let t = token_of(&share(&server, &alice, "/notes.txt").await);
    let res = alice
        .put(server.api("/content/notes.txt?conflict=replace"))
        .body("v2")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
    assert_eq!(body(&server, &t, "/content/").await, "v2");
    let dav = server.dav_client(ADMIN, &server.app_password(&alice, "dav").await);
    let res = dav
        .request("PUT", "/notes.txt")
        .body("v3")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
    assert_eq!(body(&server, &t, "/content/").await, "v3");
}

#[tokio::test]
async fn owner_account_state_controls_links() {
    let (server, admin) = TestServer::with_admin().await;
    let bob = server.user_client("bob", "bob-password-1", None).await;
    let bob_id = me(&server, &bob).await["id"].as_i64().unwrap();
    upload(&server, &bob, "/b.txt", "bob").await;
    let t = token_of(&share(&server, &bob, "/b.txt").await);

    let set_enabled = |on: bool| {
        admin
            .patch(server.api(&format!("/admin/users/{bob_id}")))
            .json(&json!({"enabled": on}))
            .send()
    };
    assert!(set_enabled(false).await.unwrap().status().is_success());
    expect_error(
        visit(&server, &visitor(), &t, "").await,
        StatusCode::NOT_FOUND,
        "link_unavailable",
    )
    .await;
    assert!(set_enabled(true).await.unwrap().status().is_success());
    assert_eq!(body(&server, &t, "/content/").await, "bob");

    // A password reset changes nothing.
    let res = admin
        .post(server.api(&format!("/admin/users/{bob_id}/password")))
        .json(&json!({"new_password": "bob-password-2"}))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
    assert_eq!(body(&server, &t, "/content/").await, "bob");

    let res = admin
        .delete(server.api(&format!("/admin/users/{bob_id}")))
        .json(&json!({"confirm_username": "bob"}))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success(), "{}", res.status());
    let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM shares")
        .fetch_one(&server.state.pool)
        .await
        .unwrap();
    assert_eq!(left, 0);
    assert_eq!(status(&server, &t, "").await, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn changes_on_disk_make_links_unavailable_for_good() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Holiday/a.txt", "a").await;
    upload(&server, &alice, "/kind.txt", "k").await;
    let t = token_of(&share(&server, &alice, "/Holiday").await);
    let kind = token_of(&share(&server, &alice, "/kind.txt").await);
    let files = server.files_dir(ADMIN);

    std::fs::remove_dir_all(files.join("Holiday")).unwrap();
    assert_eq!(status(&server, &t, "").await, StatusCode::NOT_FOUND);
    std::fs::create_dir(files.join("Holiday")).unwrap();
    std::fs::write(files.join("Holiday/new.txt"), "new").unwrap();
    assert_eq!(status(&server, &t, "/tree/").await, StatusCode::NOT_FOUND);

    // The owner sees it without anyone opening the link: a file replaced by a folder.
    std::fs::remove_file(files.join("kind.txt")).unwrap();
    std::fs::create_dir(files.join("kind.txt")).unwrap();
    let mut states = share_states(&server, &alice).await;
    states.sort();
    assert_eq!(
        states,
        [
            ("/Holiday".to_string(), "unavailable".to_string()),
            ("/kind.txt".to_string(), "unavailable".to_string())
        ]
    );
    assert_eq!(status(&server, &kind, "").await, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_startup_check_finds_items_removed_while_stopped() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Holiday/a.txt", "a").await;
    upload(&server, &alice, "/Kept/b.txt", "b").await;
    share(&server, &alice, "/Holiday").await;
    share(&server, &alice, "/Kept").await;
    std::fs::remove_dir_all(server.files_dir(ADMIN).join("Holiday")).unwrap();

    rustycloud::tasks::startup(&server.state).await;
    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT path, unavailable_at FROM shares ORDER BY path")
            .fetch_all(&server.state.pool)
            .await
            .unwrap();
    assert_eq!(rows[0].0, "/Holiday");
    assert!(rows[0].1.is_some(), "marked by the startup check");
    assert_eq!(rows[1].0, "/Kept");
    assert!(rows[1].1.is_none());
}
