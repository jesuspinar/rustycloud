//! WebDAV DELETE goes to the trash, as one item, and respects locks (research R1.3, FR-007).

mod common;

use std::time::Duration;

use common::*;
use reqwest::StatusCode;
use serde_json::Value;

async fn setup() -> (TestServer, reqwest::Client, DavClient) {
    let (server, alice) = TestServer::with_admin().await;
    let secret = server.app_password(&alice, "Laptop").await;
    let dav = server.dav_client(ADMIN, &secret);
    (server, alice, dav)
}

async fn trash(server: &TestServer, alice: &reqwest::Client) -> Vec<Value> {
    alice
        .get(server.api("/trash"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

async fn lock(dav: &DavClient, path: &str, depth: &str) -> String {
    let res = dav
        .request("LOCK", path)
        .header("depth", depth)
        .body(r#"<?xml version="1.0" encoding="utf-8"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>"#)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    res.headers()["lock-token"].to_str().unwrap().to_string()
}

#[tokio::test]
async fn deleting_a_folder_of_a_thousand_files_makes_one_trash_entry() {
    let (server, alice, dav) = setup().await;
    let dir = server.files_dir(ADMIN).join("big/inner");
    std::fs::create_dir_all(&dir).unwrap();
    for i in 0..1000 {
        std::fs::write(dir.join(format!("f{i}.txt")), b"xy").unwrap();
    }
    // Files written straight to disk are counted by the next rescan (research R12).
    rustycloud::tasks::rescan_usage(&server.state)
        .await
        .unwrap();
    assert_eq!(me(&server, &alice).await["used_bytes"], 2000);
    let res = dav.send("DELETE", "/big").await;
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    let t = trash(&server, &alice).await;
    assert_eq!(t.len(), 1);
    assert_eq!(t[0]["original_path"], "/big");
    assert_eq!(t[0]["size"], 2000);
    assert_eq!(
        dav.send("PROPFIND", "/big").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        me(&server, &alice).await["used_bytes"],
        2000,
        "trashed bytes still count"
    );
}

#[tokio::test]
async fn deleted_files_are_restorable_from_the_web_ui() {
    let (server, alice, dav) = setup().await;
    dav.request("PUT", "/report.txt")
        .body("report")
        .send()
        .await
        .unwrap();
    assert_eq!(
        dav.send("DELETE", "/report.txt").await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        dav.send("DELETE", "/report.txt").await.status(),
        StatusCode::NOT_FOUND
    );
    let t = trash(&server, &alice).await;
    let id = t[0]["id"].as_str().unwrap();
    let res = alice
        .post(server.api(&format!("/trash/{id}/restore")))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        dav.send("GET", "/report.txt").await.text().await.unwrap(),
        "report"
    );
    // The root itself cannot be deleted.
    assert_eq!(
        dav.send("DELETE", "/").await.status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn locked_items_need_their_token() {
    let (server, alice, dav) = setup().await;
    dav.request("PUT", "/a.txt").body("a").send().await.unwrap();
    let token = lock(&dav, "/a.txt", "0").await;
    assert_eq!(
        dav.send("DELETE", "/a.txt").await.status(),
        StatusCode::LOCKED
    );
    let res = dav
        .request("DELETE", "/a.txt")
        .header("if", format!("({token})"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);

    // A lock on something inside a folder protects the folder too.
    dav.send("MKCOL", "/dir").await;
    dav.request("PUT", "/dir/inner.txt")
        .body("i")
        .send()
        .await
        .unwrap();
    let token = lock(&dav, "/dir/inner.txt", "0").await;
    assert_eq!(
        dav.send("DELETE", "/dir").await.status(),
        StatusCode::LOCKED
    );
    // A token for some other resource does not help.
    let res = dav
        .request("DELETE", "/dir")
        .header(
            "if",
            "(<opaquelocktoken:00000000-0000-0000-0000-000000000000>)",
        )
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::LOCKED);
    let res = dav
        .request("DELETE", "/dir")
        .header("if", format!("</dav/dir/inner.txt> ({token})"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
    assert_eq!(trash(&server, &alice).await.len(), 2);

    // A depth-infinity lock on a folder protects what is inside it.
    dav.send("MKCOL", "/deep").await;
    dav.request("PUT", "/deep/x.txt")
        .body("x")
        .send()
        .await
        .unwrap();
    let token = lock(&dav, "/deep", "infinity").await;
    assert_eq!(
        dav.send("DELETE", "/deep/x.txt").await.status(),
        StatusCode::LOCKED
    );
    let res = dav
        .request("DELETE", "/deep/x.txt")
        .header("if", format!("({token})"))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn an_interrupted_put_leaves_nothing_behind() {
    use tokio::io::AsyncWriteExt;
    let (server, _alice, dav) = setup().await;
    dav.request("PUT", "/keep.bin")
        .body("original")
        .send()
        .await
        .unwrap();
    let auth = format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("{ADMIN}:{}", dav.password)
        )
    );
    for target in ["/dav/new.bin", "/dav/keep.bin"] {
        let mut stream = tokio::net::TcpStream::connect(server.addr).await.unwrap();
        let head = format!(
            "PUT {target} HTTP/1.1\r\nHost: {}\r\nAuthorization: {auth}\r\nContent-Length: 10000000\r\n\r\n",
            server.addr
        );
        stream.write_all(head.as_bytes()).await.unwrap();
        stream.write_all(&vec![7u8; 200_000]).await.unwrap();
        wait_for_entries(&server.uploads_dir(ADMIN), 1).await;
        drop(stream);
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
            "{target}: temp file removed"
        );
    }
    assert_eq!(
        dav.send("GET", "/new.bin").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        dav.send("GET", "/keep.bin").await.text().await.unwrap(),
        "original"
    );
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
async fn large_file_ten_gigabytes_over_webdav() {
    const LEN: u64 = 10 * 1024 * 1024 * 1024;
    let (_server, _alice, dav) = setup().await;
    let res = dav
        .request("PUT", "/big.bin")
        .header("content-length", LEN)
        .body(generated_body(LEN))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let mut res = dav.send("GET", "/big.bin").await;
    assert_eq!(res.status(), StatusCode::OK);
    let mut pos = 0u64;
    while let Some(chunk) = res.chunk().await.unwrap() {
        for (i, b) in chunk.iter().enumerate() {
            assert_eq!(
                u64::from(*b),
                (pos + i as u64) % 251,
                "byte {}",
                pos + i as u64
            );
        }
        pos += chunk.len() as u64;
    }
    assert_eq!(pos, LEN);
}
