//! Path confinement (spec edge case "Path manipulation", research R3, Principle IV).
//!
//! Single-user part: traversal in every file route, and symlinks that lead outside the user's
//! storage area. Cross-user cases (SC-009, FR-017) are added with Story 3.

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{Value, json};

const REJECTED: &str = "security.path_rejected";

/// A secret outside alice's storage area, next to the data directory's users folder.
fn plant_secret(server: &TestServer) -> std::path::PathBuf {
    let path = server.data_dir.path().join("outside-secret.txt");
    std::fs::write(&path, b"TOP-SECRET-OUTSIDE").unwrap();
    path
}

fn assert_refused(status: u16, body: &str, what: &str) {
    assert!(
        matches!(status, 400 | 403 | 404),
        "{what}: expected a refusal, got {status}: {body}"
    );
    assert!(!body.contains("TOP-SECRET"), "{what}: leaked content");
    assert!(!body.contains("root:"), "{what}: leaked /etc/passwd");
    assert!(!body.contains("rustycloud.db"), "{what}: leaked a name");
}

#[tokio::test]
async fn traversal_in_url_paths_is_refused_and_logged() {
    let (server, alice) = TestServer::with_admin().await;
    plant_secret(&server);
    upload(&server, &alice, "/mine.txt", "mine").await;
    let cookie = session_cookie(&server, ADMIN, ADMIN_PASSWORD).await;
    let headers = [("Cookie", cookie.as_str())];

    let tails = [
        "../../outside-secret.txt",
        "../../../../etc/passwd",
        "%2e%2e/%2e%2e/outside-secret.txt",
        "%2E%2E/%2E%2E/%2E%2E/etc/passwd",
        "..%2f..%2foutside-secret.txt",
        "%2e%2e%2f%2e%2e%2foutside-secret.txt",
        "mine.txt/../../../outside-secret.txt",
        "/etc/passwd",
        "//etc/passwd",
        "./mine.txt",
    ];
    for route in ["tree", "content"] {
        for tail in tails {
            let target = format!("/api/v1/{route}/{tail}");
            let before = server.logs().matches(REJECTED).count();
            let (status, body) = raw_request(&server, "GET", &target, &headers, b"").await;
            assert_refused(status, &body, &target);
            assert!(
                server.logs().matches(REJECTED).count() > before,
                "{target}: no {REJECTED} log"
            );
        }
    }
    // An upload to a traversal path writes nothing outside.
    for tail in [
        "..%2f..%2fplanted.txt",
        "../../planted.txt",
        "%2e%2e/planted.txt",
    ] {
        let target = format!("/api/v1/content/{tail}");
        let (status, body) = raw_request(&server, "PUT", &target, &headers, b"x").await;
        assert_refused(status, &body, &target);
    }
    assert!(!server.data_dir.path().join("planted.txt").exists());
    assert!(!server.data_dir.path().join("users/planted.txt").exists());

    // The archive's folder and names are checked the same way.
    for query in [
        "dir=/..",
        "dir=/../..",
        "dir=%2F..%2F..",
        "dir=/&name=..",
        "dir=/&name=../../outside-secret.txt",
        "dir=/&name=a%2F..%2F..",
        "dir=..",
    ] {
        let target = format!("/api/v1/archive?{query}");
        let before = server.logs().matches(REJECTED).count();
        let (status, body) = raw_request(&server, "GET", &target, &headers, b"").await;
        assert_refused(status, &body, &target);
        assert!(
            server.logs().matches(REJECTED).count() > before,
            "{target}: no {REJECTED} log"
        );
    }
}

#[tokio::test]
async fn traversal_in_json_paths_is_refused_and_logged() {
    let (server, alice) = TestServer::with_admin().await;
    plant_secret(&server);
    upload(&server, &alice, "/mine.txt", "mine").await;

    let bad = [
        "/../../outside-secret.txt",
        "/../..",
        "/a/../../..",
        "../outside-secret.txt",
        "outside-secret.txt",
        "//etc/passwd",
        "/./mine.txt",
        "/mine.txt/..",
    ];
    for path in bad {
        for (route, body) in [
            ("/move", json!({"from": "/mine.txt", "to": path})),
            ("/move", json!({"from": path, "to": "/stolen.txt"})),
            ("/copy", json!({"from": "/mine.txt", "to": path})),
            ("/copy", json!({"from": path, "to": "/stolen.txt"})),
            ("/folders", json!({"path": path})),
            ("/delete", json!({"paths": [path]})),
        ] {
            let before = server.logs().matches(REJECTED).count();
            let res = post_json(&server, &alice, route, body.clone()).await;
            let status = res.status().as_u16();
            let text = res.text().await.unwrap();
            if route == "/delete" {
                // Per-item results: the item fails, nothing is trashed.
                assert_eq!(status, 200, "{route} {body}");
                let v: Value = serde_json::from_str(&text).unwrap();
                assert!(v["trashed"].as_array().unwrap().is_empty(), "{body}");
                assert_eq!(v["failed"][0]["error"]["code"], "invalid_path");
            } else {
                assert_refused(status, &text, &format!("{route} {body}"));
            }
            assert!(
                server.logs().matches(REJECTED).count() > before,
                "{route} {body}: no {REJECTED} log"
            );
        }
    }
    // Nothing moved or appeared anywhere.
    assert_eq!(names(&server, &alice, "/").await, ["mine.txt"]);
    assert!(!server.data_dir.path().join("stolen.txt").exists());

    // An absolute path in JSON is always relative to the user's root, never the host's.
    let res = post_json(
        &server,
        &alice,
        "/copy",
        json!({"from": "/etc/passwd", "to": "/stolen.txt"}),
    )
    .await;
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
}

/// Alice's area with symlinks to the outside (absolute and relative) and one that stays inside.
async fn with_symlinks() -> (TestServer, reqwest::Client, std::path::PathBuf) {
    let (server, alice) = TestServer::with_admin().await;
    let secret = plant_secret(&server);
    upload(&server, &alice, "/real/inside.txt", "inside").await;
    let files = server.files_dir(ADMIN);
    std::os::unix::fs::symlink(&secret, files.join("leak.txt")).unwrap();
    std::os::unix::fs::symlink("/etc", files.join("etc")).unwrap();
    std::os::unix::fs::symlink("../../../outside-secret.txt", files.join("rel-leak.txt")).unwrap();
    std::os::unix::fs::symlink(server.data_dir.path(), files.join("data")).unwrap();
    // A symlink that stays inside is followed like the item it points to.
    std::os::unix::fs::symlink("real", files.join("alias")).unwrap();
    (server, alice, secret)
}

#[tokio::test]
async fn symlinks_that_lead_outside_are_hidden_and_refused() {
    let (server, alice, _secret) = with_symlinks().await;
    let before = server.logs().matches(REJECTED).count();
    assert_eq!(names(&server, &alice, "/").await, ["alias", "real"]);
    assert!(
        server.logs().matches(REJECTED).count() > before,
        "escaping symlinks in a listing are logged"
    );
    assert_eq!(
        download(&server, &alice, "/alias/inside.txt")
            .await
            .text()
            .await
            .unwrap(),
        "inside"
    );

    for path in [
        "/leak.txt",
        "/rel-leak.txt",
        "/etc/passwd",
        "/data/outside-secret.txt",
    ] {
        for res in [
            download(&server, &alice, path).await,
            tree(&server, &alice, path).await,
        ] {
            let status = res.status().as_u16();
            let body = res.text().await.unwrap();
            assert!(
                matches!(status, 403 | 404),
                "{path}: expected 403/404, got {status}: {body}"
            );
            assert!(!body.contains("TOP-SECRET") && !body.contains("root:"));
        }
        for (route, body) in [
            ("/copy", json!({"from": path, "to": "/copied"})),
            (
                "/move",
                json!({"from": "/real/inside.txt", "to": format!("{path}/x")}),
            ),
        ] {
            let res = post_json(&server, &alice, route, body.clone()).await;
            assert!(
                matches!(res.status().as_u16(), 403 | 404 | 409),
                "{route} {body}: {}",
                res.status()
            );
        }
        let res = alice
            .get(server.api(&format!(
                "/archive?dir=/&name={}",
                enc(path.trim_start_matches('/'))
            )))
            .send()
            .await
            .unwrap();
        let status = res.status().as_u16();
        let body = res.bytes().await.unwrap();
        // A name with "/" in it is refused as invalid (400) before any lookup.
        assert!(
            matches!(status, 400 | 403 | 404),
            "archive {path}: {status}"
        );
        assert!(!String::from_utf8_lossy(&body).contains("TOP-SECRET"));
    }
}

#[tokio::test]
async fn nothing_is_written_or_archived_through_escaping_symlinks() {
    let (server, alice, secret) = with_symlinks().await;
    // Writing through an escaping symlink is refused, and nothing appears outside.
    let res = put(&server, &alice, "/etc/planted.txt", "x").await;
    assert!(
        matches!(res.status().as_u16(), 403 | 404),
        "{}",
        res.status()
    );
    let res = put(&server, &alice, "/data/planted.txt", "x").await;
    assert!(
        matches!(res.status().as_u16(), 403 | 404),
        "{}",
        res.status()
    );
    assert!(!server.data_dir.path().join("planted.txt").exists());
    let res = alice
        .put(server.api("/content/leak.txt?conflict=replace"))
        .body("overwrite")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_client_error(), "{}", res.status());
    assert_eq!(std::fs::read(&secret).unwrap(), b"TOP-SECRET-OUTSIDE");

    // The archive of the whole root skips escaping symlinks.
    let res = alice
        .get(server.api("/archive?dir=/"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.bytes().await.unwrap();
    assert!(!String::from_utf8_lossy(&body).contains("TOP-SECRET"));
    assert!(!String::from_utf8_lossy(&body).contains("root:"));
}
