//! Path confinement (spec edge case "Path manipulation", research R3, Principle IV).
//!
//! Single-user part: traversal in every file route, and symlinks that lead outside the user's
//! storage area. Cross-user part (SC-009, FR-017): one user aiming at another's files through
//! every interface, and the admin role granting no access to other users' files.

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

// ---------------------------------------------------------------------------------------------
// Cross-user isolation (Story 3 scenario 2, SC-009, FR-017)
// ---------------------------------------------------------------------------------------------

const BOB: &str = "bob";
const BOB_PASSWORD: &str = "bob-password-123";
const DIARY: &str = "alice-diary.txt";
const PRIVATE: &str = "ALICE-PRIVATE-CONTENT";

fn basic(user: &str, password: &str) -> String {
    format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("{user}:{password}")
        )
    )
}

/// Admin `alice` with a private file and folder, regular user `bob` with his own file, and
/// bob's signed-in client and app password.
async fn two_users() -> (TestServer, reqwest::Client, reqwest::Client, String) {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, &format!("/{DIARY}"), PRIVATE).await;
    upload(&server, &alice, "/private/plans.txt", PRIVATE).await;
    let bob = server.user_client(BOB, BOB_PASSWORD, None).await;
    upload(&server, &bob, "/bob.txt", "bob's own").await;
    let secret = server.app_password(&bob, "laptop").await;
    (server, alice, bob, secret)
}

fn assert_no_leak(status: u16, body: &str, what: &str) {
    assert!(
        matches!(status, 400 | 403 | 404 | 409),
        "{what}: expected a refusal, got {status}: {body}"
    );
    assert!(!body.contains(PRIVATE), "{what}: leaked alice's content");
    assert!(!body.contains(DIARY), "{what}: leaked alice's file name");
    assert!(
        !body.contains("plans.txt"),
        "{what}: leaked alice's file name"
    );
}

/// Alice's files are byte-for-byte where they were, and nothing was planted beside them.
fn assert_alice_untouched(server: &TestServer) {
    let files = server.files_dir(ADMIN);
    assert_eq!(std::fs::read_to_string(files.join(DIARY)).unwrap(), PRIVATE);
    assert_eq!(
        std::fs::read_to_string(files.join("private/plans.txt")).unwrap(),
        PRIVATE
    );
    let mut names: Vec<_> = std::fs::read_dir(&files)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [DIARY, "private"],
        "something appeared in alice's files"
    );
    assert!(
        std::fs::read_dir(server.trash_dir(ADMIN))
            .unwrap()
            .next()
            .is_none()
    );
}

#[tokio::test]
async fn a_user_cannot_reach_another_users_files_through_the_web_api() {
    let (server, _alice, _bob, _secret) = two_users().await;
    let cookie = session_cookie(&server, BOB, BOB_PASSWORD).await;
    let headers = [("Cookie", cookie.as_str())];
    let abs = server.files_dir(ADMIN).join(DIARY);
    let abs = abs.to_str().unwrap();

    let tails = [
        format!("../alice/files/{DIARY}"),
        format!("../../alice/files/{DIARY}"),
        format!("%2e%2e/%2e%2e/alice/files/{DIARY}"),
        format!("%2E%2E/%2E%2E/alice/files/{DIARY}"),
        format!("..%2f..%2falice%2ffiles%2f{DIARY}"),
        format!("bob.txt/../../../alice/files/{DIARY}"),
        "../../alice/files".to_string(),
        "%2e%2e%2f%2e%2e%2falice%2ffiles".to_string(),
        // An absolute host path becomes `//…`, which is refused as well.
        abs.to_string(),
    ];
    for method in ["GET", "PUT"] {
        for route in ["tree", "content"] {
            if method == "PUT" && route == "tree" {
                continue;
            }
            for tail in &tails {
                let target = format!("/api/v1/{route}/{tail}");
                let before = server.logs().matches(REJECTED).count();
                let (status, body) =
                    raw_request(&server, method, &target, &headers, b"planted").await;
                assert_no_leak(status, &body, &format!("{method} {target}"));
                assert!(
                    server.logs().matches(REJECTED).count() > before,
                    "{method} {target}: no {REJECTED} log"
                );
            }
        }
    }
    for query in [
        "dir=/../alice/files".to_string(),
        "dir=/../../alice/files".to_string(),
        "dir=%2F..%2F..%2Falice%2Ffiles".to_string(),
        format!("dir=/&name=../../alice/files/{DIARY}"),
    ] {
        let target = format!("/api/v1/archive?{query}");
        let before = server.logs().matches(REJECTED).count();
        let (status, body) = raw_request(&server, "GET", &target, &headers, b"").await;
        assert_no_leak(status, &body, &target);
        assert!(
            server.logs().matches(REJECTED).count() > before,
            "{target}: no {REJECTED} log"
        );
    }
    assert_alice_untouched(&server);
}

#[tokio::test]
async fn a_user_cannot_reach_another_users_files_through_json_paths() {
    let (server, _alice, bob, _secret) = two_users().await;
    let abs = server.files_dir(ADMIN).join(DIARY);
    let abs = abs.to_str().unwrap();
    let theirs = [
        format!("/../alice/files/{DIARY}"),
        format!("/../../alice/files/{DIARY}"),
        "/../../alice/files/private".to_string(),
        format!("/bob.txt/../../../alice/files/{DIARY}"),
    ];
    for path in &theirs {
        for (route, body) in [
            ("/copy", json!({"from": path, "to": "/stolen.txt"})),
            ("/move", json!({"from": path, "to": "/stolen.txt"})),
            ("/copy", json!({"from": "/bob.txt", "to": path})),
            ("/move", json!({"from": "/bob.txt", "to": path})),
            ("/folders", json!({"path": path})),
            ("/delete", json!({"paths": [path]})),
        ] {
            let before = server.logs().matches(REJECTED).count();
            let res = post_json(&server, &bob, route, body.clone()).await;
            let status = res.status().as_u16();
            let text = res.text().await.unwrap();
            if route == "/delete" {
                let v: Value = serde_json::from_str(&text).unwrap();
                assert!(v["trashed"].as_array().unwrap().is_empty(), "{body}");
            } else {
                assert_no_leak(status, &text, &format!("{route} {body}"));
            }
            assert!(
                server.logs().matches(REJECTED).count() > before,
                "{route} {body}: no {REJECTED} log"
            );
        }
    }
    // A host path in JSON is always relative to bob's own root.
    let res = post_json(
        &server,
        &bob,
        "/copy",
        json!({"from": abs, "to": "/stolen.txt"}),
    )
    .await;
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
    // Trash ids are per user: alice's trash is not reachable either.
    for (method, url) in [
        ("POST", format!("/trash/{}/restore", uuid_like())),
        ("DELETE", format!("/trash/{}", uuid_like())),
    ] {
        let res = bob
            .request(method.parse().unwrap(), server.api(&url))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }

    assert_eq!(names(&server, &bob, "/").await, ["bob.txt"]);
    assert_alice_untouched(&server);
}

fn uuid_like() -> &'static str {
    "00000000-0000-4000-8000-000000000000"
}

#[tokio::test]
async fn a_user_cannot_reach_another_users_files_over_webdav() {
    let (server, _alice, _bob, secret) = two_users().await;
    let auth = basic(BOB, &secret);
    let headers = [("Authorization", auth.as_str()), ("Depth", "1")];

    for (method, target) in [
        ("PROPFIND", "/dav/../alice".to_string()),
        ("PROPFIND", "/dav/../../alice/files".to_string()),
        ("PROPFIND", "/dav/%2e%2e/%2e%2e/alice/files".to_string()),
        ("GET", format!("/dav/../../alice/files/{DIARY}")),
        ("GET", format!("/dav/%2e%2e/%2e%2e/alice/files/{DIARY}")),
        ("GET", format!("/dav/..%2f..%2falice%2ffiles%2f{DIARY}")),
        ("PUT", "/dav/../../alice/files/planted.txt".to_string()),
        ("DELETE", format!("/dav/../../alice/files/{DIARY}")),
        ("MKCOL", "/dav/%2e%2e/%2e%2e/alice/files/new".to_string()),
    ] {
        let before = server.logs().matches(REJECTED).count();
        let (status, body) = raw_request(&server, method, &target, &headers, b"planted").await;
        assert_no_leak(status, &body, &format!("{method} {target}"));
        assert!(
            server.logs().matches(REJECTED).count() > before,
            "{method} {target}: no {REJECTED} log"
        );
    }

    // COPY and MOVE towards alice's area through the Destination header.
    let dav = server.dav_client(BOB, &secret);
    for dest in [
        "/dav/../../alice/files/planted.txt",
        "/dav/%2e%2e/%2e%2e/alice/files/planted.txt",
        "/dav/..%2f..%2falice%2ffiles%2fplanted.txt",
    ] {
        for method in ["COPY", "MOVE"] {
            let res = dav
                .request(method, "/bob.txt")
                .header("Destination", format!("{}{dest}", server.base))
                .send()
                .await
                .unwrap();
            assert!(
                !res.status().is_success(),
                "{method} → {dest}: {}",
                res.status()
            );
        }
    }

    // Bob's listing holds only his own names.
    let (status, body) = raw_request(&server, "PROPFIND", "/dav/", &headers, b"").await;
    assert_eq!(status, 207);
    assert!(body.contains("bob.txt"));
    assert!(!body.contains(DIARY) && !body.contains("private") && !body.contains("plans.txt"));

    // Bob's app password does not open alice's account, whatever username he claims.
    let res = server
        .dav_client(ADMIN, &secret)
        .send("PROPFIND", "/")
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    // Nor does bob's account password.
    let res = server
        .dav_client(BOB, BOB_PASSWORD)
        .send("PROPFIND", "/")
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    assert_alice_untouched(&server);
    assert!(std::fs::read_to_string(server.files_dir(BOB).join("bob.txt")).is_ok());
}

#[tokio::test]
async fn symlinks_into_another_users_area_are_refused() {
    let (server, _alice, bob, secret) = two_users().await;
    let bob_files = server.files_dir(BOB);
    std::os::unix::fs::symlink(server.files_dir(ADMIN), bob_files.join("alice-abs")).unwrap();
    std::os::unix::fs::symlink("../../alice/files", bob_files.join("alice-rel")).unwrap();
    std::os::unix::fs::symlink(
        server.files_dir(ADMIN).join(DIARY),
        bob_files.join("diary-link.txt"),
    )
    .unwrap();

    // Not listed, over the web API or WebDAV.
    let before = server.logs().matches(REJECTED).count();
    assert_eq!(names(&server, &bob, "/").await, ["bob.txt"]);
    assert!(server.logs().matches(REJECTED).count() > before);
    let dav = server.dav_client(BOB, &secret);
    let res = dav
        .request("PROPFIND", "/")
        .header("Depth", "1")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 207);
    let body = res.text().await.unwrap();
    assert!(!body.contains("alice-abs") && !body.contains("alice-rel") && !body.contains(DIARY));

    for path in [
        format!("/alice-abs/{DIARY}"),
        format!("/alice-rel/{DIARY}"),
        "/diary-link.txt".to_string(),
        "/alice-abs/private/plans.txt".to_string(),
    ] {
        let before = server.logs().matches(REJECTED).count();
        for res in [
            download(&server, &bob, &path).await,
            tree(&server, &bob, &path).await,
            dav.send("GET", &enc(&path)).await,
            dav.request("PROPFIND", &enc(&path))
                .header("Depth", "0")
                .send()
                .await
                .unwrap(),
        ] {
            let status = res.status().as_u16();
            let text = res.text().await.unwrap();
            assert_no_leak(status, &text, &path);
        }
        assert!(
            server.logs().matches(REJECTED).count() > before,
            "{path}: no {REJECTED} log"
        );
        // Writes into a linked folder, copies and deletes through a link are refused too.
        // (A new name beside the file link is just a new file of bob's.)
        if path.starts_with("/alice-") {
            let res = put(&server, &bob, &format!("{path}.new"), "planted").await;
            assert!(
                res.status().is_client_error(),
                "PUT {path}.new: {}",
                res.status()
            );
            let res = dav
                .request("PUT", &enc(&format!("{path}.dav")))
                .body("planted")
                .send()
                .await
                .unwrap();
            assert!(
                res.status().is_client_error(),
                "DAV PUT {path}: {}",
                res.status()
            );
        }
        let res = post_json(
            &server,
            &bob,
            "/copy",
            json!({"from": path, "to": "/stolen"}),
        )
        .await;
        assert_no_leak(res.status().as_u16(), &res.text().await.unwrap(), &path);
        let res = dav.send("DELETE", &enc(&path)).await;
        assert!(
            res.status().is_client_error(),
            "DAV DELETE {path}: {}",
            res.status()
        );
    }
    // Trashing the link itself is bob's business, but it never takes alice's file with it.
    let res = post_json(
        &server,
        &bob,
        "/delete",
        json!({"paths": ["/diary-link.txt"]}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);

    let res = bob.get(server.api("/archive?dir=/")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let zip = res.bytes().await.unwrap();
    assert!(!String::from_utf8_lossy(&zip).contains(PRIVATE));

    assert_alice_untouched(&server);
}

#[tokio::test]
async fn the_admin_role_grants_no_access_to_other_users_files() {
    let (server, alice, _bob, bob_secret) = two_users().await;
    let cookie = session_cookie(&server, ADMIN, ADMIN_PASSWORD).await;
    let headers = [("Cookie", cookie.as_str())];

    for target in [
        "/api/v1/content/../bob/files/bob.txt",
        "/api/v1/content/%2e%2e/%2e%2e/bob/files/bob.txt",
        "/api/v1/tree/..%2f..%2fbob%2ffiles",
    ] {
        let before = server.logs().matches(REJECTED).count();
        let (status, body) = raw_request(&server, "GET", target, &headers, b"").await;
        assert!(matches!(status, 400 | 403 | 404), "{target}: {status}");
        assert!(!body.contains("bob's own"), "{target}: leaked bob's file");
        assert!(server.logs().matches(REJECTED).count() > before, "{target}");
    }
    // There is no admin route into a user's files.
    let bob_id: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = 'bob'")
        .fetch_one(&server.state.pool)
        .await
        .unwrap();
    for path in [
        format!("/admin/users/{bob_id}/files"),
        format!("/admin/users/{bob_id}/tree"),
        format!("/admin/users/{bob_id}/content/bob.txt"),
    ] {
        let res = alice.get(server.api(&path)).send().await.unwrap();
        assert!(
            matches!(res.status().as_u16(), 404 | 405),
            "{path}: {}",
            res.status()
        );
    }
    // The admin list shows usage, never names or contents.
    let list = alice
        .get(server.api("/admin/users"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(!list.contains("bob.txt") && !list.contains("bob's own"));

    // Over WebDAV, alice's app password opens only alice's account.
    let alice_secret = server.app_password(&alice, "laptop").await;
    let res = server
        .dav_client(BOB, &alice_secret)
        .send("PROPFIND", "/")
        .await;
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let res = server
        .dav_client(BOB, &bob_secret)
        .send("PROPFIND", "/")
        .await;
    assert_eq!(res.status().as_u16(), 207, "bob's own password still works");
    let auth = basic(ADMIN, &alice_secret);
    let (status, body) = raw_request(
        &server,
        "GET",
        "/dav/../../bob/files/bob.txt",
        &[("Authorization", auth.as_str())],
        b"",
    )
    .await;
    assert!(matches!(status, 400 | 403 | 404), "{status}");
    assert!(!body.contains("bob's own"));
}
