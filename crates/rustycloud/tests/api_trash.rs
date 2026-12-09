//! The trash through the web API (FR-007, spec edge case "Trash retention", research R5).

mod common;

use std::time::Duration;

use common::*;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};

async fn delete(server: &TestServer, client: &Client, paths: &[&str]) -> Value {
    let res = post_json(server, client, "/delete", json!({ "paths": paths })).await;
    assert_eq!(res.status(), StatusCode::OK);
    res.json().await.unwrap()
}

async fn trash(server: &TestServer, client: &Client) -> Vec<Value> {
    let res = client.get(server.api("/trash")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    res.json::<Vec<Value>>().await.unwrap()
}

async fn restore(server: &TestServer, client: &Client, id: &str) -> reqwest::Response {
    client
        .post(server.api(&format!("/trash/{id}/restore")))
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn delete_moves_items_to_the_trash_as_plain_files() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/notes.txt", "notes").await;
    upload(&server, &alice, "/album/a.jpg", "aaaa").await;
    upload(&server, &alice, "/album/sub/b.jpg", "bb").await;

    let res = delete(&server, &alice, &["/notes.txt", "/album", "/missing.txt"]).await;
    let trashed = res["trashed"].as_array().unwrap();
    assert_eq!(trashed.len(), 2);
    let failed = res["failed"].as_array().unwrap();
    assert_eq!(failed.len(), 1);
    assert_eq!(failed[0]["path"], "/missing.txt");
    assert_eq!(failed[0]["error"]["code"], "not_found");

    let album = trashed.iter().find(|t| t["name"] == "album").unwrap();
    assert_eq!(album["original_path"], "/album");
    assert_eq!(album["kind"], "folder");
    assert_eq!(album["size"], 6, "folder size is recursive");
    let notes = trashed.iter().find(|t| t["name"] == "notes.txt").unwrap();
    assert_eq!(notes["kind"], "file");
    assert_eq!(notes["size"], 5);

    // Gone from the listing, kept on disk under the original name (SC-007).
    assert_eq!(names(&server, &alice, "/").await, Vec::<String>::new());
    let id = album["id"].as_str().unwrap();
    let on_disk = server.trash_dir(ADMIN).join(id).join("album/sub/b.jpg");
    assert_eq!(std::fs::read(on_disk).unwrap(), b"bb");
    let id = notes["id"].as_str().unwrap();
    assert_eq!(
        std::fs::read(server.trash_dir(ADMIN).join(id).join("notes.txt")).unwrap(),
        b"notes"
    );

    // The listing carries the retention date: deleted_at + 30 days.
    let list = trash(&server, &alice).await;
    assert_eq!(list.len(), 2);
    for t in &list {
        let deleted = time::OffsetDateTime::parse(
            t["deleted_at"].as_str().unwrap(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap();
        let expires = time::OffsetDateTime::parse(
            t["expires_at"].as_str().unwrap(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap();
        assert_eq!(expires - deleted, time::Duration::days(30));
    }
}

#[tokio::test]
async fn restore_puts_items_back_at_their_original_path() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/docs/report.pdf", "report").await;
    upload(&server, &alice, "/docs/deep/x.txt", "x").await;
    let res = delete(&server, &alice, &["/docs/deep"]).await;
    let id = res["trashed"][0]["id"].as_str().unwrap().to_string();

    let res = restore(&server, &alice, &id).await;
    assert_eq!(res.status(), StatusCode::OK);
    let e: Value = res.json().await.unwrap();
    assert_eq!(e["path"], "/docs/deep");
    assert_eq!(e["kind"], "folder");
    assert_eq!(
        download(&server, &alice, "/docs/deep/x.txt")
            .await
            .text()
            .await
            .unwrap(),
        "x"
    );
    assert_eq!(trash(&server, &alice).await, Vec::<Value>::new());
    assert!(
        !server.trash_dir(ADMIN).join(&id).exists(),
        "empty trash folder removed"
    );
    expect_error(
        restore(&server, &alice, &id).await,
        StatusCode::NOT_FOUND,
        "not_found",
    )
    .await;
}

#[tokio::test]
async fn restore_into_a_taken_path_uses_a_restored_name() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/notes.txt", "old").await;
    let res = delete(&server, &alice, &["/notes.txt"]).await;
    let id = res["trashed"][0]["id"].as_str().unwrap().to_string();
    upload(&server, &alice, "/notes.txt", "new").await;

    let res = restore(&server, &alice, &id).await;
    assert_eq!(res.status(), StatusCode::OK);
    let e: Value = res.json().await.unwrap();
    assert_eq!(e["name"], "notes (restored).txt");
    assert_eq!(
        download(&server, &alice, "/notes.txt")
            .await
            .text()
            .await
            .unwrap(),
        "new"
    );
    assert_eq!(
        download(&server, &alice, "/notes (restored).txt")
            .await
            .text()
            .await
            .unwrap(),
        "old"
    );
}

#[tokio::test]
async fn restore_recreates_missing_parent_folders() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/a/b/c.txt", "c").await;
    let res = delete(&server, &alice, &["/a/b/c.txt"]).await;
    let id = res["trashed"][0]["id"].as_str().unwrap().to_string();
    delete(&server, &alice, &["/a"]).await;
    assert_eq!(names(&server, &alice, "/").await, Vec::<String>::new());

    let res = restore(&server, &alice, &id).await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        download(&server, &alice, "/a/b/c.txt")
            .await
            .text()
            .await
            .unwrap(),
        "c"
    );
}

#[tokio::test]
async fn permanent_delete_and_empty_trash() {
    let (server, alice) = TestServer::with_admin().await;
    for name in ["/one.txt", "/two.txt", "/three.txt"] {
        upload(&server, &alice, name, "12345").await;
    }
    assert_eq!(me(&server, &alice).await["used_bytes"], 15);
    let res = delete(&server, &alice, &["/one.txt", "/two.txt", "/three.txt"]).await;
    let ids: Vec<String> = res["trashed"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        me(&server, &alice).await["used_bytes"],
        15,
        "trashed bytes still count"
    );

    let res = alice
        .delete(server.api(&format!("/trash/{}", ids[0])))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert!(!server.trash_dir(ADMIN).join(&ids[0]).exists());
    assert_eq!(trash(&server, &alice).await.len(), 2);
    assert_eq!(me(&server, &alice).await["used_bytes"], 10);
    let res = alice
        .delete(server.api(&format!("/trash/{}", ids[0])))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
    let res = alice
        .delete(server.api("/trash/not-a-uuid"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);

    let res = alice.delete(server.api("/trash")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert_eq!(trash(&server, &alice).await, Vec::<Value>::new());
    assert_eq!(
        std::fs::read_dir(server.trash_dir(ADMIN)).unwrap().count(),
        0
    );
    assert_eq!(me(&server, &alice).await["used_bytes"], 0);
}

#[tokio::test]
async fn items_are_purged_after_thirty_days_and_not_before() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/old.txt", "0123456789").await;
    let res = delete(&server, &alice, &["/old.txt"]).await;
    let id = res["trashed"][0]["id"].as_str().unwrap().to_string();

    server.advance_clock(Duration::from_hours(29 * 24));
    server.run_trash_purge().await;
    // Sessions expire after 14 days, so sign in again.
    let alice = server.login(ADMIN, ADMIN_PASSWORD).await;
    assert_eq!(trash(&server, &alice).await.len(), 1, "kept for 30 days");
    assert!(server.trash_dir(ADMIN).join(&id).exists());
    assert_eq!(me(&server, &alice).await["used_bytes"], 10);

    server.advance_clock(Duration::from_hours(2 * 24));
    server.run_trash_purge().await;
    let alice = server.login(ADMIN, ADMIN_PASSWORD).await;
    assert_eq!(trash(&server, &alice).await, Vec::<Value>::new());
    assert!(!server.trash_dir(ADMIN).join(&id).exists());
    assert_eq!(me(&server, &alice).await["used_bytes"], 0);
}

#[tokio::test]
async fn a_user_at_their_limit_can_still_restore() {
    let (server, _alice) = TestServer::with_admin().await;
    let bob = server.user_client("bob", "bob-password-1", Some(10)).await;
    upload(&server, &bob, "/full.bin", vec![1u8; 10]).await;
    let res = delete(&server, &bob, &["/full.bin"]).await;
    let id = res["trashed"][0]["id"].as_str().unwrap().to_string();

    // Trashed bytes count, so nothing new fits.
    let res = put(&server, &bob, "/more.bin", vec![2u8; 1]).await;
    expect_error(res, StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded").await;

    let res = restore(&server, &bob, &id).await;
    assert_eq!(res.status(), StatusCode::OK, "restore never checks quota");
    assert_eq!(
        download(&server, &bob, "/full.bin")
            .await
            .bytes()
            .await
            .unwrap()
            .len(),
        10
    );
    assert_eq!(me(&server, &bob).await["used_bytes"], 10);
}

#[tokio::test]
async fn trash_is_per_user() {
    let (server, alice) = TestServer::with_admin().await;
    let bob = server.user_client("bob", "bob-password-1", None).await;
    upload(&server, &alice, "/a.txt", "a").await;
    let res = delete(&server, &alice, &["/a.txt"]).await;
    let id = res["trashed"][0]["id"].as_str().unwrap().to_string();

    assert_eq!(trash(&server, &bob).await, Vec::<Value>::new());
    expect_error(
        restore(&server, &bob, &id).await,
        StatusCode::NOT_FOUND,
        "not_found",
    )
    .await;
    let res = bob
        .delete(server.api(&format!("/trash/{id}")))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
    assert_eq!(trash(&server, &alice).await.len(), 1);
}

#[tokio::test]
async fn startup_reconcile_drops_rows_whose_item_is_gone() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/a.txt", "a").await;
    upload(&server, &alice, "/b.txt", "b").await;
    let res = delete(&server, &alice, &["/a.txt", "/b.txt"]).await;
    let gone = res["trashed"][0]["id"].as_str().unwrap().to_string();
    std::fs::remove_dir_all(server.trash_dir(ADMIN).join(&gone)).unwrap();

    rustycloud::tasks::reconcile_trash(&server.state).await;
    let list = trash(&server, &alice).await;
    assert_eq!(list.len(), 1);
    assert_ne!(list[0]["id"], gone.as_str());
}
