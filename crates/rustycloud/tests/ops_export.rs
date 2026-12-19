//! FR-022 and the operations CLI (contracts/cli-and-config.md): `rustycloud export` and
//! `rustycloud admin reset-password`, run as the real binary against a running server's data
//! directory.

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};

use common::{ADMIN, ADMIN_PASSWORD, TestServer, client, put};
use reqwest::StatusCode;
use serde_json::{Map, Value, json};
use tokio::io::AsyncWriteExt;

const SCHEMA: &str =
    include_str!("../../../specs/001-personal-cloud-mvp/contracts/export.schema.json");

/// Runs the `rustycloud` binary with a config file that points at `data_dir`, a clean
/// environment, and `stdin` as its standard input.
async fn run_cli(data_dir: &Path, args: &[&str], stdin: &str) -> Output {
    let config_dir = tempfile::tempdir().unwrap();
    let config = config_dir.path().join("rustycloud.toml");
    std::fs::write(
        &config,
        format!(
            "data_dir = {}\n",
            Value::String(data_dir.display().to_string())
        ),
    )
    .unwrap();
    let mut child = tokio::process::Command::new(env!("CARGO_BIN_EXE_rustycloud"))
        .arg("--config")
        .arg(&config)
        .args(args)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    input.write_all(stdin.as_bytes()).await.unwrap();
    drop(input);
    child.wait_with_output().await.unwrap()
}

fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

fn assert_success(out: &Output) {
    assert!(
        out.status.success(),
        "exit {:?}, stderr: {}",
        out.status.code(),
        stderr(out)
    );
}

// ---------------------------------------------------------------------------------------------
// A minimal JSON Schema check covering the keywords export.schema.json uses. It reads the
// contract file itself, so the test follows the schema if it changes.

fn resolve<'a>(root: &'a Value, schema: &'a Value) -> &'a Value {
    match schema.get("$ref").and_then(Value::as_str) {
        Some(r) => {
            let pointer = r.strip_prefix('#').expect("only local $refs are supported");
            resolve(root, root.pointer(pointer).expect("dangling $ref"))
        }
        None => schema,
    }
}

fn type_matches(name: &str, value: &Value) -> bool {
    match name {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "integer" => value.is_i64() || value.is_u64(),
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        other => panic!("unsupported type {other}"),
    }
}

fn check(root: &Value, schema: &Value, value: &Value, at: &str, errors: &mut Vec<String>) {
    let schema = resolve(root, schema);
    let Some(rules) = schema.as_object() else {
        return;
    };
    for (keyword, rule) in rules {
        match keyword.as_str() {
            "$schema" | "$id" | "$defs" | "title" | "description" => {}
            "const" | "enum" => {
                let allowed = if keyword == "enum" {
                    rule.as_array().unwrap().clone()
                } else {
                    vec![rule.clone()]
                };
                if !allowed.contains(value) {
                    errors.push(format!("{at}: {value} is not one of {rule}"));
                }
            }
            "type" => {
                let ok = match rule {
                    Value::String(t) => type_matches(t, value),
                    Value::Array(ts) => ts.iter().any(|t| type_matches(t.as_str().unwrap(), value)),
                    _ => panic!("bad type"),
                };
                if !ok {
                    errors.push(format!("{at}: expected type {rule}, got {value}"));
                    return;
                }
            }
            "minimum" => {
                if let Some(n) = value.as_f64()
                    && n < rule.as_f64().unwrap()
                {
                    errors.push(format!("{at}: {n} < minimum {rule}"));
                }
            }
            "pattern" => {
                // The only pattern in the schema is the username rule (data-model.md).
                assert_eq!(rule, "^[a-z0-9][a-z0-9._-]{0,31}$", "unsupported pattern");
                if let Some(s) = value.as_str()
                    && rustycloud_core::users::validate_username(s).is_err()
                {
                    errors.push(format!("{at}: {s:?} does not match {rule}"));
                }
            }
            "format" => {
                assert_eq!(rule, "date-time", "unsupported format");
                if let Some(s) = value.as_str()
                    && rustycloud_core::clock::parse_rfc3339(s).is_none()
                {
                    errors.push(format!("{at}: {s:?} is not a date-time"));
                }
            }
            "required" => {
                if let Some(obj) = value.as_object() {
                    for key in rule.as_array().unwrap() {
                        if !obj.contains_key(key.as_str().unwrap()) {
                            errors.push(format!("{at}: missing required {key}"));
                        }
                    }
                }
            }
            "properties" => {
                if let Some(obj) = value.as_object() {
                    for (key, sub) in rule.as_object().unwrap() {
                        if let Some(v) = obj.get(key) {
                            check(root, sub, v, &format!("{at}/{key}"), errors);
                        }
                    }
                }
            }
            "additionalProperties" => {
                assert_eq!(
                    rule,
                    &Value::Bool(false),
                    "unsupported additionalProperties"
                );
                let empty = Map::new();
                let allowed = rules
                    .get("properties")
                    .and_then(Value::as_object)
                    .unwrap_or(&empty);
                if let Some(obj) = value.as_object() {
                    for key in obj.keys().filter(|k| !allowed.contains_key(*k)) {
                        errors.push(format!("{at}: unexpected property {key:?}"));
                    }
                }
            }
            "items" => {
                if let Some(items) = value.as_array() {
                    for (i, v) in items.iter().enumerate() {
                        check(root, rule, v, &format!("{at}/{i}"), errors);
                    }
                }
            }
            other => panic!("unsupported schema keyword {other}"),
        }
    }
}

fn assert_valid(export: &Value) {
    let schema: Value = serde_json::from_str(SCHEMA).unwrap();
    let mut errors = Vec::new();
    check(&schema, &schema, export, "", &mut errors);
    assert!(
        errors.is_empty(),
        "export does not match the schema:\n{}",
        errors.join("\n")
    );
}

#[test]
fn the_schema_check_rejects_bad_exports() {
    let mut errors = Vec::new();
    let schema: Value = serde_json::from_str(SCHEMA).unwrap();
    let bad = json!({
        "format": "rustycloud-export", "version": 3, "exported_at": "yesterday", "extra": 1,
        "users": [{"username": "Bad", "role": "root"}]
    });
    check(&schema, &schema, &bad, "", &mut errors);
    let all = errors.join("\n");
    for expected in [
        "/version",
        "/exported_at",
        "\"extra\"",
        "/users/0/username",
        "/users/0/role",
        "missing required \"trash\"",
    ] {
        assert!(all.contains(expected), "{expected} not reported in:\n{all}");
    }
}

// ---------------------------------------------------------------------------------------------

/// Hex forms of every app-password hash stored in the database.
async fn app_password_hashes(server: &TestServer) -> Vec<String> {
    let hex: Vec<String> = sqlx::query_scalar("SELECT hex(token_hash) FROM app_passwords")
        .fetch_all(&server.state.pool)
        .await
        .unwrap();
    hex.into_iter()
        .flat_map(|h| [h.to_lowercase(), h])
        .collect()
}

/// A server with admin `alice`, user `bob` (quota, an app password used once over WebDAV, a
/// trashed file), and bob's app-password secret.
async fn populated() -> (TestServer, String) {
    let (server, _alice) = TestServer::with_admin().await;
    let bob = server
        .user_client("bob", "bob-password-1", Some(1_000_000))
        .await;
    let secret = server.app_password(&bob, "Laptop").await;
    let dav = server.dav_client("bob", &secret);
    assert_eq!(dav.send("PROPFIND", "/").await.status().as_u16(), 207);
    assert_eq!(
        put(&server, &bob, "/notes.txt", "hello").await.status(),
        StatusCode::CREATED
    );
    let res = common::post_json(&server, &bob, "/delete", json!({"paths": ["/notes.txt"]})).await;
    assert_eq!(res.status(), StatusCode::OK);
    // A share link with a password (spec 008 FR-034).
    assert_eq!(
        put(&server, &bob, "/Shared/a.txt", "a").await.status(),
        StatusCode::CREATED
    );
    let res = common::post_json(
        &server,
        &bob,
        "/shares",
        json!({"path": "/Shared", "password": "SECRET-link-password", "allow_upload": true}),
    )
    .await;
    assert_eq!(res.status(), StatusCode::CREATED);
    (server, secret)
}

#[tokio::test]
async fn export_matches_the_schema_and_omits_credentials() {
    let (server, secret) = populated().await;
    let out = run_cli(server.data_dir.path(), &["export"], "").await;
    assert_success(&out);
    let text = stdout(&out);
    let export: Value = serde_json::from_str(&text).unwrap();
    assert_valid(&export);

    assert_eq!(export["format"], "rustycloud-export");
    assert_eq!(export["version"], 2);
    let users = export["users"].as_array().unwrap();
    let names: Vec<_> = users
        .iter()
        .map(|u| u["username"].as_str().unwrap())
        .collect();
    assert_eq!(names, [ADMIN, "bob"]);
    let bob = &users[1];
    assert_eq!(bob["role"], "user");
    assert_eq!(bob["enabled"], true);
    assert_eq!(bob["quota_bytes"], 1_000_000);
    assert_eq!(bob["files_dir"], "users/bob/files");
    assert_eq!(bob["app_passwords"][0]["name"], "Laptop");
    assert!(bob["app_passwords"][0]["last_used_at"].is_string());
    assert_eq!(users[0]["quota_bytes"], Value::Null);
    assert_eq!(users[0]["role"], "admin");

    let trash = bob["trash"].as_array().unwrap();
    assert_eq!(trash.len(), 1);
    assert_eq!(trash[0]["original_path"], "/notes.txt");
    assert_eq!(trash[0]["kind"], "file");
    assert_eq!(trash[0]["size_bytes"], 5);
    let stored: PathBuf = server
        .data_dir
        .path()
        .join(trash[0]["stored_at"].as_str().unwrap());
    assert!(
        stored.join("notes.txt").is_file(),
        "{} does not hold the item",
        stored.display()
    );

    // Share links: their settings, never their secret or password (spec 008 FR-034).
    let shares = bob["shares"].as_array().unwrap();
    assert_eq!(shares.len(), 1);
    assert_eq!(shares[0]["path"], "/Shared");
    assert_eq!(shares[0]["kind"], "folder");
    assert_eq!(shares[0]["has_password"], true);
    assert_eq!(shares[0]["allow_upload"], true);
    assert_eq!(shares[0]["expires_at"], Value::Null);
    assert_eq!(users[0]["shares"], json!([]));
    let (token, hash): (String, String) =
        sqlx::query_as("SELECT token, hex(token_hash) FROM shares")
            .fetch_one(&server.state.pool)
            .await
            .unwrap();
    for leaked in [
        token.as_str(),
        hash.as_str(),
        &hash.to_lowercase(),
        "SECRET-link-password",
    ] {
        assert!(!text.contains(leaked), "a share secret was exported");
    }

    // No credentials of any kind without --include-credentials.
    assert!(users.iter().all(|u| u.get("password_hash").is_none()));
    assert!(!text.contains("$argon2"));
    assert!(!text.contains(&secret));
    for hash in app_password_hashes(&server).await {
        assert!(!text.contains(&hash), "an app-password hash was exported");
    }
}

#[tokio::test]
async fn export_with_credentials_to_a_private_file() {
    let (server, secret) = populated().await;
    let out_dir = tempfile::tempdir().unwrap();
    let file = out_dir.path().join("export.json");
    let out = run_cli(
        server.data_dir.path(),
        &[
            "export",
            "--include-credentials",
            "--output",
            file.to_str().unwrap(),
        ],
        "",
    )
    .await;
    assert_success(&out);
    assert!(
        stdout(&out).is_empty(),
        "with --output nothing goes to stdout"
    );
    let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "the export file must be private");

    let text = std::fs::read_to_string(&file).unwrap();
    let export: Value = serde_json::from_str(&text).unwrap();
    assert_valid(&export);
    let stored: Vec<(String, String)> =
        sqlx::query_as("SELECT username, password_hash FROM users ORDER BY username")
            .fetch_all(&server.state.pool)
            .await
            .unwrap();
    for (user, (name, hash)) in export["users"].as_array().unwrap().iter().zip(&stored) {
        assert_eq!(user["username"], name.as_str());
        assert_eq!(user["password_hash"], hash.as_str());
        assert!(hash.starts_with("$argon2id$"));
    }
    // App-password hashes are never exported, not even with --include-credentials.
    assert!(!text.contains(&secret));
    for hash in app_password_hashes(&server).await {
        assert!(!text.contains(&hash), "an app-password hash was exported");
    }
}

#[tokio::test]
async fn export_without_a_database_fails_and_creates_nothing() {
    let empty = tempfile::tempdir().unwrap();
    let out = run_cli(empty.path(), &["export"], "").await;
    assert_eq!(out.status.code(), Some(1), "stderr: {}", stderr(&out));
    assert!(
        stderr(&out).contains("rustycloud.db"),
        "stderr: {}",
        stderr(&out)
    );
    assert_eq!(std::fs::read_dir(empty.path()).unwrap().count(), 0);
}

// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn reset_password_sets_the_password_and_ends_sessions() {
    let (server, alice) = TestServer::with_admin().await;
    let bob = server.user_client("bob", "bob-password-1", None).await;
    assert_eq!(
        alice.get(server.api("/me")).send().await.unwrap().status(),
        StatusCode::OK
    );

    // While the server is running.
    let out = run_cli(
        server.data_dir.path(),
        &["admin", "reset-password", ADMIN, "--password-stdin"],
        "a-brand-new-password\n",
    )
    .await;
    assert_success(&out);
    assert!(stderr(&out).contains(ADMIN));
    assert!(!stderr(&out).contains("a-brand-new-password"));

    // alice's session is gone, bob's is untouched.
    assert_eq!(
        alice.get(server.api("/me")).send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        bob.get(server.api("/me")).send().await.unwrap().status(),
        StatusCode::OK
    );
    let old = client()
        .post(server.api("/session"))
        .json(&json!({"username": ADMIN, "password": ADMIN_PASSWORD}))
        .send()
        .await
        .unwrap();
    assert_eq!(old.status(), StatusCode::UNAUTHORIZED);
    server.login(ADMIN, "a-brand-new-password").await;
}

#[tokio::test]
async fn reset_password_refusals() {
    let (server, _alice) = TestServer::with_admin().await;
    let data = server.data_dir.path();

    let unknown = run_cli(
        data,
        &["admin", "reset-password", "nobody", "--password-stdin"],
        "long-enough-password\n",
    )
    .await;
    assert_eq!(unknown.status.code(), Some(1));
    assert!(
        stderr(&unknown).contains("nobody"),
        "stderr: {}",
        stderr(&unknown)
    );

    let short = run_cli(
        data,
        &["admin", "reset-password", ADMIN, "--password-stdin"],
        "short\n",
    )
    .await;
    assert_eq!(short.status.code(), Some(1));
    assert!(
        stderr(&short).contains("at least 10"),
        "stderr: {}",
        stderr(&short)
    );

    let empty = run_cli(
        data,
        &["admin", "reset-password", ADMIN, "--password-stdin"],
        "",
    )
    .await;
    assert_eq!(empty.status.code(), Some(1));

    let usage = run_cli(data, &["admin", "reset-password"], "").await;
    assert_eq!(usage.status.code(), Some(2), "a usage error exits with 2");

    // Nothing changed: the original password still works.
    server.login(ADMIN, ADMIN_PASSWORD).await;
}
