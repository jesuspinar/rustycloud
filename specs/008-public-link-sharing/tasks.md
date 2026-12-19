---

description: "Task list for Public Link Sharing"
---

# Tasks: Public Link Sharing

**Input**: Design documents from `/specs/008-public-link-sharing/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/openapi-shares.yaml,
contracts/public-links.md, quickstart.md

**Tests**: Included. Constitution Principle V requires acceptance tests that are written and seen
failing before each story's implementation, and integration tests against the running server
for every HTTP surface. The test approach is in research.md R16.

**Organization**: Tasks are grouped by user story so that each story can be implemented and
tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: The user story a task belongs to (US1–US5, as numbered in spec.md)

## Conventions used below

- "Rn" refers to the decisions in `specs/008-public-link-sharing/research.md`.
- "Contract §n" refers to `specs/008-public-link-sharing/contracts/public-links.md`.
- "OpenAPI" refers to `specs/008-public-link-sharing/contracts/openapi-shares.yaml`. After T002
  it is merged into `specs/001-personal-cloud-mvp/contracts/openapi.yaml`.
- Field rules are cited as `data-model.md` **Entity.field**. The entities are:
  - **Share link** (`id`, `user_id`, `token`, `token_hash`, `path`, `kind`, `allow_upload`,
    `password_hash`, `expires_at`, `created_at`, `last_opened_at`, `unavailable_at`, and the
    derived `state`)
  - **Visitor unlock** (`token_hash`, `share_id`, `created_at`, `expires_at`)
  - **Entry** (`shared`) and **Me** (`public_links`), the additions to existing entities
- Rust integration tests use `crates/rustycloud/tests/common/mod.rs` (`TestServer`, `client()`,
  `expect_error`, `capture_logs`), plus the share helpers from T003.
- Frontend tests use `frontend/tests/helpers.tsx` and `frontend/tests/fake-server.ts`, plus the
  share routes from T004.
- Commands run inside `nix develop` from the repository root unless a directory is given.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Schema, contract and test fixtures every story uses.

- [X] T001 Create `crates/rustycloud-core/migrations/0002_shares.sql` exactly as in
  data-model.md "Migration `0002_shares.sql`". It enforces:
  - `data-model.md` **Share link.token** (43 characters, unique) and
    **Share link.token_hash** (32 bytes, unique);
  - **Share link.path** (absolute, not `/`) and **Share link.kind** (`file`/`folder`);
  - **Share link.allow_upload** (0/1, only on folders) and **Share link.password_hash**
    (Argon2id or null);
  - **Share link.user_id** (cascades) and **Visitor unlock.share_id** (cascades).

  In `crates/rustycloud-core/src/db.rs`, extend `migrates_a_new_database_on_disk` to expect
  `share_unlocks` and `shares`. Extend `constraints_reject_bad_rows` with:
  - a root path;
  - `allow_upload = 1` on a file;
  - a 42-character token;
  - a non-Argon2 hash.
- [X] T002 [P] Merge `contracts/openapi-shares.yaml` into
  `specs/001-personal-cloud-mvp/contracts/openapi.yaml`:
  - the `shares` and `public` tags and paths;
  - `ShareToken`, `SharePath`, `ShareUnlockCookie`, `Share` and `ShareInfo`;
  - the `LinkUnavailable`, `LinkLocked` and `NoRoom` responses;
  - `Entry.shared` and `Me.public_links`;
  - the six new codes in the `Error.code` enum.

  Then run `(cd frontend && npm run gen:api)` and add `Share`, `ShareInfo` and `ShareState`
  aliases to `frontend/src/api/types.ts`.
- [X] T003 [P] Extend `crates/rustycloud/tests/common/mod.rs` with:
  - `create_share(server, client, path, body: Value) -> Value`, which posts `/shares`;
  - `token_of(share: &Value) -> String`, the part after `/s/` in `url`;
  - `public(server, token, tail) -> String`, which builds `/api/v1/public/s/<token><tail>`;
  - `visitor() -> Client`, with its own cookie jar and an `Origin` header for same-origin
    writes.
- [X] T004 [P] Extend `frontend/tests/fake-server.ts` with share routes:
  - owner: `GET`/`POST /shares` and `PATCH`/`DELETE /shares/:id`;
  - public: `GET /public/s/:token`, `POST …/unlock`, `GET …/tree/*`, `GET`/`PUT
    …/content/*`, `POST …/folders` and `GET …/archive`;
  - an in-memory store with switches for locked, unavailable, rate-limited, uploads and
    `sharing_enabled`;
  - a request log, so tests can assert that `/me` is never called.

**Checkpoint**: `cargo test -p rustycloud-core db::` and `(cd frontend && npm run lint)` pass.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Scoped storage, the link core, throttling, config, errors, redaction, the public
router and gate skeleton, and the visitor-side frontend plumbing. Every story builds on these.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

### Tests (write first, see them fail)

- [X] T005 [P] In `crates/rustycloud-core/src/storage/dirs.rs` `#[cfg(test)]`, add tests for
  `UserDirs::scoped` (R2). Build a scoped view on `/A` with `A/b.txt`, `A/in -> b.txt`,
  `A/out -> ../Secret`, `A/abs -> /etc` and a sibling `Secret/x`. Assert that:
  - `stat` of `/b.txt` works;
  - `/in` resolves;
  - `/out`, `/abs`, `/out/x` and `../Secret` are refused with `PathRejected` or
    `NotFound`;
  - the scoped commit lock is the same lock as the full one (taking one blocks the other);
  - `uploads` is shared.
- [X] T006 [P] In a new `crates/rustycloud-core/src/shares.rs` `#[cfg(test)]` module, against
  `db::open_in_memory()` and a test `Clock`, add tests for:
  - **create**:
    - `data-model.md` **Share link.token** is 43 base64url characters and differs per call;
    - **Share link.token_hash** = `hash_token(token)`;
    - **Share link.path** refuses `/`;
    - **Share link.kind** comes from the item on disk.
  - **lookup**: by `token_hash` only. Unknown → `None`.
  - **derived `state`**: `active`, then `expired` at `now >= expires_at`
    (**Share link.expires_at**), then `unavailable` once **Share link.unavailable_at** is
    set; the expiry moved forward makes it active again; `unavailable_at` is never cleared.
  - **path rewrite and delete SQL** (data-model.md "Path rules"): `/a` matches `/a` and
    `/a/x`, never `/ab`; names with `%` and `_` are taken literally; a keep-both destination
    gets the final name.
  - **unlocks**: **Visitor unlock.expires_at** = `created_at + 24 h`, and the value is stored
    hashed (**Visitor unlock.token_hash**); `clear_unlocks(share_id)` removes them all.
- [X] T007 [P] In `crates/rustycloud/src/http/middleware.rs` `#[cfg(test)]`, add tests for
  `redact_path` (R11):
  - `/s/<43>` → `/s/[link]`;
  - `/s/<43>/Day%202` → `/s/[link]/Day%202`;
  - `/api/v1/public/s/<43>/content/x` → `/api/v1/public/s/[link]/content/x`;
  - `/files/s/abc` and `/api/v1/tree/s` stay unchanged;
  - a malformed token after `/s/` is still redacted.
- [X] T008 [P] In `crates/rustycloud-core/src/config.rs` tests, check `[sharing]`:
  - `public_links` defaults to `true`;
  - the TOML `public_links = false` and the env `RUSTYCLOUD_SHARING__PUBLIC_LINKS=false` are
    both read;
  - an unknown key under `[sharing]` is rejected (`deny_unknown_fields`).
- [X] T009 [P] Write `frontend/tests/share-client.test.ts`:
  - each request goes to `/api/v1/public/s/<token>…` with `credentials: "same-origin"`;
  - the responses map to `{ok}`, `"locked"`, `"unavailable"`, `{rateLimited: seconds}`
    (from `Retry-After`) and `ApiError`;
  - a `401` never calls the owner unauthorized handler (`setUnauthorizedHandler` spy).

### Implementation

- [X] T010 In `crates/rustycloud-core/src/storage/dirs.rs`:
  - make `commit_lock` an `Arc<tokio::sync::Mutex<()>>`;
  - add `pub fn scoped(&self, folder: &UserPath) -> Result<UserDirs>`. It opens
    `self.files.open_dir(folder)` with `map_io`, and shares `uploads` (via `try_clone`) and
    the lock (R2).

  Do not add scoped views to the `Storage` cache. T005 must pass.
- [X] T011 [P] In `crates/rustycloud-core/src/auth/throttle.rs`:
  - add a `share: FailureLimiter` to `Throttles` with `MAX_FAILURES`/`WINDOW`, included in
    `prune()` (R6);
  - extend `limiters_are_independent` to cover all three limiters.
- [X] T012 [P] In `crates/rustycloud-core/src/config.rs`, add `SharingConfig { public_links:
  bool }` (default `true`, `deny_unknown_fields`) as `Config.sharing` with `#[serde(default)]`
  (R14). T008 must pass. Add the `[sharing]` block with its comment from R14 to
  `docs/examples/rustycloud.toml`.
- [X] T013 Implement `crates/rustycloud-core/src/shares.rs` (`pub mod shares` in `lib.rs`)
  until T006 passes:
  - `Share` row type, `State`, and the state derivation
    (`data-model.md` **Share link.state**, section "Derived state").
  - `create(pool, store, path, opts, now)`:
    - **Share link.path** is a valid non-root `UserPath`; the item must exist;
    - **Share link.kind** comes from `stat`;
    - **Share link.token** comes from `tokens::random_token()`, with **Share link.token_hash**;
    - **Share link.created_at** = now.
  - `list_for_user`, `get_for_user(id)` and `revoke(user_id, id)`.
  - `find_by_token(pool, token)`: shape check against `^[A-Za-z0-9_-]{43}$`, then lookup by
    hash. Also returns the owner's `enabled` flag.
  - `mark_unavailable(id, now)`: sets **Share link.unavailable_at** once.
  - `check_item(store, &share)`: `stat` of the path. Missing, or the other kind →
    `mark_unavailable`.
  - `rewrite_paths(tx, user_id, from, to)` and `delete_under(tx, user_id, path)` with the SQL
    from data-model.md "Path rules".
  - `create_unlock` / `validate_unlock` / `clear_unlocks` / `purge_expired_unlocks` per
    `data-model.md` **Visitor unlock.token_hash**, **Visitor unlock.share_id**,
    **Visitor unlock.created_at** and **Visitor unlock.expires_at**.
  - Logging per contract §5: ids only, never tokens.
- [X] T014 [P] Add the new error variants in `crates/rustycloud-core/src/error.rs`
  (`LinkUnavailable`, `LinkLocked`, `WrongPassword`, `UploadsNotAllowed`, `SharingDisabled`).
  Map them in `crates/rustycloud/src/http/error.rs`:
  - `404 link_unavailable` with one fixed message;
  - `401 link_locked` and `401 wrong_password`;
  - `403 uploads_not_allowed` and `403 sharing_disabled`;
  - `ApiError::no_room()` → `507 no_room` "This folder has no room left." (OpenAPI
    `NoRoom`).
- [X] T015 In `crates/rustycloud/src/http/middleware.rs`, add:
  - `redact_path(&str) -> Cow<str>` until T007 passes;
  - `public_headers()`: a `ServiceBuilder` that sets `X-Robots-Tag: noindex, nofollow,
    noarchive`, `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store`
    (contract §2, R12);
  - `share_cookie(value, token, secure)` and `share_cookie_value(headers)` for `rc_share`
    (contract §3).

  In `crates/rustycloud/src/lib.rs`, log `path = %redact_path(req.uri().path())` in the
  request span.
- [X] T016 Create the public router skeleton (R4):
  - `crates/rustycloud/src/http/public/mod.rs` with `router(state)`, nested by
    `crates/rustycloud/src/http/api/mod.rs` at `/public/s/{token}`. It sits outside
    `require_auth` and inside `csrf`, and is layered with `public_headers()`.
  - A `LinkGate` extractor that does, in order (R4):
    1. `throttles.share.check(ip)` → `429`;
    2. `find_by_token`;
    3. active and owner enabled;
    4. `check_item`;
    5. a password stub (always unlocked until US3).

    A miss at step 2 or 3 counts as a throttle failure, and every miss returns
    `LinkUnavailable`. The gate yields `{share, owner, store}`.
  - `AppState::share_store(&owner, &share)` in `crates/rustycloud/src/state.rs`: runs
    `usage.ensure(full)` and then, for folders, builds a `UserStore` on
    `dirs.scoped(&share.path)` (R2).
- [X] T017 [P] In `crates/rustycloud/src/http/assets.rs`, add `X-Robots-Tag: noindex, nofollow,
  noarchive` to SPA responses whose path starts with `/s/` (contract §2). Add a unit test next
  to `build_root_responses_carry_the_spa_csp`.
- [X] T018 [P] Create `frontend/src/api/share-client.ts` until T009 passes. It is a fetch
  wrapper over `/api/v1/public/s/<token>` with `info`, `unlock`, `tree`, `contentUrl`,
  `archiveUrl`, `put` (XHR progress, through `putFile`) and `mkdir`. It never imports
  `notifyUnauthorized`.
- [X] T019 [P] Create `frontend/src/lib/share-routes.ts`:
  - `shareRoute(token, folderPath)`;
  - `shareViewerRoute(token, folderPath, name)`;
  - `parseShareLocation(pathname, search)`, which encodes segments like `folderRoute`.

  Add table tests in `frontend/tests/share-routes.test.ts`.
- [X] T020 Create `frontend/src/lib/content-source.tsx`: `ContentSourceProvider` and
  `useContentUrl()`, defaulting to `contentUrl` from `@/api/client`. Switch
  `frontend/src/hooks/use-image-blob.ts` and `frontend/src/components/viewer/PdfView.tsx` to
  `useContentUrl()`. Existing `frontend/tests/Files.viewer.test.tsx` and
  `ImageView.test.tsx` must pass unchanged.
- [X] T021 In `frontend/src/main.tsx`, render a lazily loaded `<ShareApp>` from
  `frontend/src/pages/share/ShareApp.tsx` when `location.pathname` starts with `/s/`. It
  renders with no `AuthProvider` or offline provider (R15). Start `ShareApp` as a stub that
  shows "Loading…". Add `<meta name="referrer" content="no-referrer">` to
  `frontend/index.html`, and assert it in `frontend/tests/index-html.test.ts`.

**Checkpoint**: `cargo test` and `(cd frontend && npm test)` pass. Opening `/s/x` shows the stub
and makes no `/api/v1/me` request.

---

## Phase 3: User Story 1 - Share a file or folder with a link (Priority: P1) 🎯 MVP

**Goal**: Owners create, copy and revoke links for files and folders. Visitors view and download
through them, confined to the shared item, and links follow moves and end on delete.

**Independent Test**: spec Story 1 "Independent Test" and quickstart §3 and §8.

### Tests for User Story 1 (write first, see them fail)

- [X] T022 [P] [US1] Write `crates/rustycloud/tests/shares_api.rs`, Story 1 part:
  - **`POST /shares`**:
    - `201` with `url` = `/s/<43>` (or `public_url/s/…` when configured);
    - `path`, `name`, `kind` and `state: active`;
    - `has_password: false` and `allow_upload: false`.
  - **`POST /shares` refusals**: `/` → `400`; a missing path → `404`; another user's path is
    impossible, because paths are the caller's own.
  - **Several links per item** (FR-002).
  - **`DELETE /shares/{id}`**: `204`; another user's id → `404`.
  - **`GET /tree`**: shows `shared: true` only on entries with an active link
    (`data-model.md` **Entry.shared**).
- [X] T023 [P] [US1] Write `crates/rustycloud/tests/shares_public.rs`, Story 1 part, using
  `visitor()`:
  - file link:
    - `GET` info gives name, kind, size, modified and etag, and no `path`;
    - `GET content/` returns identical bytes with the owner download headers;
    - `Range` gives `206`, and resuming completes a 50 MB file;
    - `HEAD` works;
    - `content/x` and `tree/` → `409 invalid_destination`.
  - folder link:
    - `tree/` lists entries with paths relative to the share (`/b.txt`);
    - `tree/Sub` works;
    - `content/Sub/c.txt` works;
    - `archive` gives a ZIP of the whole folder named after it, and `archive?dir=/Sub&name=c.txt`
      works.
  - revocation: after `DELETE /shares/{id}`, the next request → `404 link_unavailable`. A
    download already streaming (use `held_body`-style slow reading) still completes.
  - visitor attempts to rename, move, delete or upload (FR-010) → `404` or `405`.
- [X] T024 [P] [US1] Write `crates/rustycloud/tests/shares_lifecycle.rs` (spec Edge Cases,
  quickstart §8), checking after each step that the link serves the expected item:
  - rename via `POST /move` → same token works, new name shown;
  - WebDAV `MOVE` into another folder → works;
  - moving a parent folder → works;
  - `keep_both` move → follows the final name.
  - `POST /delete` → the row is gone; restore from trash → still `404`; recreate the same
    path → still `404`.
  - WebDAV `DELETE`, a `replace` move onto the shared item, and DAV `MOVE` with
    `Overwrite: T` onto it → the old link is gone and never serves the new item.
  - admin disables the owner → `404`; re-enable → works. Deleting the account → rows gone.
  - `rm -r` of the item on disk → `404`, the owner list shows `unavailable`, and recreating
    it by hand stays `404`.
  - deleting on disk while stopped, then restarting the server on the same data dir → the
    owner list shows `unavailable`.
  - replacing the shared file's content via `PUT ?conflict=replace` and DAV `PUT` → the link
    serves the new bytes.
- [X] T025 [P] [US1] Write `crates/rustycloud/tests/security_shares.rs`, Story 1 part:
  - **SC-004**: at least 200 generated escape attempts against a folder link whose folder
    contains `escape -> ../Private` and `abs -> /etc`. Generate combinations of `..`,
    `%2e%2e`, `%2F`, `%00`, `%5C`, double encoding, trailing slashes, symlink hops and
    `archive?name=` values, over `tree`, `content`, `archive` and `folders`.
    - None returns `2xx` with content outside the folder.
    - No body contains `Private`, `secret` or the owner's username.
    - Attempts that reach storage are logged.
  - **FR-009**: no public response body or header contains the owner's username or the
    shared item's parent path.
  - **FR-012**: unknown, revoked, owner-disabled and malformed-token responses are
    byte-identical apart from `date` and `x-request-id`.
  - **FR-030, unknown tokens**: 10 random tokens → `404`, then `429` with `Retry-After`. A
    valid link from that IP is also `429`. Another IP is unaffected (use `trusted_proxies`
    + `X-Forwarded-For`).
  - **FR-032**: `X-Robots-Tag`, `Referrer-Policy` and `Cache-Control: private, no-store` on
    every public response, including errors. `X-Robots-Tag` on `/s/<token>` SPA responses.
- [X] T026 [P] [US1] Extend `crates/rustycloud/tests/security_logs.rs` (SC-008, first part):
  create, open and download through a file link and a folder link, and revoke one. Add every
  token to `Secrets`. Assert that none is in the logs and that `/s/[link]` is.
- [X] T027 [P] [US1] Write `frontend/tests/SharePage.test.tsx`, Story 1 part, against the fake
  server (contract §7):
  - file link shows name, size, date and *Download*; a JPEG/PDF opens in the viewer via the
    share content URL;
  - folder link lists entries, opens a subfolder (the URL becomes `/s/<t>/Sub`), keeps the
    breadcrumb rooted at the share name, and has a *Download all* href to
    `…/archive?dir=%2FSub`;
  - an unavailable link shows "This link is not available";
  - a rate-limited one shows the minutes;
  - `document.title` is correct;
  - `/api/v1/me` is never requested.
- [X] T028 [P] [US1] Write `frontend/tests/ShareDialog.test.tsx`, Story 1 part (contract §8):
  - an item with no links shows the explanation and *Create link*;
  - creating shows the address and *Copy* (copies the absolute URL resolved against
    `location.origin`, and shows "Copied", with the `execCommand` fallback when
    `navigator.clipboard` is missing);
  - *Create another link* adds a row;
  - *Revoke* asks, then removes the row.
- [X] T029 [P] [US1] Write `frontend/tests/Files.share.test.tsx`, Story 1 part:
  - *Share link* in the actions menu and the context menu opens the dialog;
  - the "Shared" marker shows for `shared: true` in `FileList` and `FileListNarrow`;
  - the delete confirmation shows "*N* share link(s) will stop working…" when the
    selection or its contents have active links, and nothing when they have none.

### Implementation for User Story 1

- [X] T030 [US1] In `crates/rustycloud-core/src/storage/ops.rs` `move_item`:
  - under the commit lock, open a transaction;
  - call `shares::rewrite_paths(tx, user, from, &dest.path)`, which updates
    `data-model.md` **Share link.path**;
  - rename, then commit only on success, and roll back otherwise (R1).
- [X] T031 [US1] In `crates/rustycloud-core/src/trash.rs` `trash_locked`, run in one
  transaction:
  1. insert `trash_entries`;
  2. `shares::delete_under(tx, user, path)`;
  3. rename;
  4. commit, or roll back on failure.

  This replaces the insert-then-delete-on-failure. Log `share removed id=… reason=trashed`.
  Existing `api_trash.rs` and `dav_delete_trash.rs` must still pass.
- [X] T032 [US1] Create `crates/rustycloud/src/http/api/shares.rs`, routed under the protected
  router in `crates/rustycloud/src/http/api/mod.rs`:
  - `GET /shares`: runs `check_item` per row (R9) and returns `{sharing_enabled: true,
    shares}`, newest first;
  - `POST /shares` with `{path}`;
  - `DELETE /shares/{id}`.

  The `Share` JSON is per OpenAPI: `url` from `public_url` or `/s/<token>`
  (`data-model.md` **Share link.token**), and `state` from the derivation. Log `share created`
  and `share revoked` (contract §5).
- [X] T033 [US1] In `crates/rustycloud/src/http/api/files.rs` `tree`, set `shared` per entry
  (`data-model.md` **Entry.shared**) with one query for active links among the listed
  folder's direct children. Make `download` and `archive`'s response-building parts reusable
  functions that take a `UserStore` and a `UserPath`, for T035.
- [X] T034 [US1] Create `crates/rustycloud/src/http/public/info.rs`: `GET /` returns
  `ShareInfo` (OpenAPI). It gives the item's current `name`, which for a folder is the
  shared folder's own name, `kind`, `size`/`etag` for files, `modified`, and `allow_upload`.
  It never includes the path, the owner or `data-model.md` **Share link.id**.
- [X] T035 [US1] Create `crates/rustycloud/src/http/public/browse.rs` with:
  - `GET tree/{*path}`: folder links only, on the scoped store, via `UserPath::from_url_tail`;
    entries without `shared`;
  - `GET|HEAD content/{*path}`: file links need an empty path and use the full store at
    **Share link.path**; folder links use the scoped store; reuse T033's download helper
    (Range, `content_headers`, attachment);
  - `GET archive?dir&name`: folder links only. It reuses `stream_zip` on the scoped store,
    and names the ZIP after the folder (the share's name for `/`).

  Wrong kind → `invalid_destination`. T023 must pass.
- [X] T036 [US1] In `crates/rustycloud/src/tasks.rs` `startup`, check every link's item
  (`shares::check_item` per owner store, R9) after the trash reconcile. Owners that are
  disabled are checked too.
- [X] T037 [US1] Make T022–T026 pass: fix gaps in T030–T036 until `shares_api.rs` (Story 1),
  `shares_public.rs` (Story 1), `shares_lifecycle.rs`, `security_shares.rs` (Story 1) and
  `security_logs.rs` are green.
- [X] T038 [P] [US1] Create `frontend/src/components/shares/PublicFileList.tsx`:
  - a read-only list virtualized with `@tanstack/react-virtual`;
  - name, size and modified columns, sortable with `frontend/src/lib/file-sort.ts`;
  - a per-file *Download* link;
  - opening viewable files (`frontend/src/lib/viewable.ts`);
  - a card layout under the narrow breakpoint (spec 002).
- [X] T039 [US1] Implement `frontend/src/pages/share/ShareApp.tsx` and
  `frontend/src/pages/share/SharePage.tsx` (contract §7, Story 1 rows) until T027 passes:
  - route parsing via `share-routes.ts` and an info fetch via `share-client.ts`;
  - unavailable and rate-limited states in `frontend/src/pages/share/ShareLocked.tsx`;
  - **file view**: details, *Download*, and the inline viewer for viewable files;
  - **folder view**: breadcrumb, `PublicFileList`, *Download all*, and `?view=` with
    `FileViewer` inside a `ContentSourceProvider` that maps paths to `share-client`
    `contentUrl`;
  - appearance via the existing `use-appearance` hook;
  - document title.
- [X] T040 [P] [US1] Create `frontend/src/components/shares/CopyField.tsx`: a read-only input
  showing `new URL(share.url, location.origin)`, and *Copy* with
  `navigator.clipboard.writeText`, falling back to select + `document.execCommand("copy")`
  and showing "Copied".
- [X] T041 [US1] Create `frontend/src/components/shares/ShareDialog.tsx` (shadcn `Dialog`,
  contract §8):
  - loads `GET /shares` filtered to the item's path;
  - explanation and *Create link*;
  - per row: `CopyField`, state badge, "No expiry", *Revoke* with `AlertDialog`;
  - *Create another link*.

  T028 must pass.
- [X] T042 [US1] In `frontend/src/components/FileList.tsx`,
  `frontend/src/components/FileListNarrow.tsx` and `frontend/src/pages/Files.tsx`:
  - add the *Share link* action (actions menu and context menu) that opens `ShareDialog`;
  - add the link icon with the label "Shared" for `entry.shared`;
  - in the delete confirmation, fetch `GET /shares` and count active links whose path equals
    or lies under a selected item, then show the contract §8 sentence.

  T029 must pass.

**Checkpoint**: quickstart §3 and §8 pass by hand. This is the MVP: share, visit, revoke, and
links that are safe across moves and deletes.

---

## Phase 4: User Story 2 - See and manage all my links (Priority: P2)

**Goal**: A *Shared links* page listing every link with state, last-opened time and actions.

**Independent Test**: spec Story 2 "Independent Test" and quickstart §4.

### Tests for User Story 2 (write first, see them fail)

- [X] T043 [P] [US2] Extend `crates/rustycloud/tests/shares_api.rs` with Story 2:
  - `GET /shares` returns all links newest first with `created_at` and `last_opened_at`
    (`null` until opened);
  - opening the share page (`GET` info) sets `last_opened_at`
    (`data-model.md` **Share link.last_opened_at**);
  - a second open within 60 s does not change it, and after `advance_clock(61 s)` it does;
  - file and tree requests do not set it;
  - `state` is `expired` after the clock passes `expires_at` (row set via the core API),
    and `unavailable` after the item is removed on disk;
  - `url` is stable across calls (copy again).
- [X] T044 [P] [US2] Write `frontend/tests/SharedLinks.test.tsx` (contract §8):
  - the table shows name, location, created, last opened ("Never"), state badges
    (Active/Expired/Item unavailable) and limits;
  - *Copy link* copies the same URL;
  - *Go to item* navigates to the folder route with the item;
  - *Revoke* removes the row;
  - the empty state;
  - the card layout at 360 px.

### Implementation for User Story 2

- [X] T045 [US2] In `crates/rustycloud/src/http/public/info.rs`, update
  `data-model.md` **Share link.last_opened_at** when it is null or more than 60 s old (R13),
  in `crates/rustycloud-core/src/shares.rs` `touch_opened`. T043 must pass.
- [X] T046 [US2] Create `frontend/src/pages/SharedLinks.tsx`:
  - a table, or cards when narrow, with all the contract §8 columns and actions;
  - *Edit* opens `ShareDialog` for the item.

  Add the `/shared` route (wrapped in `OnlineOnly`) to `frontend/src/App.tsx`, and the
  "Shared links" sidebar entry between Files and Trash to
  `frontend/src/components/AppLayout.tsx`. T044 must pass.
- [X] T047 [US2] In `frontend/src/components/shares/ShareDialog.tsx`, show each row's created
  and last-opened times and its state. Extend `frontend/tests/ShareDialog.test.tsx` so the
  dialog lists exactly the item's links (spec Story 2 scenario 5).

**Checkpoint**: quickstart §4 passes.

---

## Phase 5: User Story 3 - Limit a link with an expiry date or a password (Priority: P2)

**Goal**: Optional expiry dates and passwords, unlocking per browser session for at most 24 h,
and throttled password guessing.

**Independent Test**: spec Story 3 "Independent Test" and quickstart §5.

### Tests for User Story 3 (write first, see them fail)

- [X] T048 [P] [US3] Extend `crates/rustycloud/tests/shares_api.rs` with `PATCH /shares/{id}`:
  - `expires_at` in the future is accepted; in the past → `400`; `null` clears it
    (`data-model.md` **Share link.expires_at**);
  - `password` of 9 characters → `400` and of 10 → `200`, with `has_password: true`; `null`
    removes it (**Share link.password_hash**);
  - absent fields stay unchanged;
  - `POST /shares` with `password` and `expires_at` works too;
  - no response ever contains the password or a hash.
- [X] T049 [P] [US3] Extend `crates/rustycloud/tests/shares_public.rs` with Story 3:
  - **locked**: `GET` info, `tree`, `content` and `archive` → `401 link_locked`, whose body
    has no name, kind or size;
  - **unlock with a wrong password** → `401 wrong_password`;
  - **unlock with the right password** → `204` and a `Set-Cookie` `rc_share=…;
    Path=/api/v1/public/s/<token>; HttpOnly; SameSite=Strict` with no `Max-Age`/`Expires`,
    plus `Secure` when `public_url` is https (contract §3). Then all routes work.
  - **scope**: the cookie does not unlock another link.
  - **24 h**: after `advance_clock(24 h + 1 s)` → `401 link_locked`
    (`data-model.md` **Visitor unlock.expires_at**).
  - **password change or removal**: invalidates existing cookies; after a removal, no cookie
    is needed.
  - **expiry**: past `expires_at` → `404` even with a valid cookie; moving it into the future
    → works again with the same token.
- [X] T050 [P] [US3] Extend `crates/rustycloud/tests/security_shares.rs` (SC-005):
  - 10 wrong passwords → then `429` with `Retry-After`;
  - the sign-in limiter is unaffected, and the reverse;
  - 1,000 attempts are blocked within the first 10 failures.
- [X] T051 [P] [US3] Extend `crates/rustycloud/tests/security_logs.rs`: add link passwords,
  `rc_share` values and the unlock flow to `Secrets`.
- [X] T052 [P] [US3] Write the locked tests in `frontend/tests/SharePage.test.tsx`:
  - "This link is protected" with no item name in the DOM or title;
  - a wrong password shows "That password is not right";
  - the right one loads the item;
  - a later `401 link_locked` (password changed) returns to the form.

  Add expiry and password tests to `frontend/tests/ShareDialog.test.tsx`:
  - the date input sends the local end-of-day as UTC (fake timers and a time zone);
  - a past date shows "Pick today or a later date.";
  - *Clear*;
  - set, change and remove the password, with the 10-character rule shown;
  - the row shows "Expires *date*" and "Password".

### Implementation for User Story 3

- [X] T053 [US3] In `crates/rustycloud-core/src/shares.rs`, add `update(pool, hasher, user_id,
  id, changes, now)`:
  - **`expires_at`**: must be in the future (`data-model.md` **Share link.expires_at**, R8).
  - **`password`**: `validate_password`, then `hasher.hash` into
    **Share link.password_hash**. Setting, changing or removing it calls `clear_unlocks` in
    the same transaction (**Visitor unlock.share_id**).
  - **`create`** accepts the same optional fields.

  Add the `PATCH` handler to `crates/rustycloud/src/http/api/shares.rs`. Log `share changed`.
  T048 must pass.
- [X] T054 [US3] Finish the gate's password step in
  `crates/rustycloud/src/http/public/mod.rs`: when **Share link.password_hash** is set,
  require a valid `rc_share` cookie (`validate_unlock`), else `LinkLocked`. Add `POST /unlock`
  to `crates/rustycloud/src/http/public/info.rs`:
  - verify with `PasswordHasher::verify`;
  - wrong → record a share throttle failure and `WrongPassword`;
  - right → `create_unlock` and `share_cookie` (`Secure` per `is_https`).

  T049 and T050 must pass.
- [X] T055 [US3] In `crates/rustycloud/src/tasks.rs` `hourly_jobs`, call
  `shares::purge_expired_unlocks` next to the session purge.
- [X] T056 [P] [US3] In `frontend/src/pages/share/ShareLocked.tsx`, add the password form
  (contract §7 "Locked"): a labeled field, *Open*, and error text. In
  `frontend/src/pages/share/SharePage.tsx`, return to it on any later `"locked"` result.
- [X] T057 [US3] Create `frontend/src/components/shares/ShareSettings.tsx`, expiry and password
  parts:
  - a native `<input type="date">` styled like `Input`, plus *Clear*, converting to the local
    end-of-day ISO (R8);
  - "Set password" / "Change password" with *Remove password*, and the account rule hint.

  Wire it into `ShareDialog` rows behind *Edit*, and show "Expires *date*" / "Password" in
  the rows and on `frontend/src/pages/SharedLinks.tsx`. T052 must pass.

**Checkpoint**: quickstart §5 passes.

---

## Phase 6: User Story 4 - Let visitors upload into a shared folder (Priority: P3)

**Goal**: An opt-in "view and upload" mode on folder links. Uploads always keep both copies,
count toward the owner's storage, and never let visitors change existing items.

**Independent Test**: spec Story 4 "Independent Test" and quickstart §6.

### Tests for User Story 4 (write first, see them fail)

- [X] T058 [P] [US4] Extend `crates/rustycloud/tests/shares_api.rs`:
  - `PATCH {allow_upload: true}` on a folder link → `200`, and on a file link → `400`
    (`data-model.md` **Share link.allow_upload**);
  - new links have `allow_upload: false`.
- [X] T059 [P] [US4] Extend `crates/rustycloud/tests/shares_public.rs` with Story 4:
  - with uploads on, `PUT content/new.txt` → `201`;
  - a `PUT` to an existing name → `201` named `name (1).ext` with the original untouched;
  - `?conflict=replace` and `If-Match` are ignored (still keep both);
  - a nested `PUT content/A/B/c.txt` creates the parents;
  - `POST folders` on a new path → `201`, and on an existing one → `200` unchanged;
  - with uploads off, or on a file link, `PUT` → `403 uploads_not_allowed`;
  - an owner quota just above usage, then a larger `PUT` → `507 no_room`, whose body has no
    digits, and `uploads/` is empty afterwards;
  - turning uploads off mid-way: an upload in progress (`held_body`) completes, and the next
    one is refused;
  - a cross-origin `PUT` → `403 csrf_rejected`;
  - **SC-009**: 100 files including clashes, a 1 GB file and a folder tree arrive with
    identical bytes.
- [X] T060 [P] [US4] Extend `crates/rustycloud/tests/security_shares.rs` (SC-010): at least 100
  attempts through an upload link to delete, rename, move or replace items, using:
  - `DELETE`, `MOVE`, `PATCH` and `POST /move|/copy|/delete` on public paths;
  - `PUT` with `conflict=replace`, `If-Match: *` and `If-None-Match`;
  - `PUT` onto a folder name;
  - path tricks in `folders`.

  After all of them, every original file's SHA-256 is unchanged.
- [X] T061 [P] [US4] Extend `frontend/tests/SharePage.test.tsx` with uploads (contract §7):
  - the *Upload* button and drop zone only appear when `allow_upload` is set;
  - progress is shown;
  - a keep-both result shows "Saved as *x (1).txt* because *x.txt* already exists.";
  - `507` shows "This folder has no room left.";
  - dropping a folder whose name exists uploads under `Name (1)/`;
  - no delete or rename controls exist.

  Extend `frontend/tests/ShareDialog.test.tsx`:
  - the *Allow uploads* switch appears only for folders;
  - turning it on shows the warning with the storage limit, or the no-limit text, from `Me`;
  - *Cancel* keeps it off.

### Implementation for User Story 4

- [X] T062 [US4] In `crates/rustycloud-core/src/shares.rs` `update` and `create`, accept
  `allow_upload` only for folders (`data-model.md` **Share link.allow_upload**, otherwise
  `400`). In `crates/rustycloud/src/http/api/shares.rs`, pass it through. T058 must pass.
- [X] T063 [US4] Create `crates/rustycloud/src/http/public/upload.rs` (R10):
  - **`PUT content/{*path}`**: requires a folder link with `allow_upload`, else
    `UploadsNotAllowed`. It uses `UploadWriter` on the scoped store, always with
    `Precondition::KeepBoth`, ignoring `conflict` and the `If-*` headers, and returns `201`
    with the final entry.
  - **`POST folders`**: `ops::mkdir`, mapping `AlreadyExists` with a folder to `200` and the
    existing entry, and to `409` for a file.
  - **Errors**: `QuotaExceeded` and `InsufficientStorage` map to `no_room`.

  Route both in `crates/rustycloud/src/http/public/mod.rs` with `DefaultBodyLimit::disable()`.
  T059 and T060 must pass.
- [X] T064 [P] [US4] In `frontend/src/lib/uploads.ts`, let `putFile` take a target URL builder
  (default: owner `contentUrl` + `?conflict=`). In `frontend/src/hooks/use-upload-queue.ts`,
  add a `mode: "visitor"` option that:
  - skips the conflict dialog;
  - computes a free top-level folder name from the loaded listing for dropped folders
    (`numbered_name` rules, as `frontend/src/lib/uploads.ts` already mirrors);
  - reports each job's final name.

  Existing upload tests must pass unchanged.
- [X] T065 [US4] In `frontend/src/pages/share/SharePage.tsx`, when `allow_upload` is set, add:
  - an *Upload* button for files and folders;
  - the `DropZone` and `UploadQueue` with `mode: "visitor"` and share URLs;
  - the keep-both and no-room messages from contract §7;
  - a refresh of the listing after each upload.

  T061 (page part) must pass.
- [X] T066 [US4] In `frontend/src/components/shares/ShareSettings.tsx`, add the *Allow uploads*
  switch for folders. Turning it on opens the `AlertDialog` warning (contract §8), with the
  limit from `useAuth().me.quota_bytes` via `human_bytes` formatting in
  `frontend/src/lib/format.ts`. Show "Uploads allowed" in rows and on `SharedLinks.tsx`.
  T061 (dialog part) must pass.

**Checkpoint**: quickstart §6 passes.

---

## Phase 7: User Story 5 - Operator turns public links off (Priority: P3)

**Goal**: One setting turns off all public links and hides sharing, keeping link settings for
later.

**Independent Test**: spec Story 5 "Independent Test" and quickstart §7.

### Tests for User Story 5 (write first, see them fail)

- [X] T067 [P] [US5] Extend `crates/rustycloud/tests/shares_api.rs` and
  `crates/rustycloud/tests/shares_public.rs`, starting the server with
  `TestServer::start_with(|c| c.sharing.public_links = false)` on a data dir that already has
  links:
  - `GET /me` has `public_links: false` (`data-model.md` **Me.public_links**);
  - `POST /shares` → `403 sharing_disabled`;
  - `GET /shares` has `sharing_enabled: false` and still lists the links, and `DELETE` works;
  - every public request → the same `404 link_unavailable`;
  - restarting with the default restores unexpired links with the same tokens.
- [X] T068 [P] [US5] Extend `frontend/tests/Files.share.test.tsx` and
  `frontend/tests/SharedLinks.test.tsx`: with `me.public_links = false`, *Share link* is
  absent, and *Shared links* shows the contract §8 banner with the list still revocable.

### Implementation for User Story 5

- [X] T069 [US5] In `crates/rustycloud/src/http/public/mod.rs`, add the gate condition
  `config.sharing.public_links` (step 3), failing as `LinkUnavailable`. In
  `crates/rustycloud/src/http/api/shares.rs`:
  - `POST` → `SharingDisabled` when the switch is off;
  - `GET` reports `sharing_enabled`.

  In `crates/rustycloud/src/http/api/mod.rs` `Me`, add `public_links` (`data-model.md`
  **Me.public_links**). T067 must pass.
- [X] T070 [US5] Hide *Share link* in `frontend/src/components/FileList.tsx`,
  `frontend/src/components/FileListNarrow.tsx` and `frontend/src/pages/Files.tsx` when
  `!me.public_links`. Add the banner to `frontend/src/pages/SharedLinks.tsx`. T068 must pass.

**Checkpoint**: quickstart §7 passes.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Export, documentation, accessibility, and full validation.

- [X] T071 [P] Export format v2 (FR-034, data-model.md "Export"):
  - in `crates/rustycloud-core/src/export.rs`, set `VERSION = 2` and add
    `ExportedShare { path, kind, created_at, expires_at, has_password, allow_upload,
    last_opened_at, unavailable_at }` per user, read in the same transaction. Never include
    `data-model.md` **Share link.token**, **Share link.token_hash** or
    **Share link.password_hash**.
  - update `specs/001-personal-cloud-mvp/contracts/export.schema.json` (`version` const 2, a
    `shares` array).
  - extend `crates/rustycloud/tests/ops_export.rs`: links are exported, it validates against
    the schema, and no token or hash appears anywhere in the output.
- [X] T072 [P] Documentation:
  - `docs/install.md`: a "Sharing links" section covering the switch, the HTTPS
    recommendation for links, and reverse-proxy access logs containing `/s/` paths (R11);
  - `docs/examples/Caddyfile`: a `log` block that skips or filters `/s/*` and
    `/api/v1/public/s/*` paths;
  - `specs/001-personal-cloud-mvp/contracts/cli-and-config.md`: the `[sharing]` section and
    the `/s/*` HTTP-surface row (contract §1, §6);
  - `README.md`: replace "no … sharing links" with a short description of public links.
- [X] T073 [P] Extend `frontend/tests/contrast.test.ts` with the share page states (locked,
  unavailable, file, folder, upload messages), the state badges and the "Shared" marker in
  both appearances (SC-011). Add keyboard-only tests to `frontend/tests/SharePage.test.tsx`:
  every action is reachable by Tab and activated by Enter/Space.
- [X] T074 Run the quality gates from quickstart §2. Fix every finding:
  - `cargo fmt --check`;
  - `cargo clippy --all-targets -- -D warnings`;
  - `cargo test`;
  - `cargo deny check advisories`;
  - `(cd frontend && npm run lint && npm test && npm audit --omit=dev)`;
  - `nix build .#rustycloud`.
- [ ] T075 Run quickstart §3–§10 by hand, including phones (SC-002, SC-011), the 1 GB device
  (SC-007) and the 10,000-file folder (SC-006). Record the results, with numbers and devices,
  in `specs/008-public-link-sharing/validation.md`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies.
- **Foundational (Phase 2)**: depends on Setup (T001 for `shares.rs`, T002 for frontend types).
  It blocks all stories.
- **US1 (Phase 3)**: depends on Foundational. It is the MVP.
- **US2 (Phase 4)**: depends on US1 (the owner API, `ShareDialog`, the public info route).
- **US3 (Phase 5)**: depends on US1. It is independent of US2. T057's *Shared links* column is
  skipped if US2 is not built yet.
- **US4 (Phase 6)**: depends on US1. It is independent of US2 and US3. T062 extends US3's
  `update`; if US3 is not built, create a minimal `PATCH` carrying only `allow_upload` first.
- **US5 (Phase 7)**: depends on US1. T070's banner needs US2's page.
- **Polish (Phase 8)**: depends on all stories that ship. T071 can start right after T013.

### Within Each User Story

- Tests are written first and seen failing (Principle V).
- core `shares.rs` → `http/api/shares.rs` and `http/public/*` → frontend client → components →
  pages.
- Each checkpoint is validated against its quickstart section before moving on.

### Shared files (same-file tasks are sequential)

| File | Tasks, in order |
|---|---|
| `crates/rustycloud-core/src/shares.rs` | T006 → T013 → T045 → T053 → T062 |
| `crates/rustycloud/src/http/api/shares.rs` | T032 → T053 → T062 → T069 |
| `crates/rustycloud/src/http/public/mod.rs` | T016 → T054 → T063 → T069 |
| `crates/rustycloud/src/http/public/info.rs` | T034 → T045 → T054 |
| `crates/rustycloud/src/http/middleware.rs` | T007 → T015 |
| `crates/rustycloud/src/tasks.rs` | T036 → T055 |
| `crates/rustycloud/tests/shares_api.rs` | T022 → T043 → T048 → T058 → T067 |
| `crates/rustycloud/tests/shares_public.rs` | T023 → T049 → T059 → T067 |
| `crates/rustycloud/tests/security_shares.rs` | T025 → T050 → T060 |
| `crates/rustycloud/tests/security_logs.rs` | T026 → T051 |
| `frontend/src/pages/share/SharePage.tsx` | T039 → T056 → T065 |
| `frontend/src/pages/share/ShareLocked.tsx` | T039 → T056 |
| `frontend/src/components/shares/ShareDialog.tsx` | T041 → T047 → T057 → T066 |
| `frontend/src/components/shares/ShareSettings.tsx` | T057 → T066 |
| `frontend/src/pages/SharedLinks.tsx` | T046 → T057 → T066 → T070 |
| `frontend/src/pages/Files.tsx`, `FileList.tsx`, `FileListNarrow.tsx` | T042 → T070 |
| `frontend/tests/SharePage.test.tsx` | T027 → T052 → T061 → T073 |
| `frontend/tests/ShareDialog.test.tsx` | T028 → T047 → T052 → T061 |
| `frontend/tests/Files.share.test.tsx` | T029 → T068 |
| `frontend/tests/SharedLinks.test.tsx` | T044 → T068 |

### Parallel Opportunities

- **Setup**: T002, T003 and T004 together with T001.
- **Foundational**:
  - all tests T005–T009 together;
  - then T010, T011, T012, T014, T017, T018 and T019 together;
  - T013 after T010;
  - T015 after T007;
  - T016 after T013–T015;
  - T020 → T021.
- **US1**:
  - the tests T022–T029 together;
  - T030 and T031 are core and can run together (different files);
  - T038 and T040 alongside the server work;
  - T032–T036 follow T030 and T031.
- **US2–US5**: within each story, all test tasks together. Once US1 is done, US3, US4 and US5
  can be built in parallel by different people, following the shared-file order above.
- **Polish**: T071, T072 and T073 together.

---

## Parallel Example: User Story 1

```bash
# Tests first, in parallel:
Task: "T022 owner API Story 1 tests in crates/rustycloud/tests/shares_api.rs"
Task: "T023 public API Story 1 tests in crates/rustycloud/tests/shares_public.rs"
Task: "T024 lifecycle tests in crates/rustycloud/tests/shares_lifecycle.rs"
Task: "T025 confinement/uniform 404/headers in crates/rustycloud/tests/security_shares.rs"
Task: "T027 share page tests in frontend/tests/SharePage.test.tsx"
Task: "T028 dialog tests in frontend/tests/ShareDialog.test.tsx"

# Then core hooks and visitor UI pieces in parallel:
Task: "T030 link path rewrite in crates/rustycloud-core/src/storage/ops.rs"
Task: "T031 link delete in crates/rustycloud-core/src/trash.rs"
Task: "T038 frontend/src/components/shares/PublicFileList.tsx"
Task: "T040 frontend/src/components/shares/CopyField.tsx"
```

## Parallel Example: User Stories 3–5 after the MVP

```bash
Task: "T048–T052 Story 3 tests"   # then T053 → T054 → T055, T056, T057
Task: "T058–T061 Story 4 tests"   # then T062 → T063, T064 → T065, T066
Task: "T067–T068 Story 5 tests"   # then T069, T070
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1: Setup.
2. Phase 2: Foundational.
3. Phase 3: US1. Create, copy and revoke links. Visitors browse, view and download, confined to
   the item. Links follow moves and end on delete.
4. **Stop and validate** quickstart §3 and §8. The MVP already meets every Principle IV
   share-link rule except passwords. Passwords are optional, and links are read-only.

### Incremental Delivery

1. Setup + Foundational.
2. US1, then validate §3 and §8 (MVP).
3. US2: the *Shared links* page, then validate §4. Recommended before wider use, because
   forgotten links are otherwise only visible per item.
4. US3: expiry and passwords, then validate §5.
5. US4: visitor uploads, then validate §6.
6. US5: the operator switch, then validate §7.
7. Polish: export v2, docs and accessibility, then the full quickstart and `validation.md`.

---

## Notes

- Tasks marked [P] touch different files and do not depend on incomplete tasks.
- Never log, export or return in an error body a token, a `rc_share` value or a link
  password (contract §5). Review every change under `shares.rs`, `http/public/` and
  `http/api/shares.rs` against that rule.
- Every public route must go through `LinkGate`. A route added without it is a security bug.
- Existing owner, WebDAV and spec 007 tests must keep passing unchanged after every task.
- Commit after each task or logical group, with Conventional Commit messages.
