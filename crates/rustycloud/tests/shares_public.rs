//! Spec 008: what visitors can do through a link (`/api/v1/public/s/{token}…`).

mod common;

use std::io::Read as _;

use common::*;
use reqwest::{Client, StatusCode, header};
use serde_json::{Value, json};

async fn json_of(res: reqwest::Response) -> Value {
    assert!(res.status().is_success(), "{}: {}", res.url(), res.status());
    res.json().await.unwrap()
}

/// Alice with `Holiday 2026/{a.jpg, notes.txt, Day 2/c.txt}`, `big.bin` and a sibling
/// `Private/secret.txt`.
async fn fixture() -> (TestServer, Client) {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/Holiday 2026/a.jpg", "jpeg-bytes").await;
    upload(&server, &alice, "/Holiday 2026/notes.txt", "notes").await;
    upload(&server, &alice, "/Holiday 2026/Day 2/c.txt", "day two").await;
    upload(&server, &alice, "/Private/secret.txt", "secret").await;
    (server, alice)
}

// ── Story 1 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn file_links_serve_the_file() {
    let (server, alice) = fixture().await;
    let data: Vec<u8> = (0..50 * 1024 * 1024u32).map(|i| (i % 251) as u8).collect();
    upload(&server, &alice, "/big.bin", data.clone()).await;
    let t = token_of(&share(&server, &alice, "/big.bin").await);
    let v = visitor();

    let info = json_of(visit(&server, &v, &t, "").await).await;
    assert_eq!(info["name"], "big.bin");
    assert_eq!(info["kind"], "file");
    assert_eq!(info["size"], data.len());
    assert_eq!(info["allow_upload"], false);
    assert!(info["etag"].is_string() && info["modified"].is_string());
    assert!(info.get("path").is_none(), "{info}");

    let res = visit(&server, &v, &t, "/content/").await;
    assert_eq!(res.status(), StatusCode::OK);
    let h = res.headers().clone();
    assert!(
        h[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );
    assert_eq!(h[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(h[header::CONTENT_SECURITY_POLICY], "sandbox");
    assert_eq!(h[header::ACCEPT_RANGES], "bytes");
    assert_eq!(h[header::CACHE_CONTROL], "private, no-store");
    assert_eq!(res.bytes().await.unwrap(), data);

    // Resume an interrupted download (FR-011).
    let res = v
        .get(public(&server, &t, "/content/"))
        .header(header::RANGE, "bytes=1000000-")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(res.bytes().await.unwrap(), data[1_000_000..]);
    let res = v
        .head(public(&server, &t, "/content/"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers()[header::CONTENT_LENGTH],
        data.len().to_string()
    );

    // A file link has no inside.
    for tail in ["/content/x", "/tree/", "/archive"] {
        let res = visit(&server, &v, &t, tail).await;
        expect_error(res, StatusCode::CONFLICT, "invalid_destination").await;
    }
    // The bare `/content` works too.
    assert_eq!(
        visit(&server, &v, &t, "/content").await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn folder_links_browse_download_and_zip() {
    let (server, alice) = fixture().await;
    let t = token_of(&share(&server, &alice, "/Holiday 2026").await);
    let v = visitor();

    let info = json_of(visit(&server, &v, &t, "").await).await;
    assert_eq!(info["name"], "Holiday 2026");
    assert_eq!(info["kind"], "folder");
    assert!(info.get("size").is_none());

    let root = json_of(visit(&server, &v, &t, "/tree/").await).await;
    assert_eq!(root["folder"]["name"], "Holiday 2026");
    assert_eq!(root["folder"]["path"], "/");
    let mut paths: Vec<&str> = root["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["path"].as_str().unwrap())
        .collect();
    paths.sort_unstable();
    assert_eq!(paths, ["/Day 2", "/a.jpg", "/notes.txt"]);
    assert!(root["entries"][0].get("shared").is_none());
    assert_eq!(json_of(visit(&server, &v, &t, "/tree").await).await, root);

    let day2 = json_of(visit(&server, &v, &t, "/tree/Day%202").await).await;
    assert_eq!(day2["entries"][0]["path"], "/Day 2/c.txt");
    let res = visit(&server, &v, &t, "/content/Day%202/c.txt").await;
    assert_eq!(res.text().await.unwrap(), "day two");
    expect_error(
        visit(&server, &v, &t, "/content/nope").await,
        StatusCode::NOT_FOUND,
        "not_found",
    )
    .await;
    expect_error(
        visit(&server, &v, &t, "/tree/notes.txt").await,
        StatusCode::CONFLICT,
        "invalid_destination",
    )
    .await;
    expect_error(
        visit(&server, &v, &t, "/content/").await,
        StatusCode::CONFLICT,
        "invalid_destination",
    )
    .await;

    // The whole folder as one ZIP, named after it.
    let res = visit(&server, &v, &t, "/archive").await;
    assert_eq!(res.status(), StatusCode::OK);
    assert!(
        res.headers()[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .contains("Holiday 2026.zip")
    );
    let zip = res.bytes().await.unwrap();
    let names = zip_names(&zip);
    assert_eq!(names, ["Day 2/", "Day 2/c.txt", "a.jpg", "notes.txt"]);
    // A subfolder, and one item of it.
    let res = visit(&server, &v, &t, "/archive?dir=%2FDay%202").await;
    assert!(
        res.headers()[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .contains("Day 2.zip")
    );
    assert_eq!(zip_names(&res.bytes().await.unwrap()), ["c.txt"]);
    let res = visit(&server, &v, &t, "/archive?dir=%2FDay%202&name=c.txt").await;
    assert_eq!(zip_names(&res.bytes().await.unwrap()), ["c.txt"]);
}

/// Names in a ZIP, sorted.
fn zip_names(bytes: &[u8]) -> Vec<String> {
    // Central directory: signature 0x02014b50, name length at +28, name at +46.
    let mut names = Vec::new();
    let mut i = 0;
    while i + 46 <= bytes.len() {
        if bytes[i..i + 4] == [0x50, 0x4b, 0x01, 0x02] {
            let n = u16::from_le_bytes([bytes[i + 28], bytes[i + 29]]) as usize;
            let extra = u16::from_le_bytes([bytes[i + 30], bytes[i + 31]]) as usize;
            let comment = u16::from_le_bytes([bytes[i + 32], bytes[i + 33]]) as usize;
            let mut name = String::new();
            (&bytes[i + 46..i + 46 + n])
                .read_to_string(&mut name)
                .unwrap();
            names.push(name);
            i += 46 + n + extra + comment;
        } else {
            i += 1;
        }
    }
    names.sort();
    names
}

#[tokio::test]
async fn revoked_links_stop_on_the_next_request() {
    let (server, alice) = fixture().await;
    let data = vec![7u8; 8 * 1024 * 1024];
    upload(&server, &alice, "/Holiday 2026/big.bin", data.clone()).await;
    let s = share(&server, &alice, "/Holiday 2026").await;
    let t = token_of(&s);
    let v = visitor();
    assert_eq!(
        visit(&server, &v, &t, "/tree/").await.status(),
        StatusCode::OK
    );

    // A download already streaming may finish.
    let mut running = visit(&server, &v, &t, "/content/big.bin").await;
    let first = running.chunk().await.unwrap().unwrap();
    let res = alice
        .delete(server.api(&format!("/shares/{}", s["id"])))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let mut got = first.len();
    while let Some(chunk) = running.chunk().await.unwrap() {
        got += chunk.len();
    }
    assert_eq!(got, data.len());

    // Everything after it is refused, resuming included.
    for tail in ["", "/tree/", "/content/notes.txt", "/archive"] {
        expect_error(
            visit(&server, &v, &t, tail).await,
            StatusCode::NOT_FOUND,
            "link_unavailable",
        )
        .await;
    }
    let res = v
        .get(public(&server, &t, "/content/big.bin"))
        .header(header::RANGE, format!("bytes={got}-"))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::NOT_FOUND, "link_unavailable").await;
}

#[tokio::test]
async fn visitors_cannot_change_anything_through_a_read_only_link() {
    let (server, alice) = fixture().await;
    let t = token_of(&share(&server, &alice, "/Holiday 2026").await);
    let v = visitor();
    let res = v
        .put(public(&server, &t, "/content/new.txt"))
        .body("x")
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "uploads_not_allowed").await;
    let res = v
        .post(public(&server, &t, "/folders"))
        .json(&json!({"path": "/New"}))
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "uploads_not_allowed").await;
    let res = v
        .delete(public(&server, &t, "/content/notes.txt"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED);
    for route in ["/move", "/copy", "/delete"] {
        let res = v
            .post(public(&server, &t, route))
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "{route}");
    }
    assert_eq!(
        names(&server, &alice, "/Holiday 2026").await,
        ["Day 2", "a.jpg", "notes.txt"]
    );
    assert_eq!(
        download(&server, &alice, "/Holiday 2026/notes.txt")
            .await
            .text()
            .await
            .unwrap(),
        "notes"
    );
}

#[tokio::test]
async fn unknown_tokens_and_routes() {
    let (server, alice) = fixture().await;
    let t = token_of(&share(&server, &alice, "/Holiday 2026").await);
    let v = visitor();
    expect_error(
        visit(&server, &v, &random_token(), "").await,
        StatusCode::NOT_FOUND,
        "link_unavailable",
    )
    .await;
    expect_error(
        visit(&server, &v, "short", "").await,
        StatusCode::NOT_FOUND,
        "link_unavailable",
    )
    .await;
    expect_error(
        visit(&server, &v, &t, "/nope").await,
        StatusCode::NOT_FOUND,
        "not_found",
    )
    .await;
}

// ── Story 3 ────────────────────────────────────────────────────────────────────────────────

const PASSWORD: &str = "correct horse battery";

async fn unlock(server: &TestServer, v: &Client, t: &str, password: &str) -> reqwest::Response {
    v.post(public(server, t, "/unlock"))
        .json(&json!({ "password": password }))
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn password_links_reveal_nothing_until_unlocked() {
    let (server, alice) = fixture().await;
    let s = create_share(
        &server,
        &alice,
        json!({"path": "/Holiday 2026", "password": PASSWORD}),
    )
    .await;
    let t = token_of(&s);
    let v = visitor();
    for tail in ["", "/tree/", "/content/notes.txt", "/archive"] {
        let res = visit(&server, &v, &t, tail).await;
        let body = expect_error(res, StatusCode::UNAUTHORIZED, "link_locked").await;
        let text = body.to_string();
        assert!(
            !text.contains("Holiday") && !text.contains("folder") && !text.contains("size"),
            "{text}"
        );
    }
    expect_error(
        unlock(&server, &v, &t, "wrong password!").await,
        StatusCode::UNAUTHORIZED,
        "wrong_password",
    )
    .await;

    let res = unlock(&server, &v, &t, PASSWORD).await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let cookie = res.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .to_string();
    assert!(cookie.starts_with("rc_share="), "{cookie}");
    assert!(
        cookie.contains(&format!("; Path=/api/v1/public/s/{t};")),
        "{cookie}"
    );
    assert!(
        cookie.contains("; HttpOnly") && cookie.contains("; SameSite=Strict"),
        "{cookie}"
    );
    assert!(
        !cookie.to_ascii_lowercase().contains("max-age")
            && !cookie.to_ascii_lowercase().contains("expires")
    );
    assert!(!cookie.contains("Secure"), "plain HTTP: {cookie}");
    for tail in ["", "/tree/", "/content/notes.txt", "/archive"] {
        assert_eq!(
            visit(&server, &v, &t, tail).await.status(),
            StatusCode::OK,
            "{tail}"
        );
    }

    // The cookie unlocks this link only.
    let other = token_of(
        &create_share(
            &server,
            &alice,
            json!({"path": "/Holiday 2026", "password": PASSWORD}),
        )
        .await,
    );
    let value = cookie.split(';').next().unwrap().to_string();
    let res = client()
        .get(public(&server, &other, ""))
        .header(header::COOKIE, value)
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::UNAUTHORIZED, "link_locked").await;
}

#[tokio::test]
async fn unlocks_last_24_hours_and_end_when_the_password_changes() {
    let (server, alice) = fixture().await;
    let s = create_share(
        &server,
        &alice,
        json!({"path": "/Holiday 2026", "password": PASSWORD}),
    )
    .await;
    let t = token_of(&s);
    let v = visitor();
    assert_eq!(
        unlock(&server, &v, &t, PASSWORD).await.status(),
        StatusCode::NO_CONTENT
    );
    server.advance_clock(std::time::Duration::from_hours(23));
    assert_eq!(visit(&server, &v, &t, "").await.status(), StatusCode::OK);
    server.advance_clock(std::time::Duration::from_secs(3601));
    expect_error(
        visit(&server, &v, &t, "").await,
        StatusCode::UNAUTHORIZED,
        "link_locked",
    )
    .await;

    // A new unlock, then the owner changes the password: locked again.
    let alice = server.login(ADMIN, ADMIN_PASSWORD).await;
    assert_eq!(
        unlock(&server, &v, &t, PASSWORD).await.status(),
        StatusCode::NO_CONTENT
    );
    let res = alice
        .patch(server.api(&format!("/shares/{}", s["id"])))
        .json(&json!({"password": "another long password"}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    expect_error(
        visit(&server, &v, &t, "").await,
        StatusCode::UNAUTHORIZED,
        "link_locked",
    )
    .await;
    expect_error(
        unlock(&server, &v, &t, PASSWORD).await,
        StatusCode::UNAUTHORIZED,
        "wrong_password",
    )
    .await;
    assert_eq!(
        unlock(&server, &v, &t, "another long password")
            .await
            .status(),
        StatusCode::NO_CONTENT
    );

    // Removing it opens the link for everyone.
    let res = alice
        .patch(server.api(&format!("/shares/{}", s["id"])))
        .json(&json!({"password": null}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        visit(&server, &visitor(), &t, "").await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn unlock_cookies_are_secure_on_https() {
    let server =
        TestServer::start_with(|c| c.public_url = Some("https://cloud.example.com".into())).await;
    let alice = server.setup_admin(ADMIN, ADMIN_PASSWORD).await;
    upload(&server, &alice, "/a.txt", "a").await;
    let t = token_of(
        &create_share(
            &server,
            &alice,
            json!({"path": "/a.txt", "password": PASSWORD}),
        )
        .await,
    );
    let res = unlock(&server, &visitor(), &t, PASSWORD).await;
    assert!(
        res.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .ends_with("; Secure")
    );
}

#[tokio::test]
async fn expired_links_stop_and_come_back_when_extended() {
    let (server, alice) = fixture().await;
    let soon =
        rustycloud_core::clock::format_rfc3339(server.clock.now() + time::Duration::hours(1));
    let s = create_share(
        &server,
        &alice,
        json!({"path": "/Holiday 2026", "password": PASSWORD, "expires_at": soon}),
    )
    .await;
    let t = token_of(&s);
    let v = visitor();
    assert_eq!(
        unlock(&server, &v, &t, PASSWORD).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        visit(&server, &v, &t, "/tree/").await.status(),
        StatusCode::OK
    );
    server.advance_clock(std::time::Duration::from_hours(2));
    // Expired: not available, even with a valid unlock.
    expect_error(
        visit(&server, &v, &t, "/tree/").await,
        StatusCode::NOT_FOUND,
        "link_unavailable",
    )
    .await;
    expect_error(
        unlock(&server, &v, &t, PASSWORD).await,
        StatusCode::NOT_FOUND,
        "link_unavailable",
    )
    .await;

    let alice = server.login(ADMIN, ADMIN_PASSWORD).await;
    let later =
        rustycloud_core::clock::format_rfc3339(server.clock.now() + time::Duration::days(1));
    let res = alice
        .patch(server.api(&format!("/shares/{}", s["id"])))
        .json(&json!({"expires_at": later}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        visit(&server, &v, &t, "/tree/").await.status(),
        StatusCode::OK,
        "same address, same unlock"
    );
}

// ── Story 4 ────────────────────────────────────────────────────────────────────────────────

async fn put_as_visitor(
    server: &TestServer,
    v: &Client,
    t: &str,
    path: &str,
    body: impl Into<reqwest::Body>,
) -> reqwest::Response {
    v.put(public(
        server,
        t,
        &format!("/content/{}", enc(path.trim_start_matches('/'))),
    ))
    .body(body)
    .send()
    .await
    .unwrap()
}

async fn upload_link(server: &TestServer, owner: &Client, path: &str) -> Value {
    create_share(server, owner, json!({"path": path, "allow_upload": true})).await
}

#[tokio::test]
async fn visitors_add_files_and_never_replace_anything() {
    let (server, alice) = fixture().await;
    let t = token_of(&upload_link(&server, &alice, "/Holiday 2026").await);
    let v = visitor();

    let res = put_as_visitor(&server, &v, &t, "/new.txt", "new").await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let entry: Value = res.json().await.unwrap();
    assert_eq!(entry["path"], "/new.txt");
    assert_eq!(
        download(&server, &alice, "/Holiday 2026/new.txt")
            .await
            .text()
            .await
            .unwrap(),
        "new"
    );

    // A taken name keeps both, whatever the request asks for.
    for (i, url) in [
        public(&server, &t, "/content/notes.txt"),
        public(&server, &t, "/content/notes.txt?conflict=replace"),
    ]
    .into_iter()
    .enumerate()
    {
        let res = v
            .put(url)
            .header("if-match", "*")
            .body(format!("visitor {i}"))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let entry: Value = res.json().await.unwrap();
        assert_eq!(entry["name"], format!("notes ({}).txt", i + 1));
    }
    assert_eq!(
        download(&server, &alice, "/Holiday 2026/notes.txt")
            .await
            .text()
            .await
            .unwrap(),
        "notes"
    );

    // Folder trees: parents are created.
    let res = put_as_visitor(&server, &v, &t, "/Drop/A/B/c.txt", "deep").await;
    assert_eq!(res.status(), StatusCode::CREATED);
    assert_eq!(
        download(&server, &alice, "/Holiday 2026/Drop/A/B/c.txt")
            .await
            .text()
            .await
            .unwrap(),
        "deep"
    );
    // Empty folders: created once, then left as they are.
    let mkdir = |path: &str| {
        v.post(public(&server, &t, "/folders"))
            .json(&json!({ "path": path }))
            .send()
    };
    assert_eq!(mkdir("/Empty").await.unwrap().status(), StatusCode::CREATED);
    assert_eq!(mkdir("/Empty").await.unwrap().status(), StatusCode::OK);
    expect_error(
        mkdir("/notes.txt").await.unwrap(),
        StatusCode::CONFLICT,
        "already_exists",
    )
    .await;
    // Visitors see what others added.
    let root: Value = visit(&server, &visitor(), &t, "/tree/")
        .await
        .json()
        .await
        .unwrap();
    let names: Vec<&str> = root["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    for name in ["new.txt", "notes (1).txt", "Drop", "Empty"] {
        assert!(names.contains(&name), "{name} in {names:?}");
    }
}

#[tokio::test]
async fn uploads_need_a_folder_link_that_allows_them() {
    let (server, alice) = fixture().await;
    let v = visitor();
    let read_only = token_of(&share(&server, &alice, "/Holiday 2026").await);
    let file = token_of(&share(&server, &alice, "/Holiday 2026/notes.txt").await);
    for t in [&read_only, &file] {
        let res = put_as_visitor(&server, &v, t, "/x.txt", "x").await;
        expect_error(res, StatusCode::FORBIDDEN, "uploads_not_allowed").await;
    }
    // Cross-site writes are refused like every API write.
    let up = upload_link(&server, &alice, "/Holiday 2026").await;
    let t = token_of(&up);
    let res = v
        .put(public(&server, &t, "/content/x.txt"))
        .header("origin", "https://evil.example")
        .header("sec-fetch-site", "cross-site")
        .body("x")
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::FORBIDDEN, "csrf_rejected").await;

    // Turned off while an upload is running: that one finishes, the next is refused.
    let (tx, body) = held_body();
    let running = tokio::spawn({
        let url = public(&server, &t, "/content/slow.bin");
        let v = v.clone();
        async move { v.put(url).body(body).send().await.unwrap() }
    });
    tx.send(vec![1; 1024]).await.unwrap();
    wait_for_entries(&server.uploads_dir(ADMIN), 1).await;
    let res = alice
        .patch(server.api(&format!("/shares/{}", up["id"])))
        .json(&json!({"allow_upload": false}))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    tx.send(vec![2; 1024]).await.unwrap();
    drop(tx);
    assert_eq!(running.await.unwrap().status(), StatusCode::CREATED);
    let res = put_as_visitor(&server, &v, &t, "/after.txt", "x").await;
    expect_error(res, StatusCode::FORBIDDEN, "uploads_not_allowed").await;
}

#[tokio::test]
async fn full_owners_get_no_room_without_numbers() {
    let (server, _admin) = TestServer::with_admin().await;
    let bob = server
        .user_client("bob", "bob-password-1", Some(10_000))
        .await;
    upload(&server, &bob, "/Drop/a.txt", vec![b'a'; 4_000]).await;
    let t = token_of(&upload_link(&server, &bob, "/Drop").await);
    let v = visitor();
    assert_eq!(
        put_as_visitor(&server, &v, &t, "/b.bin", vec![b'b'; 4_000])
            .await
            .status(),
        StatusCode::CREATED
    );
    let res = put_as_visitor(&server, &v, &t, "/c.bin", vec![b'c'; 4_000]).await;
    let body = expect_error(res, StatusCode::INSUFFICIENT_STORAGE, "no_room").await;
    assert_eq!(body["message"], "This folder has no room left.");
    assert!(
        !body.to_string().chars().any(|c| c.is_ascii_digit()),
        "{body}"
    );
    assert_eq!(
        std::fs::read_dir(server.uploads_dir("bob"))
            .unwrap()
            .count(),
        0,
        "no partial file"
    );
    assert!(!server.files_dir("bob").join("Drop/c.bin").exists());
    // The owner's own counter includes the visitor's upload.
    assert_eq!(me(&server, &bob).await["used_bytes"], 8_000);
}

#[tokio::test]
#[allow(clippy::cast_possible_truncation)] // byte patterns from small counters
async fn many_uploads_arrive_intact() {
    const CHUNK: usize = 1 << 20;
    let (server, alice) = fixture().await;
    let t = token_of(&upload_link(&server, &alice, "/Holiday 2026").await);
    let v = visitor();
    // 100 files, every fourth one named like an earlier one.
    let mut expected = std::collections::BTreeMap::new();
    for i in 0..100u32 {
        let name = format!("batch/f{}.bin", if i % 4 == 3 { i - 1 } else { i });
        let data: Vec<u8> = (0..(1000 + i * 37)).map(|b| (b ^ i) as u8).collect();
        let res = put_as_visitor(&server, &v, &t, &name, data.clone()).await;
        assert_eq!(res.status(), StatusCode::CREATED);
        let entry: Value = res.json().await.unwrap();
        assert!(
            expected
                .insert(entry["path"].as_str().unwrap().to_string(), data)
                .is_none()
        );
    }
    // A large file, streamed in chunks.
    let chunks = 128;
    let stream = futures_util::stream::iter(
        (0..chunks).map(|i| Ok::<_, std::io::Error>(vec![i as u8; CHUNK])),
    );
    let res = put_as_visitor(
        &server,
        &v,
        &t,
        "/big.bin",
        reqwest::Body::wrap_stream(stream),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let big = std::fs::read(server.files_dir(ADMIN).join("Holiday 2026/big.bin")).unwrap();
    assert_eq!(big.len(), CHUNK * chunks);
    assert!(
        big.chunks(CHUNK)
            .enumerate()
            .all(|(i, c)| c.iter().all(|&b| b == i as u8))
    );

    assert_eq!(expected.len(), 100);
    for (path, data) in &expected {
        let on_disk =
            std::fs::read(server.files_dir(ADMIN).join(format!("Holiday 2026{path}"))).unwrap();
        assert_eq!(&on_disk, data, "{path}");
    }
    // Clashes kept under new names; the originals are unchanged.
    assert!(expected.contains_key("/batch/f2 (1).bin"));
}
