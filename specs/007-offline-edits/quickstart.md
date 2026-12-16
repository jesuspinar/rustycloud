# Quickstart & Validation: Offline Editing for Text Files

How to run the feature, and the checks that prove each user story and success criterion.
Where to find the rest:
- behavior and wording: [contracts/offline.md](./contracts/offline.md)
- records and states: [data-model.md](./data-model.md)
- decisions: [research.md](./research.md)

## 0. Prerequisites

- Everything from the [spec 006 quickstart §0–1](../006-text-file-editor/quickstart.md):
  `nix develop`, a built and embedded frontend, a running server, the accounts `alice` and
  `bob`, and the `Editor/` fixtures.
- **Two ways to reach the server**:
  - `http://localhost:8080`, a secure context, so the service worker runs;
  - `http://<LAN IP>:8080`, plain HTTP, no service worker (§6).

  For phones, put the server behind HTTPS with the Caddy example in
  `docs/examples/Caddyfile`.
- Desktop Chrome, Firefox and Safari. One real iPhone (current iOS Safari) and one real
  Android phone (current Chrome).
- A second device or browser profile, plus a WebDAV client or `curl` with an app password
  for `alice` (for conflicts).
- Ways to go offline, from the most to the least realistic:
  1. stop the server (`Ctrl+C` on `cargo run`);
  2. turn off Wi-Fi or use airplane mode;
  3. DevTools → Network → *Offline*.

  Every story is checked with (1) and at least one of (2) or (3). DevTools *Offline* alone
  does not prove the "server down" path (research R5).

## 1. Run

```bash
nix develop
(cd frontend && npm ci && npm run build)
cargo run -- serve
```

Always validate against the **built and embedded** UI. `npm run dev` registers no service
worker (research R4).

## 2. Quality gates (must all pass, Constitution Principle V)

```bash
(cd frontend && npm run lint && npm test)
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo deny check advisories
(cd frontend && npm audit --omit=dev)    # no new runtime packages; fake-indexeddb is dev-only
nix build .#rustycloud                   # npmDepsHash updated for fake-indexeddb
```

Build checks:

```bash
test -f frontend/dist/sw.js
! grep -Eq '^\s*(import|export)\b' frontend/dist/sw.js            # classic worker (research R2)
grep -c 'pdfjs' frontend/dist/sw.js                                 # 0: pdf.js not precached
curl -sI http://localhost:8080/sw.js | grep -iE 'content-type|cache-control|content-security'
# expect: text/javascript, no-cache, the SPA CSP
```

## 3. Story 1: save while offline, upload later

| # | Steps | Expected |
|---|---|---|
| 1.1 | Open `Editor/a-notes.txt`. Stop the server. Type a line and press Ctrl+S | Status "Saved on this device". No unsaved-changes dot. The one-time notice (contract §5) appears once. The indicator shows "Offline · 1 not uploaded" |
| 1.2 | Close the editor and reload the page (server still stopped) | On localhost: the app opens offline (Story 4). On plain HTTP: browser error page, expected (§6). The pending save is still in the indicator after the server returns |
| 1.3 | Quit the browser completely. Start the server. Open rustycloud | Within 30 s, with no action, the indicator disappears and `curl` (app password) shows the new text. Line endings and final newline are unchanged (`cmp` with an expected file) |
| 1.4 | Open `a-notes.txt` offline, save, edit again, save again. Go online | Only the second text is stored. The stored file's ETag changed once (one write) |
| 1.5 | Online, open `c-windows.txt`. Kill the connection during Save (server `Ctrl+C` mid-request with a 4.9 MB `j-big.txt`) | The editor becomes "Saved on this device". After restart, the stored file is the old or the full new version, never partial (`sha256sum`) |
| 1.6 | Online, save normally | Exactly spec 006 behavior. IndexedDB `pending` stays empty (DevTools → Application) |

**SC-001**: repeat 1.1 → reload/browser restart/device restart → upload 50 times (scripted
with `scripts/` + DevTools on desktop, by hand ×5 on each phone). 50/50 stored.

**SC-002**: make pending saves for 10 files of 1 MB each, start the server, and time until
the indicator clears: ≤ 30 s.

## 4. Story 2: changes made elsewhere while offline

| # | Steps | Expected |
|---|---|---|
| 2.1 | Device A: open `todo.md`, go offline, edit, save. Device B (or WebDAV): change and save `todo.md`. A goes online | A does not upload. The indicator has a warning dot. The list shows "Changed somewhere else…". The stored file is B's text |
| 2.2 | From 2.1, choose *Save as copy* | `todo (1).md` holds A's text. `todo.md` is unchanged. The record is gone |
| 2.3 | Repeat 2.1, choose *Replace* | `todo.md` holds A's text |
| 2.4 | Repeat 2.1, but B changes the file **again** before A chooses *Replace* | *Replace* is refused as a new conflict. B's second text is intact |
| 2.5 | Repeat 2.1, choose *Discard* | The record is gone. Opening `todo.md` shows B's text |
| 2.6 | Offline edit of `gone.txt`. Meanwhile delete it on B | Conflict "Deleted or moved". *Save as copy* creates `gone.txt` in the folder. *Download* gives A's text. Nothing appears on its own |
| 2.7 | As 2.6, but delete the whole folder | "Its folder no longer exists". Only *Download* and *Discard* are offered |
| 2.8 | Leave a conflict unresolved. Reload, and reopen the browser | The "files need your attention" toast appears every time |
| 2.9 | Both devices save **identical** text offline. Bring both online | No conflict on either (research R6) |

**SC-003**: `frontend/tests/sync.test.ts` runs 100 randomized conflict cases against the
mocked server. Also, by hand, 10 cases mixing a second device and WebDAV. No version is lost
unless *Replace* or *Discard* was chosen.

**SC-004**: `sync.test.ts` drops the response after commit, or cuts the body, at random points
in 50 uploads. Each file ends old or newest-pending. Each revision is applied once. With
*Save as copy*, at most one copy exists. By hand: throttle to "Slow 3G", start an upload of
`j-big.txt`, and toggle *Offline* three times. One write and no duplicate copies.

## 5. Story 3: see and manage pending saves

| # | Steps | Expected |
|---|---|---|
| 3.1 | Offline, save `a.txt` and `b.md` | The indicator shows "Offline · 2 not uploaded". The list shows both, with folder, time and "Waiting for a connection". Both rows in the file list have the "Not uploaded yet" icon |
| 3.2 | *Download* `a.txt` from the list | The downloaded file has the pending text, encoded like a save (BOM and line endings kept) |
| 3.3 | *Discard…* `b.md` | The confirm dialog defaults to *Keep*. After *Discard*, the indicator shows 1 |
| 3.4 | *Sign out* | The dialog names `a.txt`. *Cancel* keeps everything. *Sign out and remove changes* → sign-in page |
| 3.5 | After 3.4, DevTools → Application → IndexedDB `rustycloud-offline` | `pending`, `copies` and `meta.account` are empty for alice (**SC-006**) |
| 3.6 | Offline sign-out (server stopped) | The message says the server session ends when back online. After the server restarts and the page reloads: the sign-in page, not signed back in. The server log shows `DELETE /api/v1/session` |
| 3.7 | Fill the server quota so a pending upload is refused | "Free some space, it will upload automatically." Empty the trash: uploads within about 1 minute with no action. The server log shows no PUT every 10 s while full (backoff) |
| 3.8 | Session expired (`rustycloud` admin revoke, or delete the cookie) with a pending save | "Sign in again to upload" + *Sign in* in a new tab. After signing in as alice, it uploads. Signing in as **bob** instead: bob sees no indicator and no list entry, and alice's record is untouched (**SC-007**) |

**SC-005**: a usability check with 5 people, on a laptop and a phone. "Is your last change to
X on the server?" and "Resolve the conflict on Y". Everyone answers correctly and resolves it
without help.

## 6. Story 4: open and edit while offline

On `http://localhost:8080`, and on each phone over HTTPS:

| # | Steps | Expected |
|---|---|---|
| 4.1 | Online: open `a.txt` and `b.md` in the editor and close them. Turn on airplane mode, then open rustycloud from a new tab | The interface appears within 3 s with "You're offline" and "Available offline: a.txt, b.md" (**SC-009**) |
| 4.2 | Open `a.txt` | Banner "Offline copy from … It may be out of date." Editable |
| 4.3 | Edit, save, go online | Uploads with conflict protection (as Story 2 if changed elsewhere meanwhile) |
| 4.4 | Offline, paste `/files/Editor?edit=never-opened.txt` | "This file isn't available offline." |
| 4.5 | Offline, try Trash, Settings, a folder, *Upload*, *New text file* | "Not available offline" / "You're offline". Nothing is attempted |
| 4.6 | Open 51 different text files online | DevTools shows ≤ 50 records in `copies` for alice, the oldest gone. Pending saves are never removed (make one first, then open 51 more) |
| 4.7 | Upgrade: rebuild the frontend with a visible change, restart the server, reload twice | The new version is shown. Only one `rustycloud-shell-*` cache remains |
| 4.8 | DevTools → Application → Cache Storage | Only shell files: no `/api/` URL and no file text (FR-028) |

Over plain HTTP (`http://<LAN IP>:8080`):
- 4.1 shows the browser's error page, which is expected;
- Stories 1–3 still work while a tab is open;
- the pending list shows "Opening rustycloud without a connection needs HTTPS."

## 7. Tabs and accounts

| # | Steps | Expected |
|---|---|---|
| 7.1 | Two tabs with `a.txt`. Offline save in tab 1 | The indicator in tab 2 updates within 1 s. Tab 2's editor (not dirty) shows the new text |
| 7.2 | Two tabs with `a.txt`, both edited (dirty). Save tab 1 offline, then tab 2 | Tab 2 gets "This file was saved in another tab after you opened it". Tab 1's pending text is intact |
| 7.3 | Two tabs open, pending saves, server back | One write per file (server log). No conflicts |
| 7.4 | Signed in as alice with pending saves, let the session expire (not sign out, which would remove them), then sign in as bob in the same browser | Bob sees nothing of alice's. When alice signs in again, her saves upload |

## 8. Accessibility and appearance

- Keyboard only: reach the indicator, open the list, *Open*, *Download*, *Discard*, resolve a
  conflict, sign out with the warning. Focus returns to the indicator.
- A screen reader (VoiceOver, Orca or NVDA) announces "You're offline", "Saved on this
  device", "a.txt uploaded" and "1 file needs your attention".
- Light and dark, wide and narrow (360 px): the indicator, panel, banner and dialogs meet the
  feature 003 contrast. Controls are ≥ 44×44 px.

## 9. Budget

| What | Target |
|---|---|
| Entry chunk growth | ≤ 5 % (the offline list and conflict UI are lazy where possible) |
| `sw.js` | ≤ 10 KB |
| Precache total | ≤ 1.5 MB (no pdf.js) |
| Server | No change in idle memory. One `GET /healthz` per 10 s per open tab, only while offline or pending |
