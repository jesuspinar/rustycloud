//! WebDAV through the running server (Story 2 scenarios 1, 2 and 4; FR-010, FR-011;
//! contracts/webdav.md).

mod common;

use common::*;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};

const CHALLENGE: &str = "Basic realm=\"rustycloud\", charset=\"UTF-8\"";

/// Alice's web client and a WebDAV client with a fresh app password.
async fn setup() -> (TestServer, Client, DavClient) {
    let (server, alice) = TestServer::with_admin().await;
    let secret = server.app_password(&alice, "Laptop").await;
    let dav = server.dav_client(ADMIN, &secret);
    (server, alice, dav)
}

async fn propfind(dav: &DavClient, path: &str, depth: &str) -> (u16, String) {
    let res = dav
        .request("PROPFIND", path)
        .header("depth", depth)
        .send()
        .await
        .unwrap();
    (res.status().as_u16(), res.text().await.unwrap())
}

fn assert_challenge(res: &reqwest::Response) {
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(res.headers()["www-authenticate"], CHALLENGE);
}

#[tokio::test]
async fn app_passwords_authenticate_and_everything_else_is_refused() {
    let (server, alice, dav) = setup().await;
    let (status, body) = propfind(&dav, "/", "1").await;
    assert_eq!(status, 207, "{body}");

    // No credentials, the main password, a wrong user, garbage.
    let anon = client();
    assert_challenge(
        &anon
            .request(
                reqwest::Method::from_bytes(b"PROPFIND").unwrap(),
                dav.url("/"),
            )
            .send()
            .await
            .unwrap(),
    );
    let main = server.dav_client(ADMIN, ADMIN_PASSWORD);
    assert_challenge(&main.send("PROPFIND", "/").await);
    let wrong_user = server.dav_client("bob", &dav.password);
    assert_challenge(&wrong_user.send("PROPFIND", "/").await);
    let res = anon
        .get(dav.url("/"))
        .header("authorization", "Basic !!!not-base64")
        .send()
        .await
        .unwrap();
    assert_challenge(&res);
    // Failures are logged without the password (FR-019, FR-020).
    let logs = server.logs();
    assert!(logs.contains("auth.failed") && logs.contains("webdav"));
    assert!(!logs.contains(ADMIN_PASSWORD));
    assert!(!logs.contains(&dav.password));

    // Revoked: 401.
    let list: Vec<Value> = alice
        .get(server.api("/me/app-passwords"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = list[0]["id"].as_i64().unwrap();
    alice
        .delete(server.api(&format!("/me/app-passwords/{id}")))
        .send()
        .await
        .unwrap();
    assert_challenge(&dav.send("PROPFIND", "/").await);
}

#[tokio::test]
async fn disabled_accounts_are_refused() {
    let (server, _alice) = TestServer::with_admin().await;
    let bob = server.user_client("bob", "bob-password-1", None).await;
    let secret = server.app_password(&bob, "Phone").await;
    let dav = server.dav_client("bob", &secret);
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);
    sqlx::query("UPDATE users SET enabled = 0 WHERE username = 'bob'")
        .execute(&server.state.pool)
        .await
        .unwrap();
    assert_challenge(&dav.send("PROPFIND", "/").await);
}

#[tokio::test]
async fn repeated_failures_are_throttled_without_locking_anyone_out() {
    let (server, alice, dav) = setup().await;
    let bad = server.dav_client(ADMIN, "wrong-wrong-wrong-wrong-wrong-wrong");
    let mut statuses = Vec::new();
    for _ in 0..12 {
        statuses.push(bad.send("PROPFIND", "/").await);
    }
    assert!(
        statuses[..10]
            .iter()
            .all(|r| r.status() == StatusCode::UNAUTHORIZED)
    );
    let last = statuses.last().unwrap();
    assert_eq!(last.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(
        last.headers()["retry-after"]
            .to_str()
            .unwrap()
            .parse::<u64>()
            .unwrap()
            > 0
    );

    // Valid credentials from the same IP still work (Story 2 scenario 4, research R7).
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);
    let other = server.dav_client(ADMIN, &server.app_password(&alice, "Phone").await);
    assert_eq!(other.send("PROPFIND", "/").await.status().as_u16(), 207);
    // And so does web sign-in, which has its own limiter.
    server.login(ADMIN, ADMIN_PASSWORD).await;
}

#[tokio::test]
async fn options_and_propfind() {
    let (server, alice) = TestServer::with_admin().await;
    let bob = server
        .user_client("bob", "bob-password-1", Some(1_000_000))
        .await;
    upload(&server, &bob, "/notes.txt", "12345").await;
    upload(&server, &bob, "/docs/a.txt", "a").await;
    let dav = server.dav_client("bob", &server.app_password(&bob, "Laptop").await);
    let _ = alice;

    let res = dav.send("OPTIONS", "/").await;
    assert!(res.status().is_success());
    assert_eq!(res.headers()["dav"], "1, 2");
    // Allow lists what each resource supports; a file takes every write method.
    let root_allow = res.headers()["allow"].to_str().unwrap().to_string();
    let res = dav.send("OPTIONS", "/notes.txt").await;
    let allow = res.headers()["allow"].to_str().unwrap().to_string();
    for m in [
        "PROPFIND", "PUT", "COPY", "MOVE", "LOCK", "UNLOCK", "DELETE",
    ] {
        assert!(allow.contains(m), "{allow}");
    }
    for a in [&root_allow, &allow] {
        assert!(!a.contains("PATCH"), "partial updates are not offered: {a}");
    }

    let (status, body) = propfind(&dav, "/", "1").await;
    assert_eq!(status, 207);
    assert!(body.contains("/dav/notes.txt"), "{body}");
    assert!(body.contains("/dav/docs/"), "{body}");
    assert!(body.contains("getetag") && body.contains("getlastmodified"));

    let res = dav
        .request("PROPFIND", "/")
        .header("depth", "0")
        .body(r#"<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:quota-used-bytes/><D:quota-available-bytes/></D:prop></D:propfind>"#)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 207);
    let body = res.text().await.unwrap();
    assert!(
        body.contains(">6<"),
        "quota-used-bytes covers all files: {body}"
    );
    assert!(body.contains(">999994<"), "quota-available-bytes: {body}");

    let (status, _) = propfind(&dav, "/", "infinity").await;
    assert_eq!(status, 403);
}

#[tokio::test]
async fn put_get_and_content_headers() {
    let (server, alice, dav) = setup().await;
    let data: Vec<u8> = (0..5000u32)
        .map(|i| u8::try_from(i % 251).unwrap())
        .collect();
    let res = dav
        .request("PUT", "/file.bin")
        .body(data.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let etag = res.headers()["etag"].to_str().unwrap().to_string();

    // The same ETag the web API reports.
    let entry: Value = tree(&server, &alice, "/file.bin")
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(etag.trim_matches('"'), entry["etag"].as_str().unwrap());

    let res = dav.send("GET", "/file.bin").await;
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["x-content-type-options"], "nosniff");
    assert_eq!(res.headers()["content-security-policy"], "sandbox");
    assert_eq!(res.headers()["etag"].to_str().unwrap(), etag);
    assert_eq!(&res.bytes().await.unwrap()[..], &data[..]);

    let res = dav
        .request("GET", "/file.bin")
        .header("range", "bytes=100-199")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(&res.bytes().await.unwrap()[..], &data[100..200]);

    // Overwriting answers 204 and replaces the content.
    let res = dav
        .request("PUT", "/file.bin")
        .body("new")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        download(&server, &alice, "/file.bin")
            .await
            .text()
            .await
            .unwrap(),
        "new"
    );

    // No HTML autoindex for folders.
    assert_eq!(
        dav.send("GET", "/").await.status(),
        StatusCode::METHOD_NOT_ALLOWED
    );
    // A missing parent folder is a conflict (contracts/webdav.md).
    let res = dav
        .request("PUT", "/no/such/dir/x.txt")
        .body("x")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
    assert_eq!(
        dav.send("GET", "/missing.txt").await.status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn partial_puts_are_not_implemented() {
    let (_server, _alice, dav) = setup().await;
    dav.request("PUT", "/f.txt")
        .body("0123456789")
        .send()
        .await
        .unwrap();
    let res = dav
        .request("PUT", "/f.txt")
        .header("content-range", "bytes 2-3/10")
        .body("ab")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_IMPLEMENTED);
    let res = dav.send("GET", "/f.txt").await;
    assert_eq!(res.text().await.unwrap(), "0123456789");
}

#[tokio::test]
async fn mkcol_copy_and_move() {
    let (server, alice, dav) = setup().await;
    assert_eq!(
        dav.send("MKCOL", "/dir").await.status(),
        StatusCode::CREATED
    );
    assert_eq!(
        dav.send("MKCOL", "/dir").await.status(),
        StatusCode::METHOD_NOT_ALLOWED
    );
    assert_eq!(
        dav.send("MKCOL", "/a/b").await.status(),
        StatusCode::CONFLICT
    );
    dav.request("PUT", "/dir/one.txt")
        .body("one")
        .send()
        .await
        .unwrap();
    dav.request("PUT", "/two.txt")
        .body("two")
        .send()
        .await
        .unwrap();

    let res = dav
        .request("COPY", "/dir")
        .header("destination", dav.url("/dir-copy"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    assert_eq!(
        dav.send("GET", "/dir-copy/one.txt")
            .await
            .text()
            .await
            .unwrap(),
        "one"
    );

    // Overwrite: F refuses an existing destination.
    let res = dav
        .request("MOVE", "/two.txt")
        .header("destination", dav.url("/dir/one.txt"))
        .header("overwrite", "F")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PRECONDITION_FAILED);

    // Overwrite: T sends the destination to the trash as one entry first.
    let res = dav
        .request("MOVE", "/dir-copy")
        .header("destination", dav.url("/dir"))
        .header("overwrite", "T")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let trash: Vec<Value> = alice
        .get(server.api("/trash"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(trash.len(), 1, "{trash:?}");
    assert_eq!(trash[0]["original_path"], "/dir");
    assert_eq!(trash[0]["kind"], "folder");
    assert_eq!(names(&server, &alice, "/").await, ["dir", "two.txt"]);

    let res = dav
        .request("COPY", "/two.txt")
        .header("destination", dav.url("/dir/one.txt"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        dav.send("GET", "/dir/one.txt").await.text().await.unwrap(),
        "two"
    );
    let trash: Vec<Value> = alice
        .get(server.api("/trash"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(trash.len(), 2);
}

#[tokio::test]
async fn lock_and_unlock() {
    let (_server, _alice, dav) = setup().await;
    dav.request("PUT", "/locked.txt")
        .body("v1")
        .send()
        .await
        .unwrap();
    let res = dav
        .request("LOCK", "/locked.txt")
        .header("timeout", "Second-600")
        .body(r#"<?xml version="1.0" encoding="utf-8"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner>test</D:owner></D:lockinfo>"#)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let token = res.headers()["lock-token"].to_str().unwrap().to_string();

    let res = dav
        .request("PUT", "/locked.txt")
        .body("v2")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::LOCKED);
    let res = dav
        .request("PUT", "/locked.txt")
        .header("if", format!("({token})"))
        .body("v2")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success(), "{}", res.status());

    let res = dav
        .request("UNLOCK", "/locked.txt")
        .header("lock-token", &token)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let res = dav
        .request("PUT", "/locked.txt")
        .body("v3")
        .send()
        .await
        .unwrap();
    assert!(res.status().is_success());
}

#[tokio::test]
async fn lock_on_an_unmapped_url_creates_an_empty_file() {
    let (server, alice, dav) = setup().await;
    let body = r#"<?xml version="1.0" encoding="utf-8"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>"#;
    let res = dav
        .request("LOCK", "/new.txt")
        .body(body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let entry: Value = tree(&server, &alice, "/new.txt")
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(entry["size"], 0);
    // Its parent must exist.
    let res = dav
        .request("LOCK", "/missing/new.txt")
        .body(body)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
    assert_eq!(
        std::fs::read_dir(server.uploads_dir(ADMIN))
            .unwrap()
            .count(),
        0
    );
}

#[tokio::test]
async fn dead_properties_are_refused_per_property() {
    let (_server, _alice, dav) = setup().await;
    dav.request("PUT", "/p.txt").body("x").send().await.unwrap();
    let res = dav
        .request("PROPPATCH", "/p.txt")
        .body(r#"<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:" xmlns:Z="http://example.com/ns"><D:set><D:prop><Z:color>red</Z:color></D:prop></D:set></D:propertyupdate>"#)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), 207);
    let body = res.text().await.unwrap();
    assert!(body.contains("403"), "{body}");
}

#[tokio::test]
async fn oc_mtime_sets_the_modification_time() {
    let (server, alice, dav) = setup().await;
    let res = dav
        .request("PUT", "/photo.jpg")
        .header("x-oc-mtime", "1700000000")
        .body("jpeg")
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    assert_eq!(res.headers()["x-oc-mtime"], "accepted");
    let entry: Value = tree(&server, &alice, "/photo.jpg")
        .await
        .json()
        .await
        .unwrap();
    assert_eq!(entry["modified"], "2023-11-14T22:13:20Z");
    assert_eq!(
        res.headers()["etag"].to_str().unwrap().trim_matches('"'),
        entry["etag"].as_str().unwrap()
    );
}

#[tokio::test]
async fn changes_are_visible_across_the_web_api_and_webdav() {
    let (server, alice, dav) = setup().await;
    dav.request("PUT", "/from-dav.txt")
        .body("dav")
        .send()
        .await
        .unwrap();
    assert_eq!(
        download(&server, &alice, "/from-dav.txt")
            .await
            .text()
            .await
            .unwrap(),
        "dav"
    );

    upload(&server, &alice, "/from web/ünï 🎉.txt", "web").await;
    let (_, body) = propfind(&dav, "/from%20web/", "1").await;
    assert!(
        body.contains("%C3%BCn%C3%AF%20%F0%9F%8E%89.txt") || body.contains("ünï 🎉.txt"),
        "{body}"
    );
    assert_eq!(
        dav.send("GET", "/from%20web/%C3%BCn%C3%AF%20%F0%9F%8E%89.txt")
            .await
            .text()
            .await
            .unwrap(),
        "web"
    );

    // A WebDAV MOVE shows up in the web listing.
    dav.request("MOVE", "/from-dav.txt")
        .header("destination", dav.url("/from%20web/moved.txt"))
        .send()
        .await
        .unwrap();
    assert_eq!(
        names(&server, &alice, "/from web").await,
        ["moved.txt", "ünï 🎉.txt"]
    );
    let me: Value = me(&server, &alice).await;
    assert_eq!(me["used_bytes"], 6);
    let _ = json!({});
}

#[tokio::test]
async fn traversal_is_refused_and_logged() {
    let (server, _alice, dav) = setup().await;
    let secret = server.data_dir.path().join("outside.txt");
    std::fs::write(&secret, b"TOP-SECRET").unwrap();
    let auth = format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("{ADMIN}:{}", dav.password)
        )
    );
    for target in [
        "/dav/../../../outside.txt",
        "/dav/%2e%2e/%2e%2e/%2e%2e/outside.txt",
        "/dav/a/..%2f..%2f..%2foutside.txt",
    ] {
        let before = server.logs().matches("security.path_rejected").count();
        let (status, body) =
            raw_request(&server, "GET", target, &[("Authorization", &auth)], b"").await;
        assert!(matches!(status, 400 | 403 | 404), "{target}: {status}");
        assert!(!body.contains("TOP-SECRET"));
        assert!(
            server.logs().matches("security.path_rejected").count() > before,
            "{target}: not logged"
        );
    }
}
