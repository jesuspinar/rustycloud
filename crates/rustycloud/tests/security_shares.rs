//! Spec 008 security: confinement to the shared item (FR-008, SC-004), nothing about the owner
//! (FR-009), one answer for every dead link (FR-012), throttling (FR-030, SC-005) and headers
//! (FR-032).

mod common;

use common::*;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};

/// Alice's `Trips/Holiday 2026` (shared) next to `Trips/Private/secret.txt`, with symlinks from
/// inside the shared folder to outside it.
async fn fixture() -> (TestServer, Client, String) {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Trips/Holiday 2026/a.jpg", "jpeg-bytes").await;
    upload(
        &server,
        &alice,
        "/Trips/Holiday 2026/Day 2/c.txt",
        "day two",
    )
    .await;
    upload(&server, &alice, "/Trips/Private/secret.txt", "TOP SECRET").await;
    let shared = server.files_dir(ADMIN).join("Trips/Holiday 2026");
    std::os::unix::fs::symlink("../Private", shared.join("escape")).unwrap();
    std::os::unix::fs::symlink("../Private/secret.txt", shared.join("escape.txt")).unwrap();
    std::os::unix::fs::symlink("/etc", shared.join("abs")).unwrap();
    std::os::unix::fs::symlink("a.jpg", shared.join("inside.jpg")).unwrap();
    let t = token_of(&share(&server, &alice, "/Trips/Holiday 2026").await);
    (server, alice, t)
}

/// What must never appear in a public response.
const FORBIDDEN: [&str; 5] = ["TOP SECRET", "secret.txt", "Private", "Trips", "alice"];

fn assert_clean(what: &str, text: &str) {
    for word in FORBIDDEN {
        assert!(
            !text.contains(word),
            "{what}: response contains {word:?}: {text}"
        );
    }
}

// ── Story 1 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
#[allow(clippy::too_many_lines)] // the payload table
async fn visitors_cannot_leave_the_shared_folder() {
    let (server, _alice, t) = fixture().await;
    let payloads = [
        "..",
        "%2e%2e",
        "%2E%2E",
        ".%2e",
        "%2e.",
        "..%2f",
        "..%2F",
        "%2e%2e%2f",
        "..%2FPrivate",
        "..%2FPrivate%2Fsecret.txt",
        "%2FPrivate",
        "%2F..%2FPrivate",
        "../Private",
        "../Private/secret.txt",
        "Day%202/../../Private",
        "Day%202/%2e%2e/%2e%2e/Private/secret.txt",
        "%252e%252e",
        "%252e%252e%252f",
        "..%5c",
        "..%5cPrivate",
        "%00",
        "a%00b",
        "....//",
        "....//Private",
        "escape",
        "escape/",
        "escape/secret.txt",
        "escape%2fsecret.txt",
        "escape.txt",
        "./escape",
        "abs",
        "abs/passwd",
        "abs/hostname",
        "%c0%ae%c0%ae",
        "%c0%ae%c0%ae%2fPrivate",
        "..;/Private",
        "%u002e%u002e",
        "Private",
        "Private/secret.txt",
        "//Private",
        "Day%202//..//..//Private",
        "inside.jpg/..",
        "Day%202/c.txt/..",
        "%2e%2e/%2e%2e/%2e%2e/etc/passwd",
    ];
    let mut attempts = 0;
    for p in payloads {
        let targets = [
            (
                "GET",
                format!("/api/v1/public/s/{t}/tree/{p}"),
                String::new(),
            ),
            (
                "GET",
                format!("/api/v1/public/s/{t}/content/{p}"),
                String::new(),
            ),
            (
                "GET",
                format!("/api/v1/public/s/{t}/archive?dir=%2F{p}"),
                String::new(),
            ),
            (
                "GET",
                format!("/api/v1/public/s/{t}/archive?dir=%2F&name={p}"),
                String::new(),
            ),
            (
                "POST",
                format!("/api/v1/public/s/{t}/folders"),
                json!({"path": format!("/{p}")}).to_string(),
            ),
        ];
        for (method, target, body) in targets {
            attempts += 1;
            let (status, text) = raw_request(
                &server,
                method,
                &target,
                &[("Content-Type", "application/json")],
                body.as_bytes(),
            )
            .await;
            assert_clean(&format!("{method} {target}"), &text);
            if (200..300).contains(&status) {
                // Only harmless successes: an archive or listing that holds nothing outside.
                assert!(
                    target.contains("archive") || target.contains("/tree/"),
                    "{target}: {status}"
                );
            }
        }
    }
    assert!(attempts >= 200, "{attempts} attempts");
    // Escapes that reached storage were logged.
    assert!(server.logs().contains("security.path_rejected"));

    // Listings and the whole-folder ZIP leave outside-pointing symlinks out.
    let v = visitor();
    let root: Value = visit(&server, &v, &t, "/tree/").await.json().await.unwrap();
    let mut names: Vec<&str> = root["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    assert_eq!(names, ["Day 2", "a.jpg", "inside.jpg"]);
    let zip = visit(&server, &v, &t, "/archive")
        .await
        .bytes()
        .await
        .unwrap();
    assert_clean("zip", &String::from_utf8_lossy(&zip));
}

#[tokio::test]
async fn public_responses_say_nothing_about_the_owner() {
    let (server, _alice, t) = fixture().await;
    let v = visitor();
    for tail in [
        "",
        "/tree/",
        "/tree/Day%202",
        "/content/a.jpg",
        "/archive",
        "/content/nope",
    ] {
        let res = visit(&server, &v, &t, tail).await;
        let headers = format!("{:?}", res.headers());
        let text = res.text().await.unwrap();
        assert_clean(tail, &headers);
        assert_clean(tail, &text);
    }
}

#[tokio::test]
async fn every_dead_link_gets_the_same_answer() {
    let (server, alice, _t) = fixture().await;
    let bob = server.user_client("bob", "bob-password-1", None).await;
    let bob_id = me(&server, &bob).await["id"].as_i64().unwrap();
    upload(&server, &bob, "/b.txt", "b").await;
    let revoked = share(&server, &alice, "/Trips/Holiday 2026").await;
    let res = alice
        .delete(server.api(&format!("/shares/{}", revoked["id"])))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let disabled = token_of(&share(&server, &bob, "/b.txt").await);
    let res = alice
        .patch(server.api(&format!("/admin/users/{bob_id}")))
        .json(&json!({"enabled": false}))
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
    let expired = token_of(
        &create_share(
            &server,
            &alice,
            json!({"path": "/Trips/Holiday 2026/a.jpg", "expires_at": "2099-01-01T00:00:00Z"}),
        )
        .await,
    );
    let gone = token_of(&share(&server, &alice, "/Trips/Holiday 2026/Day 2").await);
    std::fs::remove_dir_all(server.files_dir(ADMIN).join("Trips/Holiday 2026/Day 2")).unwrap();
    server.advance_clock(std::time::Duration::from_hours(100 * 365 * 24));

    let v = visitor();
    let reference = comparable(visit(&server, &v, &random_token(), "").await).await;
    assert_eq!(reference.0, 404);
    assert!(reference.2.contains("link_unavailable"));
    for t in [
        token_of(&revoked),
        disabled,
        expired,
        gone,
        "short".into(),
        "x".repeat(44),
    ] {
        assert_eq!(
            comparable(visit(&server, &v, &t, "").await).await,
            reference,
            "{t}"
        );
    }
}

#[tokio::test]
async fn guessing_links_is_throttled_per_ip() {
    let server =
        TestServer::start_with(|c| c.trusted_proxies = vec!["127.0.0.1/32".parse().unwrap()]).await;
    let alice = server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
    upload(&server, &alice, "/a.txt", "a").await;
    let t = token_of(&share(&server, &alice, "/a.txt").await);
    let v = visitor();
    let from = async |ip: &str, token: &str| {
        v.get(public(&server, token, ""))
            .header("x-forwarded-for", ip)
            .send()
            .await
            .unwrap()
    };
    let guesser = "203.0.113.5";
    for _ in 0..10 {
        let res = from(guesser, &random_token()).await;
        expect_error(res, StatusCode::NOT_FOUND, "link_unavailable").await;
    }
    for _ in 0..990 {
        let res = from(guesser, &random_token()).await;
        assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
    }
    let res = from(guesser, &t).await;
    assert!(res.headers().contains_key("retry-after"));
    expect_error(res, StatusCode::TOO_MANY_REQUESTS, "rate_limited").await;
    // Another IP, and signing in from the same one, are unaffected.
    assert_eq!(from("203.0.113.6", &t).await.status(), StatusCode::OK);
    let res = client()
        .post(server.api("/session"))
        .header("x-forwarded-for", "203.0.113.5")
        .json(&json!({"username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(server.logs().contains("share access refused"));
}

#[tokio::test]
async fn public_responses_carry_privacy_headers() {
    let (server, _alice, t) = fixture().await;
    let v = visitor();
    let check = |res: &reqwest::Response, what: &str| {
        let h = res.headers();
        assert_eq!(h["x-robots-tag"], "noindex, nofollow, noarchive", "{what}");
        assert_eq!(h["referrer-policy"], "no-referrer", "{what}");
        assert_eq!(h["cache-control"], "private, no-store", "{what}");
    };
    for tail in [
        "",
        "/tree/",
        "/content/a.jpg",
        "/archive",
        "/content/nope",
        "/nope",
    ] {
        check(&visit(&server, &v, &t, tail).await, tail);
    }
    check(&visit(&server, &v, &random_token(), "").await, "unknown");
    check(
        &v.delete(public(&server, &t, "/content/a.jpg"))
            .send()
            .await
            .unwrap(),
        "405",
    );
    check(
        &v.put(public(&server, &t, "/content/x"))
            .body("x")
            .send()
            .await
            .unwrap(),
        "403",
    );

    // Share pages themselves are not indexed either.
    let res = v.get(server.url(&format!("/s/{t}"))).send().await.unwrap();
    assert_eq!(
        res.headers()["x-robots-tag"],
        "noindex, nofollow, noarchive"
    );
    assert_eq!(res.headers()["referrer-policy"], "no-referrer");
}

// ── Story 3 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn guessing_link_passwords_is_throttled() {
    let server =
        TestServer::start_with(|c| c.trusted_proxies = vec!["127.0.0.1/32".parse().unwrap()]).await;
    let alice = server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
    upload(&server, &alice, "/a.txt", "a").await;
    let t = token_of(
        &create_share(
            &server,
            &alice,
            json!({"path": "/a.txt", "password": "correct horse battery"}),
        )
        .await,
    );
    let v = visitor();
    let attempt = async |ip: &str, password: &str| {
        v.post(public(&server, &t, "/unlock"))
            .header("x-forwarded-for", ip)
            .json(&json!({ "password": password }))
            .send()
            .await
            .unwrap()
    };
    let mut evaluated = 0;
    for i in 0..1000 {
        let res = attempt("198.51.100.20", &format!("wrong-password-{i}")).await;
        match res.status() {
            StatusCode::UNAUTHORIZED => evaluated += 1,
            StatusCode::TOO_MANY_REQUESTS => {}
            other => panic!("attempt {i}: {other}"),
        }
    }
    assert_eq!(
        evaluated, 10,
        "blocked within the first 10 failures (SC-005)"
    );
    // Even the right password waits once blocked.
    expect_error(
        attempt("198.51.100.20", "correct horse battery").await,
        StatusCode::TOO_MANY_REQUESTS,
        "rate_limited",
    )
    .await;
    // Other IPs are unaffected, and so is signing in from the same one.
    assert_eq!(
        attempt("198.51.100.21", "correct horse battery")
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    let res = client()
        .post(server.api("/session"))
        .header("x-forwarded-for", "198.51.100.20")
        .json(&json!({"username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // And the other way round: failed sign-ins do not block links.
    for _ in 0..12 {
        client()
            .post(server.api("/session"))
            .header("x-forwarded-for", "198.51.100.30")
            .json(&json!({"username": ADMIN, "password": "wrong wrong wrong"}))
            .send()
            .await
            .unwrap();
    }
    assert_eq!(
        attempt("198.51.100.30", "correct horse battery")
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
}

// ── Story 4 ────────────────────────────────────────────────────────────────────────────────

fn digest(root: &std::path::Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    let mut out = std::collections::BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir).unwrap() {
            let e = e.unwrap();
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            if md.is_dir() {
                stack.push(e.path());
            } else if md.is_file() {
                let rel = e
                    .path()
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                out.insert(rel, std::fs::read(e.path()).unwrap());
            }
        }
    }
    out
}

#[tokio::test]
#[allow(clippy::too_many_lines)] // the attempt table
async fn upload_links_never_change_or_remove_existing_items() {
    let (server, alice, _t) = fixture().await;
    let up = create_share(
        &server,
        &alice,
        json!({"path": "/Trips/Holiday 2026", "allow_upload": true}),
    )
    .await;
    let t = token_of(&up);
    let root = server.files_dir(ADMIN).join("Trips");
    let before = digest(&root);

    let base = format!("/api/v1/public/s/{t}");
    let targets = [
        "a.jpg",
        "Day%202",
        "Day%202/c.txt",
        "escape",
        "escape/secret.txt",
        "..%2FPrivate%2Fsecret.txt",
        "",
        "%2e%2e/Private",
    ];
    let mut attempts = 0;
    for target in targets {
        for (method, path, headers, body) in [
            (
                "DELETE",
                format!("{base}/content/{target}"),
                vec![],
                String::new(),
            ),
            (
                "MOVE",
                format!("{base}/content/{target}"),
                vec![("Destination", "/x")],
                String::new(),
            ),
            (
                "PATCH",
                format!("{base}/content/{target}"),
                vec![],
                "x".into(),
            ),
            (
                "PROPPATCH",
                format!("{base}/content/{target}"),
                vec![],
                String::new(),
            ),
            (
                "POST",
                format!("{base}/move"),
                vec![("Content-Type", "application/json")],
                json!({"from": format!("/{target}"), "to": "/moved"}).to_string(),
            ),
            (
                "POST",
                format!("{base}/copy"),
                vec![("Content-Type", "application/json")],
                json!({"from": format!("/{target}"), "to": "/a.jpg", "conflict": "replace"})
                    .to_string(),
            ),
            (
                "POST",
                format!("{base}/delete"),
                vec![("Content-Type", "application/json")],
                json!({"paths": [format!("/{target}")]}).to_string(),
            ),
            (
                "PUT",
                format!("{base}/content/{target}?conflict=replace"),
                vec![],
                "REPLACED".into(),
            ),
            (
                "PUT",
                format!("{base}/content/{target}"),
                vec![("If-Match", "*")],
                "REPLACED".into(),
            ),
            (
                "PUT",
                format!("{base}/content/{target}"),
                vec![("If-None-Match", "*")],
                "REPLACED".into(),
            ),
            (
                "PUT",
                format!("{base}/content/{target}"),
                vec![("Overwrite", "T")],
                "REPLACED".into(),
            ),
            (
                "POST",
                format!("{base}/folders"),
                vec![("Content-Type", "application/json")],
                json!({"path": format!("/{target}")}).to_string(),
            ),
            ("DELETE", format!("{base}/folders"), vec![], String::new()),
        ] {
            attempts += 1;
            let (_, text) = raw_request(&server, method, &path, &headers, body.as_bytes()).await;
            // Names the visitor typed may be echoed back (a folder literally called
            // `..%2FPrivate%2Fsecret.txt` is created inside the shared folder); what must never
            // appear is content or places outside it.
            for word in ["TOP SECRET", "Trips", "alice"] {
                assert!(!text.contains(word), "{method} {path}: {word:?} in {text}");
            }
        }
    }
    assert!(attempts >= 100, "{attempts}");

    // Nothing that existed was changed or removed; only new items were added.
    let after = digest(&root);
    for (path, bytes) in &before {
        assert_eq!(
            after.get(path),
            Some(bytes),
            "{path} changed or disappeared"
        );
    }
    assert!(
        server
            .files_dir(ADMIN)
            .join("Trips/Private/secret.txt")
            .exists()
    );
    assert_eq!(
        std::fs::read(server.files_dir(ADMIN).join("Trips/Private/secret.txt")).unwrap(),
        b"TOP SECRET"
    );
}
