# Research: Offline Editing for Text Files

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

Each decision below resolves an open point of the Technical Context. Facts about the current
code were checked on `main` at `4a0a0b9`:

- `crates/rustycloud/src/http/assets.rs` serves build-root files with `no-cache`;
- `SPA_CSP` in `middleware.rs` has no `worker-src`, so workers fall back to
  `default-src 'self'`;
- ETags are `<ino>-<len>-<ctime>` (`rustycloud-core/src/storage/entry.rs`), and an atomic
  replace gives a new inode;
- `frontend/src/hooks/use-text-document.ts` is the spec 006 save state machine.

## R1. Where pending saves and offline copies live on the device

**Decision**: IndexedDB, through a small in-house promise wrapper
(`frontend/src/offline/db.ts`, about 80 lines). One database, `rustycloud-offline`, at schema
version 1, with the stores `meta`, `pending` and `copies` (data-model.md).

**Rationale**:
- IndexedDB is the only browser storage that works in every target browser, over plain HTTP,
  and from the page.
- It holds 5 MB strings comfortably.
- Its readwrite transactions make the "replace the pending save only if it is based on it"
  rule of FR-005 atomic across tabs.
- The wrapper needs only `open`, `get`, `put`, `delete`, `getAllByIndex` and `transaction`.

**Alternatives considered**:
- **`localStorage`**: synchronous, about 5 MB per origin in total, and strings only. One
  5 MB file would fill it, and writes block typing.
- **Cache Storage**: built for HTTP responses, has no transactions, and the shell cache would
  then also hold file text (R3 keeps it free of user data).
- **The origin private file system**: no atomic multi-record update, and older Safari support
  is uneven.
- **`idb`, `idb-keyval`, Dexie**: `idb-keyval` has no indexes or transactions. `idb` (about
  1 KB) would save some 40 lines and Dexie is far larger. Both violate Principle I's "smaller
  option exists" rule for so little code.

## R2. Keeping the web interface available offline (Story 4)

**Decision**: A hand-written service worker, `frontend/src/sw/sw.ts`, emitted as `/sw.js`.
A small Vite plugin, `frontend/scripts/vite-plugin-offline-shell.ts` (about 60 lines):
- emits the worker as its own chunk with a fixed name;
- in `generateBundle`, replaces the placeholder `self.__SHELL__` with the build's precache
  list and a version hash.

The list contains:
- `index.html`, `theme-init.js` and the favicon;
- every emitted JS, CSS and font file, including the lazy `TextEditor` and `MarkdownPreview`
  chunks.

It leaves out the copied pdf.js assets (`public/assets/pdfjs-*`, several MB), because the
viewer is not part of offline use.

The worker imports only `src/sw/strategy.ts`, which nothing else imports, so Rollup inlines
it. A test checks that the built `sw.js` contains no `import` or `export` statement, so it
runs as a classic worker in every target browser.

**Rationale**: About 120 lines in total, no runtime dependency, and fully visible behavior.
Lazy chunks must be precached, because a runtime-only cache would miss the editor chunk if
the person never opened a text file during that version. No server change is needed:
- `/sw.js` comes from the build root with `Content-Type: text/javascript` and `no-cache`;
- the root scope needs no `Service-Worker-Allowed` header;
- the CSP already allows same-origin workers.

**Alternatives considered**:
- **`vite-plugin-pwa` (Workbox)**: dozens of transitive packages and a manifest/install flow
  the spec does not ask for. Its configuration hides the routing that security review must
  see (R3).
- **No service worker** (Stories 1–3 only): rejected by the user's answer to Q1 (Story 4 in
  scope).
- **A module service worker** (`type: "module"`): simpler output, but support is not uniform
  across the target browsers. The classic-script check costs one test.
- **A web app manifest / installable PWA**: not requested. It would also exempt the site from
  Safari's storage eviction (R11), but adds an install flow and icons. It can be added later.

## R3. What the service worker intercepts

**Decision**: `strategy(request)` in `src/sw/strategy.ts` returns one of three strategies:

| Request | Strategy |
|---|---|
| Same-origin `GET` whose path is in the precache list (assets, `theme-init.js`, favicon) | **cache-first** from the current shell cache, then network |
| Same-origin navigation (`mode: "navigate"`, `GET`) whose path does not start with `/api/`, `/dav` or `/healthz` | **network-first** with a 2.5 s timeout, falling back to the cached `index.html` |
| Everything else: any `/api/`, `/dav` or `/healthz` request, any non-`GET`, any cross-origin request, any download navigation to `/api/v1/content/…` or `/api/v1/archive` | **pass-through**: no `respondWith`, so the browser handles it exactly as today |

The worker never puts responses into a cache at run time. The shell cache is filled only from
the precache list at `install`. On `activate`, the worker calls `clients.claim()` and deletes
older `rustycloud-shell-*` caches. `install` calls `skipWaiting()`.

**Rationale**:
- Pass-through by default means the worker can never serve a stale API response, a stale
  session result, or file content.
- Cache Storage therefore never holds user data (FR-027, FR-028; checked in quickstart §7).
- Network-first navigation keeps online behavior identical to today, including the server's
  CSP header on `index.html`.
- The 2.5 s timeout keeps SC-009's 3 s target when the network is present but the server is
  unreachable (a hanging TCP connect).
- A cached `index.html` response keeps the CSP and security headers it was stored with.

**Alternatives considered**:
- **Cache-first navigation**: an online person would see an old shell after an upgrade until
  the second load.
- **Stale-while-revalidate for API listings**: would put file names and folder contents in
  Cache Storage. The spec keeps folder browsing out of scope for offline use.
- **No timeout**: offline launch could take 20 s or more on a network that silently drops
  packets.

## R4. Service workers need a secure context

**Decision**: The page registers the worker only when `"serviceWorker" in navigator &&
window.isSecureContext && import.meta.env.PROD`. Over plain HTTP, nothing is registered:
- Stories 1–3 work unchanged, because IndexedDB and `BroadcastChannel` do not need a secure
  context.
- The pending list shows one line: "Opening rustycloud without a connection needs HTTPS."
- `docs/install.md` gains a sentence in its HTTPS section.

The spec's Assumptions record this.

**Rationale**: Browsers refuse service workers on insecure origins other than `localhost`.
The constitution allows plain HTTP (Principle IV, cookie note), so the limit must be
explained, not hidden.

**Alternatives considered**:
- **AppCache**: removed from all browsers.
- **Forcing HTTPS**: against the constitution's plain-HTTP allowance and the 15-minute
  install goal.

## R5. Knowing whether the server can be reached

**Decision**: `src/offline/connection.ts` keeps a single `online | offline` state.
- It becomes **offline** when a request to the server fails at the network level (`fetch`
  rejects) or returns `502`, `503` or `504` (a reverse proxy in front of a stopped server,
  or `/healthz` reporting a database problem).
- It becomes **online** when any request gets a non-gateway response, or when a probe
  `GET /healthz` returns `200`.
- While offline, or while pending saves exist, a probe runs every 10 s when the page is
  visible.
- A probe also runs at once on the `online` event, on `visibilitychange` to visible, and on
  window `focus`.

`navigator.onLine === false` only lets the app skip the probe. `true` is never trusted on its
own.

**Rationale**:
- The spec defines offline as "cannot reach the server", which includes a reachable network
  and a dead server. `navigator.onLine` only describes the network interface.
- `/healthz` is public, tiny and already used by the container health check. It reveals
  nothing, and a probe without a session is fine.
- A 10 s interval keeps SC-002 (uploads within 30 s of the connection returning) with room
  to spare, at negligible cost.

**Alternatives considered**:
- **`navigator.onLine` alone**: wrong for a down server and for captive portals.
- **Probing `/api/v1/me`**: answers `401` without a session, which would mix up
  "unreachable" and "signed out". It is also an authenticated endpoint polled for no reason.
- **Exponential backoff for the probe**: saves little, and would make "back online" slow to
  notice after a long outage.

## R6. Uploading pending saves exactly once

**Decision**: `src/offline/sync.ts` uploads each pending save with the existing conditional
write, then uses the content itself to tell "already applied" from "conflict":

1. `PUT /api/v1/content/{path}`, `If-Match: <baseEtag>`, with the body encoded by spec 006's
   `encodeText` (keeping the BOM and line endings).
2. **`200`**: success. Go to step 4.
3. **`412`**: `GET /api/v1/content/{path}`.
   - If it returns `200` with bytes identical to the body that was sent, the earlier attempt
     landed (its response was lost): success, with that response's `ETag`.
   - If the bytes differ: `conflict: changed`, keeping that `ETag` as `latestEtag` for
     *Replace*.
   - If it returns `404`: `GET /tree/{dir}`. A `404` there is `conflict: folder-gone`,
     otherwise `conflict: deleted`. This is spec 006 research R6.
4. On success, one IndexedDB transaction runs:
   - if the record's `revision` still equals the uploaded revision, delete it;
   - otherwise, a newer save was made from this one meanwhile (FR-005), so set the record's
     `baseEtag` to the new ETag and keep it pending.

   The offline copy is then updated with the uploaded text and ETag.

Conflict resolutions are just as safe to retry:
- **Replace** uses `If-Match: <latestEtag>` and the same content comparison on `412`.
- **Save as copy** does not use `conflict=keep_both`, which is not idempotent: a retry after a
  lost response would create a second copy (SC-004). Instead, it lists the folder, picks the
  first free `name (n).ext` (the same pattern as feature 001), stores that `copyName` in the
  record before sending, and sends `PUT ?conflict=fail`. On a retry, `409 already_exists` with
  identical bytes counts as success. `409` with different bytes picks the next free name.

**Rationale**: The server already guarantees all-or-nothing writes and conditional
overwrites. The only gap for exactly-once is a lost response, and comparing at most 5 MB of
bytes closes it without any server change. The same check makes two devices that saved the
same text not conflict with each other.

**Alternatives considered**:
- **An idempotency key header handled by the server**: needs a new table and endpoint
  semantics (Principle I) for a case the content comparison already covers.
- **Comparing ETags only**: a lost response leaves the client without the new ETag, so a
  retry would show a false conflict.
- **`keep_both` for pending copies**: duplicates on retry, as above. Spec 006's online editor
  keeps using it, because there a person watches the single attempt.

## R7. Several tabs of the same browser

**Decision**:
- **Change notices**: every write to the `pending` or `copies` store posts `{ type:
  "changed", accountKey, path }` on the `BroadcastChannel` `rustycloud-offline`. Each tab's
  `OfflineProvider` re-reads the affected record.
- **Single uploader**: a pass runs inside `navigator.locks.request("rustycloud-upload", {
  ifAvailable: true }, …)` when Web Locks exist (secure contexts). Otherwise each tab may run
  passes, because correctness never depends on a single uploader: conditional writes plus R6
  make a duplicate attempt a no-op.
- **Same file in two tabs (FR-005)**: each editor remembers the `revision` its text is based
  on (`0` = the server version, no pending save). An offline save runs in one transaction:
  - if the stored record's revision equals the editor's base revision (or there is no record
    and the base is `0`), write revision + 1;
  - otherwise refuse with the local conflict "This file was saved in another tab after you
    opened it", with the spec 006 choices applied to the pending text.

**Rationale**: `BroadcastChannel` and IndexedDB work in insecure contexts. Web Locks do not,
so they may only be an optimization.

**Alternatives considered**:
- **A lease record in IndexedDB with heartbeats**: more code, and needed only for an
  optimization.
- **`storage` events through `localStorage`**: a hack that writes to a second store.

## R8. Signing in, signed-in state and accounts while offline

**Decision**:
- `AuthProvider` remembers the last account it confirmed with `GET /me` (`{ id, username,
  role }`, no secrets) in the `meta` store, under `account`.
- When `/me` fails at the network level (R5), the status becomes **`offline`**, with `me` set
  to that remembered account. If no account is remembered, the status is `signed-out` and the
  sign-in page says it is offline.
- `RequireAuth` lets `offline` through. Pages other than Files (Trash, Settings, Users) show
  "Not available offline."
- In `offline`, the app reads only that account's local records and never sends anything
  that depends on the session (FR-029).
- When the connection returns, `AuthProvider` calls `/me` again:
  - `200` with the same account → `signed-in`;
  - `200` with another account → switch accounts. Local records of the first account stay
    hidden (FR-025);
  - `401` → the existing `unauthorized()` path. It respects spec 006's `holdUnauthorized`, so
    an editor with unsaved text is not navigated away.
- Records are keyed by **`accountKey = "<id>:<username>"`**, so a reset server that reuses
  id 1 for a different username does not see the earlier account's records.

**Rationale**: The session cookie is `HttpOnly` and cannot be read. The remembered account is
only a label for local data, and every upload still needs a valid session (FR-029).

**Alternatives considered**:
- **Keeping the status `loading` while offline**: the page would never render (Story 4).
- **Keying by `id` only**: a server reinstall could mix two people's local data.

## R9. Signing out, online and offline

**Decision**:
- Choosing *Sign out* first counts the account's pending saves. If there are any, an
  `AlertDialog` lists them. It offers *Cancel* (default focus) and *Sign out and remove
  changes* (FR-020).
- Signing out then, in one transaction, deletes the account's `pending` and `copies` records
  and the `account` marker, and posts a channel notice (other tabs drop to the sign-in page).
- It then sends `DELETE /session`. If the server cannot be reached, the app stores
  `signOutPending: true` in `meta`. At the next start, `AuthProvider` sends `DELETE /session`
  before anything else and clears the flag once it succeeds. Until then, it treats the person
  as signed out, so the still-valid cookie cannot silently sign them back in.

**Rationale**: Offline sign-out must still remove the local text (the shared-computer case),
and the server session must still end at the first chance.

**Alternatives considered**:
- **Refusing to sign out while offline**: leaves the device signed in when the person wants
  to leave it.
- **Clearing only local data**: the next online visit would be silently signed in again.

## R10. Offline copies

**Decision**:
- An offline copy is written after each successful online load in the editor, and after each
  successful save or upload. It holds the decoded text, the `TextMeta` (BOM, line ending),
  the ETag and `openedAt`.
- In the same transaction, the account's copies are trimmed: the least recently opened go
  first, until there are at most 50 and their total UTF-8 size is at most 50,000,000 bytes.
  Pending saves are a separate store and are never trimmed (FR-021).
- A failed copy write is ignored, because it is only a cache.
- Online, the editor always loads from the server, never from a copy, so a copy cannot hide a
  newer version.

**Rationale**: Measuring by UTF-8 size matches the "50 MB" in the spec as people understand
file sizes. IndexedDB's own overhead for UTF-16 strings stays within mobile browser quotas
(around 100 MB is a safe floor).

**Alternatives considered**:
- **Storing the raw bytes**: the editor needs text, so the decode would just be repeated.
- **Trimming by age**: the spec sets count and size limits, not a time limit (Q2 = A).

## R11. Keeping device storage from disappearing

**Decision**:
- At the first pending save of an account on this device, the app calls
  `navigator.storage.persist()` (where it exists) and shows the one-time notice of FR-008.
  The notice says that the change is kept only in this browser, and that clearing site data,
  closing a private window, or (in Safari) not visiting rustycloud for a while can remove it.
- A `QuotaExceededError` when writing a pending save first frees space by trimming that
  account's offline copies, then retries once. If that also fails, the editor shows spec
  006's network save-error. The text stays in the page and is not reported as kept (FR-007).

**Rationale**:
- Safari deletes script-writable storage of sites without user interaction after 7 days of
  browser use, unless the site is installed to the home screen.
- Chrome and Firefox may evict non-persistent storage under pressure.
- `persist()` reduces eviction where it is honored (Firefox may ask the person). The notice
  makes the remaining risk known, as the spec's edge cases require.

**Alternatives considered**:
- **Asking for persistence at every sign-in**: a permission prompt before anything needs
  keeping.
- **Saying nothing**: breaks FR-008.

## R12. When uploads are attempted

**Decision**: A pass runs:
- at app start (once signed in);
- when the connection becomes online;
- after each offline save;
- on the person's *Try again* in the pending list;
- every 10 s while connected and any record is waiting for `offline` or `sign-in`.

Records waiting for `storage-limit`, `disk-full` or another server error use their own backoff
(1, 2, 4, 8 and then 15 minutes, stored as `nextAttemptAt`), so a 5 MB body is not re-sent
every 10 s to a full server. A pass stops at the first `401` and marks every record of the
account as waiting for sign-in. No uploads run while no rustycloud tab is open (spec
assumption: no background upload).

**Rationale**: Fast recovery where the cause is the connection, and no hammering where the
cause is on the server.

**Alternatives considered**:
- **Background Sync**: Chromium only. The spec assumes no background upload.

## R13. Fitting into the spec 006 editor

**Decision**:
- `useTextDocument` gains a source and a pending layer. Its existing online path is unchanged
  when the file has no pending save.
- **Load**: if the account has a pending save for the path, the editor shows the pending text
  as its baseline (not dirty) with status `pending`, based on the pending record. Otherwise:
  - online, load from the server as today, then write the offline copy;
  - offline, load from the offline copy, with status `ready` and the flag `fromCopy`
    ("Offline copy, may be out of date").

  If there is neither, the editor shows "This file is not available offline."
- **Save, no pending record, online**: spec 006 `PUT` with `If-Match`. Only a network-level
  failure or a `502`/`503`/`504` now creates a pending save (`revision` 1, `baseEtag` =
  `doc.etag`), with the new editor status `pending`. All other responses keep their spec 006
  states.
- **Save, with a pending record or while offline**: write a new pending revision (R7) and
  start a pass. The editor follows its record: uploaded → *Saved*, `conflict` → the spec 006
  conflict panel bound to the sync engine's actions, waiting → status text.
- Two new editor statuses, shown next to the file name:
  - `pending`: "Saved on this device. Will upload when online."
  - `pending-conflict`: the conflict panel.

  `dirty`, the unsaved-changes guard, Back handling and the preview are unchanged.

**Rationale**: Spec 006's online behavior, its tests and its conflict wording stay intact.
Conflict handling for pending saves lives in one place (`sync.ts`), shared by the editor and
the pending list.

**Alternatives considered**:
- **Routing every save through the pending store**: simpler in principle, but it changes spec
  006's tested online path and writes file text to the device even when online, against FR-027.

## R14. Testing

**Decision**:
- Vitest with **`fake-indexeddb`** (dev dependency, Apache-2.0) imported in the offline test
  files, so the real wrapper, transactions and indexes are exercised.
- `BroadcastChannel` and `navigator.locks` are injected through `src/offline/env.ts`, with
  in-memory fakes in `tests/helpers.tsx`.
- `fetch` is mocked per scenario, as in spec 006's tests.
- The service worker's `strategy()` is a pure function with a table test.
- The Vite plugin is tested on a fake bundle (manifest contents, pdf.js excluded, no `import`
  or `export` in the output).
- Rust: one unit test in `assets.rs` pins `/sw.js` headers (`text/javascript`, `no-cache`,
  SPA CSP), so a later change to asset caching cannot make the worker sticky.
- Real-browser behavior is checked by hand in [quickstart.md](./quickstart.md): the DevTools
  "Offline" switch, a stopped server, Safari and iOS, and two devices.

**Rationale**: The constitution requires failing acceptance tests first (Principle V). An
in-memory fake of our own store would leave the real transaction logic untested.

**Alternatives considered**:
- **A Playwright suite**: a large new toolchain for a handful of checks that quickstart
  covers by hand. This matches spec 006's choice.
