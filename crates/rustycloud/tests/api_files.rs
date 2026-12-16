//! Story 1 through the web API: upload, list, download, organize, conflicts and archives
//! (scenarios 1, 2, 4, 5; FR-002–FR-006, FR-008, FR-009, SC-004).

mod common;

use std::time::{Duration, Instant};

use common::*;
use reqwest::StatusCode;
use serde_json::{Value, json};

fn bytes(n: usize, seed: u8) -> Vec<u8> {
    (0..n)
        .map(|i| {
            u8::try_from(i % 256)
                .unwrap()
                .wrapping_mul(31)
                .wrapping_add(seed)
        })
        .collect()
}

#[tokio::test]
async fn upload_files_and_folders_then_list_and_download_identical_bytes() {
    let (server, alice) = TestServer::with_admin().await;
    let a = bytes(10_000, 1);
    let b = bytes(70_000, 2);

    let res = put(&server, &alice, "/a.txt", a.clone()).await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let etag_header = res.headers()["etag"].to_str().unwrap().to_string();
    let entry: Value = res.json().await.unwrap();
    assert_eq!(entry["name"], "a.txt");
    assert_eq!(entry["path"], "/a.txt");
    assert_eq!(entry["kind"], "file");
    assert_eq!(entry["size"], 10_000);
    assert!(entry["modified"].as_str().unwrap().ends_with('Z'));
    assert_eq!(
        etag_header.trim_matches('"'),
        entry["etag"].as_str().unwrap()
    );

    // A folder upload: missing parents are created.
    let entry = upload(&server, &alice, "/docs/sub/b.bin", b.clone()).await;
    assert_eq!(entry["path"], "/docs/sub/b.bin");

    let listing: Value = tree(&server, &alice, "/").await.json().await.unwrap();
    assert_eq!(listing["folder"]["path"], "/");
    assert_eq!(listing["folder"]["kind"], "folder");
    let entries = listing["entries"].as_array().unwrap();
    let docs = entries.iter().find(|e| e["name"] == "docs").unwrap();
    assert_eq!(docs["kind"], "folder");
    assert!(docs.get("size").is_none());
    assert!(docs["etag"].is_string() && docs["modified"].is_string());
    assert!(
        entries
            .iter()
            .any(|e| e["name"] == "a.txt" && e["size"] == 10_000)
    );

    let one: Value = tree(&server, &alice, "/docs/sub/b.bin")
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(one["kind"], "file");
    assert_eq!(one["size"], 70_000);

    for (path, data) in [("/a.txt", &a), ("/docs/sub/b.bin", &b)] {
        let res = download(&server, &alice, path).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert!(res.headers().contains_key("etag"));
        assert_eq!(&res.bytes().await.unwrap()[..], &data[..]);
    }
    // FR-006: plain files on disk, with the names and structure the user sees.
    assert_eq!(
        std::fs::read(server.files_dir(ADMIN).join("docs/sub/b.bin")).unwrap(),
        b
    );
    assert_eq!(
        std::fs::read(server.files_dir(ADMIN).join("a.txt")).unwrap(),
        a
    );

    assert_eq!(
        tree(&server, &alice, "/missing").await.status(),
        StatusCode::NOT_FOUND
    );
    expect_error(
        download(&server, &alice, "/missing.txt").await,
        StatusCode::NOT_FOUND,
        "not_found",
    )
    .await;
}

#[tokio::test]
async fn single_byte_ranges() {
    let (server, alice) = TestServer::with_admin().await;
    let data = bytes(1000, 7);
    upload(&server, &alice, "/r.bin", data.clone()).await;
    let url = server.api("/content/r.bin");

    let res = alice
        .get(&url)
        .header("range", "bytes=2-5")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(res.headers()["content-range"], "bytes 2-5/1000");
    assert_eq!(&res.bytes().await.unwrap()[..], &data[2..=5]);

    let res = alice
        .get(&url)
        .header("range", "bytes=990-")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(&res.bytes().await.unwrap()[..], &data[990..]);

    let res = alice
        .get(&url)
        .header("range", "bytes=-3")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(&res.bytes().await.unwrap()[..], &data[997..]);

    let res = alice
        .get(&url)
        .header("range", "bytes=5000-6000")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(res.headers()["content-range"], "bytes */1000");
}

#[tokio::test]
async fn rename_move_and_copy() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/a.txt", "hello").await;
    upload(&server, &alice, "/dir/inner/x.txt", "x").await;

    let res = post_json(
        &server,
        &alice,
        "/move",
        json!({"from": "/a.txt", "to": "/renamed.txt"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    let e: Value = res.json().await.unwrap();
    assert_eq!(e["path"], "/renamed.txt");
    assert_eq!(
        download(&server, &alice, "/a.txt").await.status(),
        StatusCode::NOT_FOUND
    );

    upload(&server, &alice, "/target/keep.txt", "k").await;
    let res = post_json(
        &server,
        &alice,
        "/move",
        json!({"from": "/renamed.txt", "to": "/target/renamed.txt"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        names(&server, &alice, "/target").await,
        ["keep.txt", "renamed.txt"]
    );

    let res = post_json(
        &server,
        &alice,
        "/copy",
        json!({"from": "/dir", "to": "/dir-copy"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let e: Value = res.json().await.unwrap();
    assert_eq!(e["kind"], "folder");
    assert_eq!(
        download(&server, &alice, "/dir-copy/inner/x.txt")
            .await
            .text()
            .await
            .unwrap(),
        "x"
    );
    assert_eq!(
        download(&server, &alice, "/dir/inner/x.txt")
            .await
            .text()
            .await
            .unwrap(),
        "x"
    );

    let res = post_json(
        &server,
        &alice,
        "/copy",
        json!({"from": "/target/keep.txt", "to": "/keep-copy.txt"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
    assert_eq!(
        download(&server, &alice, "/keep-copy.txt")
            .await
            .text()
            .await
            .unwrap(),
        "k"
    );

    // Into itself.
    for op in ["/move", "/copy"] {
        let res = post_json(
            &server,
            &alice,
            op,
            json!({"from": "/dir", "to": "/dir/inner/dir"}),
        )
        .await;
        expect_error(res, StatusCode::CONFLICT, "invalid_destination").await;
    }
    let res = post_json(
        &server,
        &alice,
        "/move",
        json!({"from": "/nope", "to": "/nope2"}),
    )
    .await;
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
    // Destination parent must exist.
    let res = post_json(
        &server,
        &alice,
        "/move",
        json!({"from": "/dir", "to": "/no/such/parent"}),
    )
    .await;
    expect_error(res, StatusCode::NOT_FOUND, "not_found").await;
}

#[tokio::test]
async fn folders() {
    let (server, alice) = TestServer::with_admin().await;
    let res = post_json(&server, &alice, "/folders", json!({"path": "/New folder"})).await;
    assert_eq!(res.status(), StatusCode::CREATED);
    let e: Value = res.json().await.unwrap();
    assert_eq!(e["kind"], "folder");
    assert_eq!(e["name"], "New folder");
    assert!(server.files_dir(ADMIN).join("New folder").is_dir());
    let res = post_json(&server, &alice, "/folders", json!({"path": "/New folder"})).await;
    expect_error(res, StatusCode::CONFLICT, "already_exists").await;
}

#[tokio::test]
async fn upload_name_conflicts_need_an_explicit_choice() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/report.pdf", "v1").await;

    // Default is `fail`: nothing is overwritten without a choice (FR-008).
    let res = put(&server, &alice, "/report.pdf", "v2").await;
    let body = expect_error(res, StatusCode::CONFLICT, "already_exists").await;
    assert_eq!(body["existing"]["name"], "report.pdf");
    assert_eq!(body["existing"]["size"], 2);
    assert_eq!(
        download(&server, &alice, "/report.pdf")
            .await
            .text()
            .await
            .unwrap(),
        "v1"
    );

    let url = |c: &str| server.api(&format!("/content/report.pdf?conflict={c}"));
    let res = alice.put(url("replace")).body("v2!").send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        download(&server, &alice, "/report.pdf")
            .await
            .text()
            .await
            .unwrap(),
        "v2!"
    );

    let res = alice.put(url("keep_both")).body("v3").send().await.unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let e: Value = res.json().await.unwrap();
    assert_eq!(e["name"], "report (1).pdf");
    let res = alice.put(url("keep_both")).body("v4").send().await.unwrap();
    let e: Value = res.json().await.unwrap();
    assert_eq!(e["name"], "report (2).pdf");
    assert_eq!(
        names(&server, &alice, "/").await,
        ["report (1).pdf", "report (2).pdf", "report.pdf"]
    );

    // A file cannot replace a folder.
    post_json(&server, &alice, "/folders", json!({"path": "/dir"})).await;
    let res = alice
        .put(server.api("/content/dir?conflict=replace"))
        .body("x")
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::CONFLICT, "already_exists").await;
}

#[tokio::test]
async fn move_and_copy_conflicts() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/a.txt", "A").await;
    upload(&server, &alice, "/b.txt", "B").await;

    for op in ["/move", "/copy"] {
        let res = post_json(
            &server,
            &alice,
            op,
            json!({"from": "/a.txt", "to": "/b.txt"}),
        )
        .await;
        expect_error(res, StatusCode::CONFLICT, "already_exists").await;
    }
    let res = post_json(
        &server,
        &alice,
        "/copy",
        json!({"from": "/a.txt", "to": "/b.txt", "conflict": "keep_both"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
    assert_eq!(res.json::<Value>().await.unwrap()["name"], "b (1).txt");

    // `replace` sends the existing destination to the trash first.
    let res = post_json(
        &server,
        &alice,
        "/move",
        json!({"from": "/a.txt", "to": "/b.txt", "conflict": "replace"}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        download(&server, &alice, "/b.txt")
            .await
            .text()
            .await
            .unwrap(),
        "A"
    );
    let trash: Value = alice
        .get(server.api("/trash"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let t = trash.as_array().unwrap();
    assert_eq!(t.len(), 1);
    assert_eq!(t[0]["original_path"], "/b.txt");
    let restored: Value = alice
        .post(server.api(&format!("/trash/{}/restore", t[0]["id"].as_str().unwrap())))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restored["name"], "b (restored).txt");
    assert_eq!(
        download(&server, &alice, "/b (restored).txt")
            .await
            .text()
            .await
            .unwrap(),
        "B"
    );
}

#[tokio::test]
async fn if_match_protects_against_stale_uploads() {
    let (server, alice) = TestServer::with_admin().await;
    let e1 = upload(&server, &alice, "/doc.txt", "one").await;
    let etag1 = e1["etag"].as_str().unwrap().to_string();
    let url = server.api("/content/doc.txt?conflict=replace");

    let res = alice
        .put(&url)
        .header("if-match", format!("\"{etag1}\""))
        .body("two")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let e2: Value = res.json().await.unwrap();
    assert_ne!(e2["etag"], e1["etag"]);

    let res = alice
        .put(&url)
        .header("if-match", format!("\"{etag1}\""))
        .body("stale")
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::PRECONDITION_FAILED, "precondition_failed").await;
    assert_eq!(
        download(&server, &alice, "/doc.txt")
            .await
            .text()
            .await
            .unwrap(),
        "two"
    );

    let res = alice
        .put(server.api("/content/new.txt"))
        .header("if-match", "\"abc\"")
        .body("x")
        .send()
        .await
        .unwrap();
    expect_error(res, StatusCode::PRECONDITION_FAILED, "precondition_failed").await;
}

/// Starts an upload whose body stays open until the returned sender is fed and dropped.
fn start_held_upload(
    alice: &reqwest::Client,
    url: String,
    if_match: Option<String>,
) -> (
    tokio::sync::mpsc::Sender<Vec<u8>>,
    tokio::task::JoinHandle<reqwest::Response>,
) {
    let (tx, body) = held_body();
    let mut req = alice.put(url).body(body);
    if let Some(tag) = if_match {
        req = req.header("if-match", format!("\"{tag}\""));
    }
    (tx, tokio::spawn(async move { req.send().await.unwrap() }))
}

#[tokio::test]
async fn concurrent_uploads_with_the_same_if_match_cannot_both_land() {
    let (server, alice) = TestServer::with_admin().await;
    let e = upload(&server, &alice, "/shared.txt", "base").await;
    let tag = e["etag"].as_str().unwrap().to_string();
    let url = server.api("/content/shared.txt?conflict=replace");

    let (tx1, h1) = start_held_upload(&alice, url.clone(), Some(tag.clone()));
    let (tx2, h2) = start_held_upload(&alice, url, Some(tag));
    tx1.send(b"first-".to_vec()).await.unwrap();
    tx2.send(b"second-".to_vec()).await.unwrap();
    // Both have passed the early check once their temp files exist.
    wait_for_entries(&server.uploads_dir(ADMIN), 2).await;
    tx1.send(b"one".to_vec()).await.unwrap();
    drop(tx1);
    let r1 = h1.await.unwrap();
    tx2.send(b"two".to_vec()).await.unwrap();
    drop(tx2);
    let r2 = h2.await.unwrap();

    let mut statuses = [r1.status().as_u16(), r2.status().as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 412]);
    assert_eq!(
        download(&server, &alice, "/shared.txt")
            .await
            .text()
            .await
            .unwrap(),
        "first-one"
    );
    assert_eq!(
        std::fs::read_dir(server.uploads_dir(ADMIN))
            .unwrap()
            .count(),
        0,
        "losing temp file removed"
    );
}

#[tokio::test]
async fn concurrent_fail_uploads_of_one_new_name_cannot_both_land() {
    let (server, alice) = TestServer::with_admin().await;
    let url = server.api("/content/new.txt");
    let (tx1, h1) = start_held_upload(&alice, url.clone(), None);
    let (tx2, h2) = start_held_upload(&alice, url, None);
    tx1.send(b"a".to_vec()).await.unwrap();
    tx2.send(b"b".to_vec()).await.unwrap();
    wait_for_entries(&server.uploads_dir(ADMIN), 2).await;
    drop(tx1);
    let r1 = h1.await.unwrap();
    drop(tx2);
    let r2 = h2.await.unwrap();
    assert_eq!(r1.status(), StatusCode::CREATED);
    expect_error(r2, StatusCode::CONFLICT, "already_exists").await;
    assert_eq!(
        download(&server, &alice, "/new.txt")
            .await
            .text()
            .await
            .unwrap(),
        "a"
    );
}

#[tokio::test]
async fn concurrent_keep_both_uploads_get_different_names() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/x.txt", "orig").await;
    let url = server.api("/content/x.txt?conflict=keep_both");
    let (tx1, h1) = start_held_upload(&alice, url.clone(), None);
    let (tx2, h2) = start_held_upload(&alice, url, None);
    tx1.send(b"1".to_vec()).await.unwrap();
    tx2.send(b"2".to_vec()).await.unwrap();
    wait_for_entries(&server.uploads_dir(ADMIN), 2).await;
    drop(tx1);
    drop(tx2);
    let n1 = h1.await.unwrap().json::<Value>().await.unwrap()["name"]
        .as_str()
        .unwrap()
        .to_string();
    let n2 = h2.await.unwrap().json::<Value>().await.unwrap()["name"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(n1, n2);
    assert_eq!(
        names(&server, &alice, "/").await,
        ["x (1).txt", "x (2).txt", "x.txt"]
    );
}

#[tokio::test]
async fn invalid_names_are_rejected_with_the_rule() {
    let (server, alice) = TestServer::with_admin().await;
    let long = "x".repeat(256);
    let res = put(&server, &alice, &format!("/{long}"), "x").await;
    let body = expect_error(res, StatusCode::BAD_REQUEST, "invalid_path").await;
    assert!(
        body["message"].as_str().unwrap().contains("255 bytes"),
        "{body}"
    );

    let res = post_json(&server, &alice, "/folders", json!({"path": "/a/../b"})).await;
    let body = expect_error(res, StatusCode::BAD_REQUEST, "invalid_path").await;
    assert!(
        body["message"].as_str().unwrap().contains("'.' or '..'"),
        "{body}"
    );

    let res = post_json(&server, &alice, "/folders", json!({"path": "/a\u{0}b"})).await;
    let body = expect_error(res, StatusCode::BAD_REQUEST, "invalid_path").await;
    assert!(body["message"].as_str().unwrap().contains("NUL"), "{body}");

    let res = post_json(
        &server,
        &alice,
        "/move",
        json!({"from": "/a", "to": "relative"}),
    )
    .await;
    expect_error(res, StatusCode::BAD_REQUEST, "invalid_path").await;
    // 255 bytes is fine.
    upload(&server, &alice, &format!("/{}", "y".repeat(255)), "ok").await;
}

// The in-memory reader is deprecated in favour of `read1`, but it is the simplest way to check
// an archive in a test.
#[allow(deprecated)]
async fn read_zip(data: Vec<u8>) -> Vec<(String, Vec<u8>)> {
    let zip = async_zip::base::read::mem::ZipFileReader::new(data)
        .await
        .unwrap();
    let mut out = Vec::new();
    for i in 0..zip.file().entries().len() {
        let entry = &zip.file().entries()[i];
        let name = entry.filename().as_str().unwrap().to_string();
        let mut buf = Vec::new();
        if !entry.dir().unwrap() {
            zip.reader_with_entry(i)
                .await
                .unwrap()
                .read_to_end_checked(&mut buf)
                .await
                .unwrap();
        }
        out.push((name, buf));
    }
    out.sort();
    out
}

#[tokio::test]
async fn zip_archives_round_trip() {
    let (server, alice) = TestServer::with_admin().await;
    let big = bytes(300_000, 9);
    upload(&server, &alice, "/docs/a.txt", "alpha").await;
    upload(&server, &alice, "/docs/sub/big.bin", big.clone()).await;
    upload(&server, &alice, "/docs/émoji 🎉.txt", "unicode").await;
    post_json(&server, &alice, "/folders", json!({"path": "/docs/empty"})).await;
    upload(&server, &alice, "/top.txt", "top").await;

    let res = alice
        .get(server.api("/archive?dir=/docs"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["content-type"], "application/zip");
    assert!(
        res.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );
    let entries = read_zip(res.bytes().await.unwrap().to_vec()).await;
    let files: Vec<(&str, &[u8])> = entries
        .iter()
        .filter(|(n, _)| !n.ends_with('/'))
        .map(|(n, d)| (n.as_str(), d.as_slice()))
        .collect();
    assert_eq!(
        files,
        [
            ("a.txt", &b"alpha"[..]),
            ("sub/big.bin", &big[..]),
            ("émoji 🎉.txt", &b"unicode"[..])
        ]
    );
    assert!(
        entries.iter().any(|(n, _)| n == "empty/"),
        "empty folders are kept: {entries:?}"
    );

    let res = alice
        .get(server.api("/archive?dir=/&name=top.txt&name=docs"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let entries = read_zip(res.bytes().await.unwrap().to_vec()).await;
    let names: Vec<&str> = entries
        .iter()
        .map(|(n, _)| n.as_str())
        .filter(|n| !n.ends_with('/'))
        .collect();
    assert_eq!(
        names,
        [
            "docs/a.txt",
            "docs/sub/big.bin",
            "docs/émoji 🎉.txt",
            "top.txt"
        ]
    );

    let res = alice
        .get(server.api("/archive?dir=/nope"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    let res = alice
        .get(server.api("/archive?dir=/&name=missing.txt"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn signed_out_visitors_see_no_names_or_content() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/secret-name.txt", "secret-content").await;
    alice.delete(server.api("/session")).send().await.unwrap();
    for path in ["/tree/", "/content/secret-name.txt", "/archive?dir=/"] {
        let res = alice.get(server.api(path)).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "{path}");
        let text = res.text().await.unwrap();
        assert!(!text.contains("secret"), "{path}: {text}");
    }
}

#[tokio::test]
async fn downloads_are_never_rendered_as_pages() {
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/page.html", "<script>alert(1)</script>").await;
    let res = download(&server, &alice, "/page.html").await;
    assert_eq!(res.status(), StatusCode::OK);
    let h = res.headers();
    assert!(
        h["content-disposition"]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );
    assert_eq!(h["x-content-type-options"], "nosniff");
    assert_eq!(h["content-security-policy"], "sandbox");
}

/// The image and PDF viewer (spec 004) reads files through this endpoint and relies on these
/// headers staying exactly as they are for every name, including `.svg` and `.pdf`: opened
/// directly, a file downloads and never renders as a page (contract §1, FR-025).
#[tokio::test]
async fn viewer_relied_headers_hold_for_svg_and_pdf() {
    let (server, alice) = TestServer::with_admin().await;
    upload(
        &server,
        &alice,
        "/x.svg",
        r#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#,
    )
    .await;
    upload(&server, &alice, "/x.pdf", "%PDF-1.4\n%%EOF\n").await;
    for name in ["/x.svg", "/x.pdf"] {
        let res = download(&server, &alice, name).await;
        assert_eq!(res.status(), StatusCode::OK, "{name}");
        let h = res.headers();
        assert_eq!(h["content-type"], "application/octet-stream", "{name}");
        assert!(
            h["content-disposition"]
                .to_str()
                .unwrap()
                .starts_with("attachment"),
            "{name}"
        );
        assert_eq!(h["content-security-policy"], "sandbox", "{name}");
        assert_eq!(h["x-content-type-options"], "nosniff", "{name}");
        assert_eq!(h["accept-ranges"], "bytes", "{name}");
        assert!(h.contains_key("content-length"), "{name}");
        assert!(h.contains_key("etag"), "{name}");
    }
}

/// The viewer's PDF reader loads 256 KiB byte ranges so the first page shows before the
/// whole file arrives (FR-013, research R4).
#[tokio::test]
async fn pdf_range_requests_return_exact_slices() {
    let (server, alice) = TestServer::with_admin().await;
    let data = bytes(2 * 1024 * 1024, 3);
    upload(&server, &alice, "/big.pdf", data.clone()).await;
    let url = server.api("/content/big.pdf");
    for (start, end) in [(0_usize, 262_143_usize), (1_048_576, 1_310_719)] {
        let res = alice
            .get(&url)
            .header("range", format!("bytes={start}-{end}"))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            res.headers()["content-range"],
            format!("bytes {start}-{end}/{}", data.len()).as_str()
        );
        assert_eq!(
            res.headers()["content-length"],
            (end - start + 1).to_string().as_str()
        );
        assert_eq!(&res.bytes().await.unwrap()[..], &data[start..=end]);
    }
}

#[tokio::test]
async fn files_created_on_disk_appear_in_listings() {
    let (server, alice) = TestServer::with_admin().await;
    std::fs::write(server.files_dir(ADMIN).join("from-disk.txt"), b"hi").unwrap();
    assert_eq!(names(&server, &alice, "/").await, ["from-disk.txt"]);
    assert_eq!(
        download(&server, &alice, "/from-disk.txt")
            .await
            .text()
            .await
            .unwrap(),
        "hi"
    );
}

#[tokio::test]
async fn unicode_and_emoji_names_round_trip_exactly() {
    let (server, alice) = TestServer::with_admin().await;
    let weird = [
        "Ünïcödé café.txt",
        "写真 2026.jpg",
        "🎉 party 🎈.png",
        "a b  c.txt",
        "semi;colon,comma&amp.txt",
        "100% done?.txt",
        "#hash.md",
    ];
    for name in weird {
        upload(
            &server,
            &alice,
            &format!("/{name}"),
            name.as_bytes().to_vec(),
        )
        .await;
    }
    let mut expected: Vec<String> = weird.iter().map(|s| (*s).to_string()).collect();
    expected.sort();
    assert_eq!(names(&server, &alice, "/").await, expected);
    for name in weird {
        assert_eq!(
            download(&server, &alice, &format!("/{name}"))
                .await
                .text()
                .await
                .unwrap(),
            name
        );
        assert!(
            server.files_dir(ADMIN).join(name).is_file(),
            "{name} on disk"
        );
    }
}

#[tokio::test]
async fn a_folder_of_ten_thousand_entries_lists_quickly() {
    let (server, alice) = TestServer::with_admin().await;
    let dir = server.files_dir(ADMIN).join("big");
    std::fs::create_dir(&dir).unwrap();
    for i in 0..10_000 {
        std::fs::write(dir.join(format!("file-{i:05}.txt")), b"x").unwrap();
    }
    let started = Instant::now();
    let res = tree(&server, &alice, "/big").await;
    let elapsed = started.elapsed();
    assert_eq!(res.status(), StatusCode::OK);
    let v: Value = res.json().await.unwrap();
    assert_eq!(v["entries"].as_array().unwrap().len(), 10_000);
    assert!(
        elapsed < Duration::from_secs(2),
        "SC-004: listing took {elapsed:?}"
    );
}

// --- Interrupted uploads, disk full and very large files (T038) -------------------------------

#[tokio::test]
async fn an_interrupted_upload_leaves_no_file_and_no_temp_file() {
    use tokio::io::AsyncWriteExt;
    let (server, alice) = TestServer::with_admin().await;
    upload(&server, &alice, "/keep.bin", "original").await;
    let cookie = session_cookie(&server, ADMIN, ADMIN_PASSWORD).await;

    for target in [
        "/api/v1/content/new.bin",
        "/api/v1/content/keep.bin?conflict=replace",
    ] {
        let mut stream = tokio::net::TcpStream::connect(server.addr).await.unwrap();
        let head = format!(
            "PUT {target} HTTP/1.1\r\nHost: {}\r\nCookie: {cookie}\r\nContent-Length: 10000000\r\n\r\n",
            server.addr
        );
        stream.write_all(head.as_bytes()).await.unwrap();
        stream.write_all(&vec![7u8; 200_000]).await.unwrap();
        wait_for_entries(&server.uploads_dir(ADMIN), 1).await;
        drop(stream); // connection lost halfway
        for _ in 0..200 {
            if std::fs::read_dir(server.uploads_dir(ADMIN))
                .unwrap()
                .count()
                == 0
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(
            std::fs::read_dir(server.uploads_dir(ADMIN))
                .unwrap()
                .count(),
            0,
            "temp file removed"
        );
    }
    assert_eq!(
        download(&server, &alice, "/new.bin").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        download(&server, &alice, "/keep.bin")
            .await
            .text()
            .await
            .unwrap(),
        "original"
    );
    // Nothing reserved is left behind.
    assert_eq!(me(&server, &alice).await["used_bytes"], 8);
}

#[tokio::test]
async fn stale_temp_files_are_removed_at_startup_cleanup() {
    let (server, _alice) = TestServer::with_admin().await;
    let part = server.uploads_dir(ADMIN).join("0000-old.part");
    std::fs::write(&part, b"partial").unwrap();
    let old = std::time::SystemTime::now() - Duration::from_hours(25);
    std::fs::File::options()
        .write(true)
        .open(&part)
        .unwrap()
        .set_modified(old)
        .unwrap();
    let fresh = server.uploads_dir(ADMIN).join("0001-fresh.part");
    std::fs::write(&fresh, b"in progress").unwrap();
    rustycloud::tasks::cleanup_stale_uploads(&server.state).await;
    assert!(!part.exists());
    assert!(fresh.exists(), "uploads younger than 24 h are kept");
}

/// A body of `len` bytes generated on the fly; byte `i` is `i % 251`.
fn generated_body(len: u64) -> reqwest::Body {
    const CHUNK: u64 = 1 << 20;
    let stream = futures_util::stream::unfold(0u64, move |pos| async move {
        if pos >= len {
            return None;
        }
        let n = CHUNK.min(len - pos);
        let chunk: Vec<u8> = (pos..pos + n)
            .map(|i| u8::try_from(i % 251).unwrap())
            .collect();
        Some((Ok::<_, std::io::Error>(chunk), pos + n))
    });
    reqwest::Body::wrap_stream(stream)
}

#[tokio::test]
#[ignore = "FR-005: writes 10 GB; run with `cargo test -- --ignored large_file`"]
async fn large_file_ten_gigabytes_upload_range_and_zip64() {
    const LEN: u64 = 10 * 1024 * 1024 * 1024;
    let (server, alice) = TestServer::with_admin().await;
    let res = alice
        .put(server.api("/content/big.bin"))
        .header("content-length", LEN)
        .body(generated_body(LEN))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    assert_eq!(res.json::<Value>().await.unwrap()["size"], LEN);

    let res = alice
        .get(server.api("/content/big.bin"))
        .header("range", format!("bytes={}-", LEN - 1000))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    let tail = res.bytes().await.unwrap();
    let expected: Vec<u8> = (LEN - 1000..LEN)
        .map(|i| u8::try_from(i % 251).unwrap())
        .collect();
    assert_eq!(&tail[..], &expected[..]);

    // The archive streams past 4 GiB (ZIP64). Count bytes without keeping them.
    let mut res = alice
        .get(server.api("/archive?dir=/&name=big.bin"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let mut total = 0u64;
    let mut last: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.unwrap() {
        total += chunk.len() as u64;
        last.extend_from_slice(&chunk);
        if last.len() > 8192 {
            last.drain(..last.len() - 8192);
        }
    }
    assert!(total > LEN, "archive holds the whole file: {total}");
    // The end of central directory record is preceded by ZIP64 records.
    assert!(
        last.windows(4).any(|w| w == [0x50, 0x4b, 0x06, 0x06]),
        "ZIP64 end record present"
    );
}

// --- Spec 006 (text editor): server behavior the editor relies on (contract §1, research R1) ---

/// `PUT` with the ETag of the version the editor loaded, as the editor sends it.
async fn put_if_match(
    server: &TestServer,
    client: &reqwest::Client,
    path: &str,
    etag: &str,
    body: &str,
) -> reqwest::Response {
    client
        .put(server.api(&format!("/content/{}", enc(path.trim_start_matches('/')))))
        .header("if-match", format!("\"{etag}\""))
        .body(body.to_string())
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn stale_if_match_on_a_deleted_file_is_refused_and_creates_nothing() {
    let (server, alice) = TestServer::with_admin().await;
    let entry = upload(&server, &alice, "/Notes/todo.md", "milk").await;
    let etag = entry["etag"].as_str().unwrap().to_string();
    let res = post_json(
        &server,
        &alice,
        "/delete",
        json!({"paths": ["/Notes/todo.md"]}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::OK);

    let res = put_if_match(&server, &alice, "/Notes/todo.md", &etag, "milk and eggs").await;
    expect_error(res, StatusCode::PRECONDITION_FAILED, "precondition_failed").await;
    assert!(
        names(&server, &alice, "/Notes").await.is_empty(),
        "the editor's save must not recreate a deleted file"
    );
}

#[tokio::test]
async fn keep_both_after_a_stale_write_adds_a_numbered_copy() {
    let (server, alice) = TestServer::with_admin().await;
    let entry = upload(&server, &alice, "/todo.md", "v1").await;
    let etag = entry["etag"].as_str().unwrap().to_string();
    // Another device changes the file after the editor loaded it.
    let res = put_if_match(&server, &alice, "/todo.md", &etag, "from the phone").await;
    assert_eq!(res.status(), StatusCode::OK);

    let res = put_if_match(&server, &alice, "/todo.md", &etag, "from the laptop").await;
    expect_error(res, StatusCode::PRECONDITION_FAILED, "precondition_failed").await;

    // Save as copy: same path, keep_both, no If-Match.
    let res = alice
        .put(server.api("/content/todo.md?conflict=keep_both"))
        .body("from the laptop")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let copy: Value = res.json().await.unwrap();
    assert_eq!(copy["name"], "todo (1).md");
    let original = download(&server, &alice, "/todo.md")
        .await
        .text()
        .await
        .unwrap();
    assert_eq!(original, "from the phone");
    let saved = download(&server, &alice, "/todo (1).md")
        .await
        .text()
        .await
        .unwrap();
    assert_eq!(saved, "from the laptop");
}

#[tokio::test]
async fn a_replace_fits_the_quota_through_the_size_credit() {
    let server = TestServer::start().await;
    server.setup_admin("admin", "correct horse battery").await;
    let bob = server
        .user_client("bob", "bob's long password", Some(1010))
        .await;
    let entry = upload(&server, &bob, "/notes.txt", "a".repeat(1000)).await;
    let etag = entry["etag"].as_str().unwrap().to_string();

    // Only 10 bytes are free, but replacing credits the old 1000 bytes: 1005 fits.
    let res = put_if_match(&server, &bob, "/notes.txt", &etag, &"b".repeat(1005)).await;
    assert_eq!(res.status(), StatusCode::OK);
    let entry: Value = res.json().await.unwrap();
    let etag = entry["etag"].as_str().unwrap().to_string();

    // 2000 bytes do not fit, and the stored file is left as it was.
    let res = put_if_match(&server, &bob, "/notes.txt", &etag, &"c".repeat(2000)).await;
    expect_error(res, StatusCode::PAYLOAD_TOO_LARGE, "quota_exceeded").await;
    let stored = download(&server, &bob, "/notes.txt")
        .await
        .text()
        .await
        .unwrap();
    assert_eq!(stored, "b".repeat(1005));
}

#[tokio::test]
async fn a_same_length_rewrite_changes_the_etag() {
    let (server, alice) = TestServer::with_admin().await;
    let first = upload(&server, &alice, "/a.txt", "aaaa").await;
    let etag = first["etag"].as_str().unwrap().to_string();
    let res = put_if_match(&server, &alice, "/a.txt", &etag, "bbbb").await;
    assert_eq!(res.status(), StatusCode::OK);
    let header = res.headers()["etag"].to_str().unwrap().to_string();
    let second: Value = res.json().await.unwrap();
    assert_ne!(second["etag"], first["etag"]);
    assert_eq!(header, format!("\"{}\"", second["etag"].as_str().unwrap()));
    // The old ETag no longer matches, so a stale editor cannot overwrite "bbbb".
    let res = put_if_match(&server, &alice, "/a.txt", &etag, "cccc").await;
    expect_error(res, StatusCode::PRECONDITION_FAILED, "precondition_failed").await;
}
