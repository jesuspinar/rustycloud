# Contract: Offline Editing (web UI, service worker, device storage)

**Feature**: 007-offline-edits | **Spec**: [../spec.md](../spec.md) |
**Data model**: [../data-model.md](../data-model.md) | **Research**: [../research.md](../research.md)

There is no new or changed HTTP API. This document fixes the behavior that tests are written
against:
- which server requests are relied on;
- what the service worker does;
- what is kept on the device;
- what the person sees.

## 1. Server interface used (unchanged)

All requests go under `/api/v1` with the session cookie, except `/healthz`. Spec 006 contract §1
already covers each one. This feature relies on them as follows.

| Request | Response | Used for |
|---|---|---|
| `GET /healthz` (public) | `200 ok`, or `503` | Probe while offline (research R5). `503` counts as unreachable |
| `GET /me` | `200 { id, username, role, … }`, or `401` | Remembered account, account check before a pass (R8) |
| `PUT /content/{path}` + `If-Match: <baseEtag>` | `200` + `ETag` / `412` / `401` / `413` / `507` | Upload (R6) |
| `GET /content/{path}` | `200` bytes + `ETag` / `404` | After `412`: "already applied" vs conflict (R6) |
| `GET /tree/{dir}` | `200` listing / `404` | Missing file vs missing folder. Free name for a copy (R6) |
| `PUT /content/{dir}/{copyName}?conflict=fail` | `201` / `409 already_exists` | *Save as copy* for a pending save, idempotent (R6) |
| `DELETE /session` | `204` | Sign-out, possibly deferred (R9) |
| Any request answered `502`, `503` or `504`, or failing at the network level | – | Connection becomes `offline` (R5) |

No server code changes. `crates/rustycloud/src/http/assets.rs` gains a unit test pinning how
`/sw.js` is served (§2).

## 2. Service worker

| Item | Value |
|---|---|
| File | `/sw.js`, emitted by `vite-plugin-offline-shell` into `frontend/dist/`. It is a classic script with no `import` or `export` |
| Served as | `Content-Type: text/javascript`, `Cache-Control: no-cache`, the SPA CSP (existing build-root path in `assets.rs`) |
| Scope | `/` |
| Registered | From `main.tsx`, after `load`, only if `"serviceWorker" in navigator && isSecureContext && import.meta.env.PROD` (research R4) |
| `install` | Opens `rustycloud-shell-<hash>`, `addAll(precache list)`, then `skipWaiting()` |
| `activate` | Deletes other `rustycloud-shell-*` caches, then `clients.claim()` |
| `fetch` | `strategy(request)` below. No other cache writes, ever |

`strategy(request)` (pure, `src/sw/strategy.ts`, table-tested):

| # | Request | Result |
|---|---|---|
| 1 | Method is not `GET` | `pass` |
| 2 | Cross-origin | `pass` |
| 3 | Path starts with `/api/`, `/dav` or `/healthz` (any mode, including download navigations) | `pass` |
| 4 | Path is in the precache list | `cache-first` |
| 5 | `mode === "navigate"` | `network-first` (2.5 s timeout → cached `/index.html`; no cached copy → the network error) |
| 6 | Anything else (e.g. `public/assets/pdfjs-*`) | `pass` |

## 3. What is kept on the device

| What | Where | Contains file text? | Removed |
|---|---|---|---|
| Shell files | Cache Storage `rustycloud-shell-*` | **No** | At the next worker version |
| Remembered account | IndexedDB `meta.account` | No (id, username, role) | Sign-out |
| Pending saves | IndexedDB `pending` | Yes | Uploaded, discarded, or sign-out |
| Offline copies | IndexedDB `copies` | Yes | Trimmed (50 files / 50 MB), or sign-out |
| One-time notice flag | IndexedDB `meta.notice:<accountKey>` | No | Sign-out |
| Deferred sign-out | IndexedDB `meta.signOutPending` | No | Once `DELETE /session` succeeds |

Nothing else is written. No file text goes to `localStorage`, `sessionStorage`, Cache Storage,
cookies, the downloads folder (except on *Download*), or server logs (FR-027, FR-028).

## 4. Upload pass

Algorithm in research R6 and R12, states in data-model.md. Observable guarantees:

| Situation | Guarantee |
|---|---|
| Response lost after the server stored the body | The retry recognizes identical bytes and counts it as done. No conflict, no second write (FR-011, SC-004) |
| Connection drops mid-body | Stored file unchanged (spec 006 FR-012). The record stays `waiting(offline)` |
| Stored file changed elsewhere | No write. The record becomes `conflict(changed)` (FR-014) |
| File or folder gone | No write, nothing recreated. `conflict(deleted | folder-gone)` (FR-015) |
| `401` | Pass stops. All of the account's records become `waiting(sign-in)`. No redirect while the editor holds unsaved text |
| Signed in as another account | That account's records only. Other accounts' records are untouched and hidden (FR-025) |
| Two tabs run passes at once | At most one write lands per revision. The other sees `412` + identical bytes (R7) |
| *Save as copy* retried | At most one copy exists, named `name (n).ext` (R6) |

## 5. What the person sees

### Indicator (FR-017), in the `AppLayout` header after the sidebar trigger

| Condition | Shown |
|---|---|
| online, no pending saves | Nothing |
| online, *n* pending | Button "*n* not uploaded" with an up-arrow-cloud icon. Uploading shows a spinner |
| offline, no pending saves | Button "Offline" with a crossed-cloud icon |
| offline, *n* pending | Button "Offline · *n* not uploaded" |
| any conflict | The button is marked with a warning dot and the accessible name ends in "*m* need your attention" |

Choosing it opens a `Sheet` (side panel, bottom sheet on narrow screens) with the pending list.

### Pending list (FR-018, FR-019)

One row per pending save of the current account, newest first:
- the file name;
- the folder;
- "Saved *relative time*";
- the reason, from the table below.

| Reason | Text |
|---|---|
| `offline` | "Waiting for a connection" |
| `sign-in` | "Sign in again to upload" + *Sign in* (opens `/login` in a new tab, as in spec 006) |
| `storage-limit` | Server message + "Free some space, it will upload automatically." |
| `disk-full` | "The server is out of disk space." |
| `error` | Server message |
| `conflict: changed` | "Changed somewhere else after you edited it" |
| `conflict: deleted` | "Deleted or moved somewhere else" |
| `conflict: folder-gone` | "Its folder no longer exists" |

Row actions:
- *Open* (the editor, showing the pending text);
- *Download* (a `.txt`/`.md` file of the pending text, encoded like a save);
- *Discard…* (an `AlertDialog`: "Discard your changes to *name*? They have not been uploaded."
  with *Keep* as the default focus, and *Discard*);
- for conflicts, the choices of §5 "Conflict" inline.

The panel also has *Try again now* (starts a pass) and, over plain HTTP, the line "Opening
rustycloud without a connection needs HTTPS." (research R4).

### Conflict for a pending save (FR-015, FR-016)

The same panel as spec 006 contract §4, with wording for an earlier save:

| Kind | Message | Actions |
|---|---|---|
| `changed` | "*name* was changed somewhere else after you saved your changes on this device. Your changes have not been uploaded." | *Save as copy*, *Replace*, *Discard* |
| `deleted` | "*name* was deleted or moved somewhere else. Your changes have not been uploaded." | *Save as copy* (in the original folder), *Download*, *Discard* |
| `folder-gone` | "The folder *name* was in no longer exists. Your changes have not been uploaded." | *Download*, *Discard* |

Conflict prompt on start (FR-016): when the app starts, or the account changes, with at least
one conflict, a non-modal toast says "*m* files need your attention" with *Review*, which
opens the list. It is shown again at every start until the conflicts are resolved.

### Editor statuses (extends spec 006 contract §3)

| Status | Text next to the file name |
|---|---|
| `pending` | Cloud-up icon + "Saved on this device" (full: "Saved on this device. Will upload when online.") |
| `pending`, reason ≠ `offline` | Same + the reason text from the list |
| uploaded | "Saved" (spec 006 behavior, fades after 3 s) |
| text from an offline copy | Banner under the toolbar: "Offline copy from *relative time*. It may be out of date." |
| `local-conflict` | Panel: "This file was saved in another tab after you opened it." with *Save as copy* (online only), *Download*, *Discard and reload* |
| `unavailable: not-offline` | "This file isn't available offline." with *Close* |

One-time notice (FR-008), shown in the editor on the account's first pending save on this
device: "Your changes are saved in this browser only until they upload. Clearing this site's
data, closing a private window, or (in Safari) not opening rustycloud for a while removes
them." with *Got it*.

### Files page while offline (FR-022, FR-024)

- **No listing loaded yet** (started offline, or opened another folder while offline): in
  place of the list, the heading "You're offline" and "Available offline". This is the
  account's offline copies and pending saves, as one list without duplicates, sorted by
  `openedAt` or `savedAt`, each with its folder. Choosing a row opens the editor at that
  file's normal address (`/files/<dir>?edit=<name>`).
- **A listing already on screen**: it stays visible. Folder navigation, upload, *New
  folder*, *New text file*, rename, move, delete and download are disabled, with the tooltip
  or inline reason "You're offline". Opening a file opens the editor if it has an offline
  copy or a pending save. Otherwise it shows "This file isn't available offline."
- Rows with a pending save show a cloud-up icon with the accessible label "Not uploaded yet"
  (FR-003). This also applies online.

Trash, Settings and Users while offline show "Not available offline." with a link to Files.

### Sign-out (FR-020, FR-027)

With pending saves, *Sign out* opens an `AlertDialog`: "*n* files have changes that are not
uploaded. Signing out removes them from this device." It lists the names, with *Cancel* as
the default focus, and *Sign out and remove changes*.

Without pending saves, sign-out runs as today. In both cases, offline copies and the
remembered account are removed (research R9). While offline, the person is told: "You're
signed out on this device. The server session will end when you're back online."

### Sign-in page while offline

When the app starts offline with no remembered account, the page says: "You're offline.
Connect to sign in." The form is disabled.

### Accessibility and appearance (FR-030, FR-031)

- The indicator is a real `button`. The panel and dialogs trap focus and return it to the
  indicator.
- One `aria-live="polite"` region in `AppLayout` announces:
  - "You're offline" / "Back online";
  - "*name* uploaded";
  - "*name* needs your attention";
  - "*n* changes waiting".

  The editor's own live region announces "Saved on this device".
- All new controls are at least 44×44 CSS px on narrow screens. Colors use feature 003
  tokens, and `contrast.test.ts` covers the indicator, warning dot and banner in both
  appearances.

## 6. Tabs

| Event | Other tabs of the same browser |
|---|---|
| A pending save is written, uploaded, changed to a conflict, or discarded | Indicator, list, file-row markers and an open editor of that file update within 1 s (`BroadcastChannel`) |
| Sign-out in one tab | Every tab goes to the sign-in page. Open editors with unsaved text get spec 006's "Your session ended" state instead of losing text |
| Offline save in tab B of a file tab A also has open, based on the same revision | Tab A's editor (if not dirty) switches to the new pending text. If dirty, tab A's next save gets `local-conflict` |
