# Quickstart & Validation: Personal Cloud MVP

How to build and run rustycloud, and the checks that prove each user story and success criterion
works end to end. API details: [contracts/openapi.yaml](./contracts/openapi.yaml). WebDAV
details: [contracts/webdav.md](./contracts/webdav.md). Config and CLI:
[contracts/cli-and-config.md](./contracts/cli-and-config.md).

## 0. Prerequisites

- Linux (x86_64 or aarch64) with Nix (flakes enabled).
- `nix develop` from the repository root provides Rust, Node.js 24, `cargo-deny`, `litmus`,
  `jq`, and Python for the Spec Kit scripts.

## 1. Build and run (development)

```bash
nix develop
(cd frontend && npm ci && npm run build)      # produces frontend/dist, embedded by the server
cargo run -- serve                            # defaults: listen 0.0.0.0:8080, data_dir ./data
```

**Expect** in the log:

- `First-run setup: open http://<host>:8080/setup and enter the token from ./data/setup-token`
  (WARN). The token itself never appears in the log.
- an HTTPS recommendation warning (no `public_url` set)
- no errors, `./data/rustycloud.db` created, and `./data/setup-token` with mode `0600`
  (`stat -c %a ./data/setup-token` prints `600`)

For frontend work, run `npm run dev` in `frontend/` instead of `npm run build`. Vite proxies
`/api` and `/dav` to `:8080`.

## 2. Quality gates (must all pass, Constitution Principle V)

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo deny check
(cd frontend && npm run lint && npm test)
```

## 3. Story 1: Files in the browser (P1)

1. Open `/setup`, paste the token from `cat ./data/setup-token`, and create admin `alice` with a
   10+ character password. **Expect**: you land in an empty file list, and
   `./data/setup-token` is gone.
2. Opening `/setup` again, or using a wrong token **before** setup, is refused.
3. Upload several files and a folder (drag-and-drop and the picker). **Expect**: the structure
   appears, and `./data/users/alice/files/` contains the same files and folders (FR-006, SC-007).
4. Rename a file, move it into a folder, copy a folder. **Expect**: listings and disk agree.
5. Upload a file whose name already exists. **Expect**: a replace / keep-both dialog; "keep both"
   yields `name (1).ext` (FR-008).
6. Delete a folder, open Trash, restore it. **Expect**: it is back at its original path with
   identical contents (`sha256sum` before and after).
7. Download a folder as ZIP and verify it unpacks to identical files.
8. Sign out, then open `/api/v1/tree/` and `/api/v1/content/<file>`. **Expect**: `401`, with no
   names or content leaked.
9. Upload an `.html` file and download it. **Expect**: it downloads (attachment) and is never
   rendered as a page.

**Edge cases**

- Start a ~2 GB upload and kill the browser tab halfway. **Expect**: no file under the target
  name, and no `.part` remains after the next restart.
- `touch ./data/users/alice/files/from-disk.txt` and refresh. **Expect**: it appears.
- Names with spaces, accents and emoji round-trip exactly.

## 4. Story 2: Third-party clients (P2)

1. In Settings → App passwords, create "laptop". **Expect**: the secret is shown once, and the
   list shows the name with "never used".
2. Connect clients with `https://<host>/dav/` (or `http://` on LAN), username `alice`, and the
   app password:
   - Desktop file manager: GNOME Files / Dolphin (`davs://`), macOS Finder, or Windows Explorer
   - Mobile: any WebDAV-capable file app
   - Sync tool, e.g. `rclone sync ./local rc:` with an rclone `webdav` remote (`vendor = other`)
   **Expect**: list, upload, download, rename, move and delete all work, and the web UI shows the
   changes (SC-006).
3. Try the main account password over WebDAV. **Expect**: `401`.
4. Conflict check: with `curl`, `GET` a file and note its `ETag`, change the file in the web UI,
   then `PUT` with `If-Match: <old etag>`. **Expect**: `412`. Both versions survive (FR-012).
5. Revoke "laptop". **Expect**: that client gets `401`, while other app passwords and the web
   session still work.
6. WebDAV conformance:
   ```bash
   cargo run -- serve &   # with an account "litmus" and an app password
   litmus http://127.0.0.1:8080/dav/ litmus '<app-password>'
   ```
   **Expect**: `basic`, `copymove`, `http` 100%; `locks` 100% except `owner_modify`; in `props`,
   only dead-property tests fail. `scripts/litmus.sh` does all of this and checks the result.

## 5. Story 3: Household / small team (P3)

1. As `alice` (admin) create `bob` with a 100 MB limit.
2. As `bob`, try to reach Alice's files via the web API (`/api/v1/tree/../alice`, encoded
   variants) and WebDAV (`/dav/../`, symlink tricks if you have shell access). **Expect**: always
   `403`/`404`, plus a `security.path_rejected` log entry (SC-009).
3. As `bob`, upload past 100 MB. **Expect**: refusal with "X MB of 100 MB used", and existing
   files untouched.
4. As `alice`, disable `bob`. **Expect**: Bob's web session and WebDAV clients get `401`
   immediately, and his files remain on disk.
5. Try to disable or demote `alice` while she is the only admin. **Expect**: `last_admin` error.
6. Reset Bob's password. **Expect**: Bob's old sessions end and the new password works.
7. Lock yourself out, then run `rustycloud admin reset-password alice`. **Expect**: you can sign
   in again.
8. Ten wrong passwords in a row. **Expect**: `429` with `Retry-After`, and `auth.failed` log
   lines without passwords.

## 6. Operations

- `rustycloud export > export.json`, then validate it against
  [contracts/export.schema.json](./contracts/export.schema.json). **Expect**: valid, with no
  secrets unless `--include-credentials` (FR-022).
- `grep -iE 'password|secret|token|authorization' <server log>`: only key names such as
  `auth.failed username=…` and the `setup-token` file path may appear. No values (FR-020).
- Run the server with outbound traffic blocked (e.g. `unshare -n` plus a veth to the LAN, or a
  firewall rule) and confirm nothing breaks and no outbound connections are attempted (FR-023).

## 7. Success criteria checks

| SC | How to verify | Pass when |
|---|---|---|
| SC-001 | Fresh machine, follow the published install doc (release binary + systemd + optional Caddy) with a timer | sign-in page in < 15 min |
| SC-002 | New person, no docs: sign in, create a folder, upload a file | < 2 min |
| SC-003 | `curl -T 1G.bin` (upload) and `curl -o` (download) over gigabit LAN | each < 30 s |
| SC-004 | Create 10,000 files in one folder, open it in the browser, measure until rows render | < 2 s |
| SC-005 | 1 GB RAM device (or `systemd-run -p MemoryMax=1G`): 5 parallel `rclone copy` jobs of mixed files | all complete, no OOM or crash |
| SC-006 | §4 step 2 with three different clients | all pass |
| SC-007 | Stop the server, open files directly under `data/users/*/files/` and `data/users/*/trash/*/` | 100% readable with original names; structure intact under `files/` |
| SC-008 | Integration test: 2 clients × 100 conflicting `If-Match` PUTs | no lost version (each write either lands or gets 412) |
| SC-009 | Integration test suite `security_isolation` plus §5 step 2 | 0 successful cross-user accesses |
| FR-005 | `cargo test -- --ignored large_file` (needs about 10 GB free disk) | 10 GB upload, ranged download, ZIP and WebDAV round trip all pass |

**Resource budget** (Technology constraints): after startup with one signed-in user and no
transfers, `ps -o rss= -p $(pidof rustycloud)` < 65536 KB.
