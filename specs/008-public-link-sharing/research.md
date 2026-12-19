# Research: Public Link Sharing

Decisions for [plan.md](./plan.md). Each entry gives the decision, why, and what was rejected.
"Spec" means [spec.md](./spec.md). R-numbers of other features are written with their feature,
e.g. "001 R3".

## R1. How a link knows which item it points to

**Decision**: A link stores the owner, the item's **path** relative to the owner's `files/`
root, and its **kind** (`file`/`folder`). rustycloud keeps the path correct itself, at the two
places every change passes through:

- `ops::move_item` (web API move/rename and WebDAV `MOVE`): rewrites the path of every link on
  the moved item and inside it, from `from` to the final destination (`dest.path`, which may
  be a `name (n)` for `keep_both`).
- `trash::trash_locked` (web API delete, WebDAV `DELETE`, the destination of a `replace` move
  or copy, WebDAV `Overwrite: T`): deletes every link on the trashed item and inside it.

Both run under the owner's commit lock. The database change and the `rename` are one unit: a
transaction is opened, the rows are changed, the rename runs, and the transaction commits only
if the rename succeeded. Otherwise it rolls back. Path prefixes are matched with
`path = :p OR substr(path, 1, length(:p) + 1) = :p || '/'`, never `LIKE`, because names may
contain `%` and `_`.

Uploads that replace a shared file (`conflict=replace`, WebDAV `PUT`, the editor's save) keep
the path, so the link keeps working with the new contents (spec Edge Cases "Changed
contents"). Copies do not touch links. Restoring from the trash creates no link, because the
rows are already gone (FR-023).

**Outside rustycloud** (spec Edge Cases, Assumptions): when a request, the owner's link list or
the startup check finds nothing at the path, or an item of the other kind, the link is marked
`unavailable_at` and never works again, whatever appears there later.

**Why**: Files are plain files (Principle III), so the path is the only identity that survives
everything rustycloud does. All moves and deletes already pass through these two functions
under one lock, so no other code path can change an item without the links following.

**Alternatives considered**:
- *Inode (and device) as identity*: every rustycloud write is a rename of a new file into place
  (001 data-model "Committing a write"), so the inode changes on every save. Links would break
  on each edit, or every write path would need to update the inode too. It would also differ
  after a backup restore. Rejected.
- *Extended attribute or sidecar id file on the item*: writes to user files and dot-files in
  their folders, which Principle III discourages. Lost by many copy tools. Rejected.
- *Lazy detection only (no hooks)*: cannot tell a trashed-then-recreated file from the original,
  which FR-023 forbids. Rejected.

## R2. Keeping visitors inside the shared item

**Decision**: A folder link is served through a **scoped store**: a `UserStore` whose `files`
directory handle is opened *on the shared folder* (`dirs.files.open_dir(path)`), sharing the
owner's commit lock, `uploads/` handle, usage counters and storage limit. Every visitor path is
a `UserPath` relative to the shared folder, and all existing storage code (`ops::list`,
`ops::stat`, `file::open`, `archive::stream_zip`, `UploadWriter`) runs on it unchanged. cap-std
resolves every path beneath that handle with `openat2(RESOLVE_BENEATH)`, so `..`, absolute
symlinks and symlinks that leave the shared folder are refused by the kernel (001 R3), even if
they point to the owner's own files (spec Edge Cases "Symbolic links"). `list` already skips and
logs such symlinks, and `archive` already leaves them out.

`UserDirs` gains `scoped(&self, folder: &UserPath) -> Result<UserDirs>`. The commit lock moves
behind an `Arc` so the scoped copy shares it. Usage is computed on the owner's full handles
(`usage.ensure(&full)`) before the scoped store is built, so a scoped `rescan` can never
happen. Scoped stores are never cached in `Storage`, so the periodic rescan only sees full
handles.

A **file link** accepts no sub-path. Its one file is opened through the owner's full handles at
the stored path.

The shared item's own path, name and parents never appear in public responses. Entries are
relative to the shared folder (`/` is the shared folder), and the root's name is the share's
item name. The API never returns a full path (FR-009).

**Why**: Confinement by kernel-enforced directory handles is already how rustycloud keeps users
apart. Reusing it gives the same guarantee one level down, with no new path-checking code to get
wrong.

**Alternatives considered**: prefix-checking joined paths in Rust (string checks miss symlinks
and races); a separate `ShareStore` type with its own copies of list, stat and archive
(duplicate code). Rejected.

## R3. The link address and its secret

**Decision**: `https://<host>/s/<token>`, where `<token>` is `tokens::random_token()`: 256
random bits, base64url, 43 characters (FR-004). The database keeps:

- `token_hash` (SHA-256): the only column used to **look up** a link, through a unique index,
  so the time a lookup takes reveals nothing about valid secrets;
- `token`: the secret itself, so the owner can copy the link again (spec Story 2, Assumptions).

The secret is never written to logs (R11) and is left out of the metadata export (FR-034).

The owner API returns `url`: `public_url + "/s/" + token` when `public_url` is configured,
otherwise `/s/<token>`, which the web interface turns into an absolute address with the page's
own origin.

**Why**: A path-based link works everywhere: chat apps, email, `curl` and `wget` for plain file
links (spec Assumptions). Storing the secret readable is the spec's explicit choice. The
database sits in the same data directory as the files it protects, so encrypting the column
with a key stored next to it would add code without adding protection (Principle I).
Constitution Principle IV allows (does not require) hashing server-generated secrets.

**Alternatives considered**:
- *Secret in the URL fragment (`/s#token`)*: never reaches servers or proxy logs. But browser
  downloads and `curl` cannot send it, so every download would need a second short-lived URL or
  cookie step, and plain links would stop working in command-line tools. Rejected for
  simplicity. The proxy-log trade-off is documented instead (R11).
- *Hash only (no copy again)*: rejected by the spec (Story 2 scenario 2).
- *Shorter, human-typable codes*: below 128 bits, which Principle IV forbids.

## R4. Public API shape

**Decision**: A new public router nested at `/api/v1/public/s/{token}`. It sits outside
`require_auth`, but inside the existing CSRF layer, so a visitor's `POST`/`PUT` must be
same-origin like every other API write. Its routes are `GET /` (link info), `POST /unlock`,
`GET /tree/{*path}`, `GET|HEAD /content/{*path}`, `GET /archive`, `PUT /content/{*path}`
and `POST /folders`. See [contracts/openapi-shares.yaml](./contracts/openapi-shares.yaml).

Every public request runs the same **link gate** first:
1. share throttle check (R6), then `429` if blocked;
2. look up by `token_hash`;
3. "active" check: row exists, `unavailable_at IS NULL`, not past `expires_at`, owner enabled,
   `sharing.public_links` on;
4. item check: path still holds an item of the stored kind, otherwise mark unavailable (R1);
5. password check (R5).

Steps 2–4 all fail as `404 link_unavailable` with the same body (FR-012). A miss at step 2 or 3
counts as a throttle failure.

The owner API (`/api/v1/shares…`) stays behind `require_auth` like the rest.

**Why**: Same framework, error format, CSRF protection and range/zip code as the owner API. One
gate keeps all checks in one place, so new public routes cannot skip one.

**Alternatives considered**: serving share pages from the server as HTML (a second UI stack,
against the constitution's React frontend); reusing the owner routes with a link cookie (mixes
two authorization models on one route). Rejected.

## R5. Link passwords and unlocking

**Decision**:
- **Hashing**: Argon2id through the existing `PasswordHasher`, with its 2-permit semaphore
  (FR-020, Principle IV). Length rules are the account rules (10–256 characters,
  `validate_password`).
- **Unlocking**: `POST …/unlock {password}`. On success the server creates an **unlock**: a
  256-bit random value, stored as a SHA-256 hash with `expires_at = now + 24 h`, and sent as
  the cookie `rc_share=<value>; Path=/api/v1/public/s/<token>; HttpOnly; SameSite=Strict`,
  with `Secure` on HTTPS, as for sessions. It has **no `Max-Age`**, so it ends when the
  browser closes, and the server-side expiry gives the 24-hour limit (FR-019).
- **Changing or removing the password** deletes all of the link's unlocks in the same
  transaction (FR-019, Story 3 scenario 5).
- **Wrong passwords**: `401 wrong_password`, counted by the share throttle (R6).
- **Until unlocked**, every other route of the link answers `401 link_locked`. That response
  carries nothing about the item, not even its kind or name (FR-018).

**Why**: The cookie path scopes each unlock to its own link with no lookup table in the browser,
and `SameSite=Strict` is enough because every request that needs it comes from the share page
itself. Plain links set no cookie at all.

**Alternatives considered**: a signed stateless cookie (cannot be revoked on password change
without a version field, and needs a server key); storing unlocks in memory (lost on restart,
which is acceptable but no simpler than a table); a separate 6-character minimum for link
passwords (two rules to explain; the account rule is already familiar). Rejected.

## R6. Rate limiting

**Decision**: `Throttles` gains a third `FailureLimiter`, `share`, with the sign-in limits (10
failures per IP, then one per 90 s, 001 R7). Failures are unknown or inactive tokens (gate
steps 2–3) and wrong passwords. Blocked IPs get `429 rate_limited` with `Retry-After` for every
public share request, before any lookup. Attempts are logged with the IP and reason, never the
token (FR-030, SC-005).

**Why**: The same mechanism, limits and pruning as sign-in. It is a separate limiter so link
guessing cannot lock anyone out of signing in, and the other way round.

**Alternatives considered**: per-link counters (a guesser rotates links); limiting successful
requests too (would throttle people browsing a large shared folder, and the constitution asks
for limits "like sign-in", which count failures only). Rejected.

## R7. The same "not available" answer for every inactive link

**Decision**: The API answers `404 {code: "link_unavailable"}`, and the page shows "This link is
not available" for unknown, revoked, expired, unavailable, disabled-owner and
sharing-turned-off links alike. Responses do not differ in headers either. The lookup is one
indexed query on `token_hash` in every case. A path inside a valid folder link that does not
exist is the ordinary `404 not_found`.

**Why**: FR-012. Holders of a dead link learn nothing about why. Guessers cannot tell "never
existed" from "existed".

## R8. Expiry dates

**Decision**: `expires_at` is an instant (RFC 3339 UTC). The share dialog has a date input. The
browser turns the chosen day into the owner's **local end of day** (`23:59:59.999` local, sent
as UTC), and the link list shows that instant in the owner's time zone (Story 3 scenario 1).
The server only compares `now < expires_at`, using the injectable `Clock` so tests can move
past expiry. Dates in the past are refused with `400`. New links have no expiry (FR-021, Q1).
Expired links stay listed and come back if the date is moved forward (Story 3 scenario 6).

**Why**: "End of that day" means the owner's day. Only the browser knows the owner's time zone,
and the server stays time-zone free.

## R9. Lifecycle outside moves and deletes

**Decision**:
- **Disabled owner**: the gate checks `users.enabled`. Nothing is deleted, so re-enabling
  restores the links (spec Edge Cases).
- **Deleted owner**: `ON DELETE CASCADE` from `users` (FR-024).
- **Password reset, sessions ended**: links are not tied to sessions, so nothing changes.
- **Startup check**: `tasks::startup` checks every link's path and marks missing or changed
  ones unavailable (R1). This covers changes made on disk while the server was stopped, and
  a crash between rename and commit.
- **Owner list**: `GET /shares` checks each listed path the same way, so the owner sees
  "Item unavailable" without a visitor having to open the link first.
- **Sharing turned off** (R14): rows are kept and the gate refuses. Turning sharing back on
  restores links that have not expired (Story 5).

## R10. Visitor uploads

**Decision**: A folder link with `allow_upload` accepts `PUT …/content/{path}` and
`POST …/folders` on its scoped store (R2):

- The precondition is always `Precondition::KeepBoth` (FR-027). The query parameter
  `conflict` is not accepted, and `If-Match` is ignored, so a visitor can never replace a file.
  The final name is returned in the `201` entry for the page to show (Story 4 scenario 3).
- Missing parent folders are created by the existing commit (`create_parents`), so whole
  folders upload as files with relative paths, as for owners.
- For a folder upload, the page picks a free top-level folder name (`Name (1)`, …) from the
  listing before sending, so two people uploading `Photos/` get two folders. This is a
  convenience. The guarantee that nothing is ever overwritten comes from `KeepBoth` on every
  file.
- `POST …/folders` creates an empty folder (and parents). If the folder exists, the answer is
  `200` with the existing entry, which changes nothing.
- Quota: the scoped store carries the owner's storage limit, and reservations go to the owner's
  counter (FR-028). `QuotaExceeded` and `InsufficientStorage` become `507 no_room` with the
  message "This folder has no room left." and no numbers. Partial files are removed by
  `UploadWriter`'s drop (001).
- Turning uploads off takes effect on the next request (Story 4 scenario 7). An upload already
  streaming finishes (spec Edge Cases).
- Uploads are refused with `403 uploads_not_allowed` on file links and on folder links without
  `allow_upload`.

**Why**: The owner's upload path, unchanged. Only the precondition and the error mapping differ.

**Alternatives considered**: a separate "visitor uploads" staging folder for the owner to
accept (not in the spec, adds a workflow); server-side folder renaming (the server sees
individual files, so it cannot know which ones belong to one dropped folder). Rejected.

## R11. Keeping secrets out of logs

**Decision**:
- The request span logs the path through `redact_path()`: the segment after `/s/` and after
  `/api/v1/public/s/` becomes `[link]`. Query strings are already never logged (001 FR-020).
- Share code logs link ids, never tokens, unlock values or passwords. Escape attempts log the
  path relative to the shared folder (FR-008).
- Owner actions log `share created id=… user=…` and `share revoked id=…` (FR-031).
- `docs/install.md` notes that reverse proxies log request paths, so `/s/` secrets appear in
  the proxy's access log, and shows how to drop them in the Caddy example.
- `tests/security_logs.rs` gains a run that creates, opens, unlocks, uploads through and
  revokes links, then searches the captured logs for every token, unlock value and password
  (SC-008).

**Why**: FR-031 and constitution Principle IV. The one place a link can appear by default is
the request path, and that is one function.

## R12. Response headers on public routes

**Decision**:
- **Search engines and referrers** (FR-032): SPA responses for `/s/*`, and every
  `/api/v1/public/*` response, carry `X-Robots-Tag: noindex, nofollow, noarchive`. The SPA
  already sends `Referrer-Policy: no-referrer` (001 R13). Public API responses get it too.
  `index.html` adds `<meta name="referrer" content="no-referrer">` as a second layer for
  links inside PDFs opened in the viewer.
- **Caching**: public API responses carry `Cache-Control: private, no-store`, so a revoked
  link is not answered from a shared cache. File content and archives carry the same.
- **File content**: `content_headers` (`nosniff`, `CSP: sandbox`) and
  `Content-Disposition: attachment` exactly as for owners (FR-033). The viewer fetches blobs
  as it does today (spec 004).

## R13. Last-opened time

**Decision**: `GET …/s/{token}` (what the share page calls when it opens) sets
`last_opened_at = now` when it is empty or older than 60 seconds. File, tree and archive
requests do not write.

**Why**: Story 2 needs "when it was last opened", not a request counter. One write per link
per minute keeps SQLite writes negligible on SD cards.

## R14. Operator switch

**Decision**: A new config section:

```toml
[sharing]
# Public share links. When false, no links can be created and existing links stop working
# until it is turned back on. Link settings are kept.
public_links = true
```

The environment variable is `RUSTYCLOUD_SHARING__PUBLIC_LINKS=false`, using the existing `__`
split. When it is off: the gate answers `link_unavailable`, `POST /shares` answers
`403 sharing_disabled`, and `GET /shares` still lists links (read-only, with
`sharing_enabled: false` in the response) so owners can revoke them. `Me` gains
`public_links: bool` so the interface can hide *Share link* (Story 5).

**Why**: One setting, on by default, as the spec requires. Principle II: safe default, no
required edit.

## R15. Web interface

**Decision**:
- **Share page outside the app shell**: `main.tsx` renders a separate `<ShareApp>` when
  `location.pathname` starts with `/s/`. That tree has no `AuthProvider`, no offline provider
  and no `/api/v1/me` call, and nothing from the visitor's own account is used (spec Edge
  Cases "Visitor already signed in"). It uses `share-client.ts`, a small fetch wrapper for
  `/api/v1/public/s/<token>` that never calls the owner 401 → sign-in redirect.
- **Routes**: `/s/:token` is the shared item, `/s/:token/<folder path>` a subfolder (each
  segment encoded as in `folderRoute`), and `?view=<name>` the viewer, as in spec 004.
- **Reuse**:
  - The viewer (`FileViewer`, `ImageView`, `PdfView`, `use-image-blob`) gets the content URL
    from a small `ContentSource` context (`contentUrl(path)` by default, the share URL on share
    pages), instead of importing `contentUrl` directly.
  - Uploads reuse `putFile` and the upload queue with a URL builder parameter. The conflict
    dialog is skipped, since the server always keeps both.
  - The folder list is a new read-only `PublicFileList`, virtualized with
    `@tanstack/react-virtual` like `FileList`, with the existing sort helpers and formatting.
    The owner's `FileList` is not reused because it carries selection, rename, move and
    context menus.
- **Owner side**:
  - A *Share link* action in the file actions menu and context menu opens `ShareDialog`
    (Dialog): the item's links, *Create link*, *Copy*, expiry date, password, *Allow uploads*
    with the warning (`AlertDialog`), and *Revoke*.
  - A new *Shared links* page (`/shared`, sidebar entry) lists every link with state and
    actions.
  - `FileList` and `FileListNarrow` show a link icon on entries with `shared: true`.
  - The delete confirmation counts active links on and inside the selection from
    `GET /shares` and names the number (FR-023).
- **Service worker**: no change. `/api/*` already passes through (007 contract §2), and `/s/…`
  navigations get the network-first shell like any other route.

**Why**: Reuses spec 004's viewer and spec 001's upload path. Keeps visitors fully separate from
the signed-in app's state, offline storage and redirects.

## R16. Testing

**Decision**:
- **Rust unit tests**:
  - token format and the lookup hash;
  - path rewrite and delete SQL with `%`, `_` and prefix-sibling names (`/a` vs `/ab`);
  - `UserDirs::scoped` confinement: symlinks out of the shared folder but inside the user
    root;
  - expiry comparison with `Clock`;
  - `redact_path`;
  - config parsing of `[sharing]`.
- **Rust integration tests** (new files under `crates/rustycloud/tests/`, against the running
  server, Principle V):
  - `shares_api.rs`: owner CRUD, list states, `shared` flag in listings, sharing switch,
    export v2;
  - `shares_public.rs`: Stories 1, 3 and 4 through the public API, including range resume,
    archive, unlock cookies, expiry, and keep-both uploads (SC-009, SC-010);
  - `shares_lifecycle.rs`: move/rename via API and WebDAV, trash, `replace` destinations,
    restore, disable/re-enable, delete account, outside-disk removal, startup check;
  - `security_shares.rs`: at least 200 generated escape attempts (SC-004), throttle (SC-005),
    identical `404` bodies (FR-012), no owner username or path in any public response
    (FR-009), at least 100 delete/rename/move/replace attempts through an upload link
    (SC-010), and headers (FR-032);
  - `security_logs.rs`: the log search (SC-008).
- **Frontend (Vitest + Testing Library)**:
  - `ShareDialog`, `SharedLinks`, `SharePage` (file, folder, locked, unavailable, uploads);
  - `share-client`;
  - `ContentSource` in the viewer;
  - delete-confirmation count.
- **Manual** (quickstart): phones (SC-002, SC-011), 1 GB device downloads (SC-007), 10,000-item
  folder (SC-006).

## R17. Dependencies

**Decision**: No new crate or npm package. Everything is covered by existing dependencies
(axum, sqlx, cap-std, argon2, sha2, rand, governor, async_zip, React, shadcn/ui,
`@tanstack/react-virtual`). The date input is the native `<input type="date">`, styled like
`Input`.
