//! Conflicting WebDAV writes (FR-012, SC-008; research R1.4, R1.8).

mod common;

use std::collections::HashMap;

use common::*;
use reqwest::StatusCode;

async fn setup() -> (TestServer, reqwest::Client, DavClient) {
    let (server, alice) = TestServer::with_admin().await;
    let secret = server.app_password(&alice, "Laptop").await;
    let dav = server.dav_client(ADMIN, &secret);
    (server, alice, dav)
}

fn etag_of(res: &reqwest::Response) -> String {
    res.headers()["etag"].to_str().unwrap().to_string()
}

#[tokio::test]
async fn a_stale_if_match_is_refused_and_the_newer_content_survives() {
    let (server, alice, dav) = setup().await;
    let res = dav
        .request("PUT", "/doc.txt")
        .body("v1")
        .send()
        .await
        .unwrap();
    let old = etag_of(&res);
    // Someone else changes the file through the web UI.
    let res = alice
        .put(server.api("/content/doc.txt?conflict=replace"))
        .body("v2 from the web")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());

    let res = dav
        .request("PUT", "/doc.txt")
        .header("if-match", &old)
        .body("v3 stale")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PRECONDITION_FAILED);
    assert_eq!(
        dav.send("GET", "/doc.txt").await.text().await.unwrap(),
        "v2 from the web"
    );

    let current = etag_of(&dav.send("HEAD", "/doc.txt").await);
    let res = dav
        .request("PUT", "/doc.txt")
        .header("if-match", &current)
        .body("v3")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
}

#[tokio::test]
async fn if_none_match_star_only_creates() {
    let (_server, _alice, dav) = setup().await;
    let res = dav
        .request("PUT", "/new.txt")
        .header("if-none-match", "*")
        .body("a")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let res = dav
        .request("PUT", "/new.txt")
        .header("if-none-match", "*")
        .body("b")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PRECONDITION_FAILED);
    let res = dav
        .request("PUT", "/missing.txt")
        .header("if-match", "*")
        .body("c")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PRECONDITION_FAILED);
    assert_eq!(dav.send("GET", "/new.txt").await.text().await.unwrap(), "a");
}

/// Starts a PUT whose body stays open until the returned sender is dropped.
fn held_put(
    dav: &DavClient,
    path: &str,
    if_match: &str,
) -> (
    tokio::sync::mpsc::Sender<Vec<u8>>,
    tokio::task::JoinHandle<reqwest::Response>,
) {
    let (tx, body) = held_body();
    let req = dav
        .request("PUT", path)
        .header("if-match", if_match)
        .body(body);
    (tx, tokio::spawn(async move { req.send().await.unwrap() }))
}

#[tokio::test]
async fn two_puts_with_the_same_if_match_cannot_both_land() {
    let (server, _alice, dav) = setup().await;
    let tag = etag_of(
        &dav.request("PUT", "/shared.txt")
            .body("base")
            .send()
            .await
            .unwrap(),
    );
    let (tx1, h1) = held_put(&dav, "/shared.txt", &tag);
    let (tx2, h2) = held_put(&dav, "/shared.txt", &tag);
    tx1.send(b"first-".to_vec()).await.unwrap();
    tx2.send(b"second-".to_vec()).await.unwrap();
    // Both passed dav-server's precondition check once their temp files exist.
    wait_for_entries(&server.uploads_dir(ADMIN), 2).await;
    drop(tx1);
    let r1 = h1.await.unwrap();
    drop(tx2);
    let r2 = h2.await.unwrap();
    let mut statuses = [r1.status().as_u16(), r2.status().as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [204, 412]);
    assert_eq!(
        dav.send("GET", "/shared.txt").await.text().await.unwrap(),
        "first-"
    );
    assert_eq!(
        std::fs::read_dir(server.uploads_dir(ADMIN))
            .unwrap()
            .count(),
        0
    );
}

#[tokio::test]
async fn same_size_writes_with_the_same_mtime_get_different_etags() {
    let (_server, _alice, dav) = setup().await;
    let put = |body: &'static str| {
        dav.request("PUT", "/same.txt")
            .header("x-oc-mtime", "1700000000")
            .body(body)
            .send()
    };
    let a = etag_of(&put("aaaa").await.unwrap());
    let b = etag_of(&put("bbbb").await.unwrap());
    assert_ne!(a, b);
    // So a client holding the first version's ETag cannot overwrite the second.
    let res = dav
        .request("PUT", "/same.txt")
        .header("if-match", &a)
        .body("cccc")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PRECONDITION_FAILED);
}

/// One editing client: 100 writes, each with the ETag from its last response.
async fn editor(dav: &DavClient, name: &str, start: String) -> Vec<(String, String)> {
    let mut etag = start;
    let mut landed = Vec::new();
    for i in 0..100 {
        let res = dav
            .request("PUT", "/contended.txt")
            .header("if-match", &etag)
            .body(format!("{name}-{i}"))
            .send()
            .await
            .unwrap();
        match res.status().as_u16() {
            200..=299 => {
                let new = etag_of(&res);
                landed.push((etag.clone(), new.clone()));
                etag = new;
            }
            412 => etag = etag_of(&dav.send("HEAD", "/contended.txt").await),
            other => panic!("{name} write {i}: unexpected {other}"),
        }
        tokio::task::yield_now().await;
    }
    landed
}

#[tokio::test]
async fn sc008_no_version_is_silently_lost() {
    let (server, alice, a) = setup().await;
    let b = server.dav_client(ADMIN, &server.app_password(&alice, "Desktop").await);
    let start = etag_of(
        &a.request("PUT", "/contended.txt")
            .body("start")
            .send()
            .await
            .unwrap(),
    );

    let (la, lb) = tokio::join!(
        editor(&a, "a", start.clone()),
        editor(&b, "b", start.clone())
    );
    let landed: Vec<(String, String)> = la.into_iter().chain(lb).collect();
    assert_ne!(landed.len(), 0, "some writes must land");

    // Every successful write was based on the version the previous successful write produced:
    // following the chain from the start visits every landed write exactly once.
    let next: HashMap<&str, &str> = landed
        .iter()
        .map(|(from, to)| (from.as_str(), to.as_str()))
        .collect();
    assert_eq!(
        next.len(),
        landed.len(),
        "two writes were based on the same version"
    );
    let mut at = start.as_str();
    let mut steps = 0;
    while let Some(to) = next.get(at) {
        at = to;
        steps += 1;
    }
    assert_eq!(
        steps,
        landed.len(),
        "a landed write was not based on the latest version"
    );
    assert_eq!(etag_of(&a.send("HEAD", "/contended.txt").await), at);
}
