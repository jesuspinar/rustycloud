# Implementation Plan: Offline Editing for Text Files

**Branch**: `007-offline-edits` | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/007-offline-edits/spec.md`

## Summary

Saving in the spec 006 editor no longer fails when the server cannot be reached. The text
becomes a **pending save** in the browser's IndexedDB and is uploaded automatically once the
server answers again. Recently opened text files are kept as **offline copies**, so the
interface can open and edit them with no connection at all.

**Saving and uploading.** A save tries the normal conditional `PUT` first. Only a
network-level failure or a gateway error (`502`/`503`/`504`) turns it into a pending save.
Uploads reuse that `PUT` with `If-Match: <baseEtag>`. After a `412`, the client downloads the
stored file and compares bytes: identical means the earlier attempt landed (exactly-once,
without server help); different means a conflict. Conflicts get spec 006's three choices.
*Save as copy* picks its name on the client and sends `?conflict=fail`, so a retry can never
make a second copy.

**Several tabs.** `BroadcastChannel` keeps tabs in step, and Web Locks (where available)
avoid duplicate uploaders. A per-file revision counter enforces "replace only what you based
your text on" (FR-005).

**Opening offline.** A hand-written service worker (`/sw.js`), emitted by a small Vite plugin,
precaches only the app shell. It answers navigations network-first with a 2.5 s fallback to
the cached `index.html`, and passes every `/api`, `/dav` and `/healthz` request straight
through. It never caches user data. Service workers need HTTPS or `localhost`. Over plain HTTP,
Stories 1–3 still work and the UI explains the limit.

**Accounts.** `AuthProvider` gains an `offline` status that uses the last confirmed account.
Local records are keyed by `"<id>:<username>"`. Signing out warns about pending saves, then
removes all of the account's local data. Offline, the server sign-out is deferred to the next
start.

**No server code, API, CSP, database or export changes.** One Rust unit test pins how `/sw.js`
is served. No new runtime dependency. One dev dependency, `fake-indexeddb`, is added.

## Technical Context

**Language/Version**: TypeScript ~6.0 (React 19) for the web UI and the service worker. Rust
stable is unchanged (one unit test only).

**Primary Dependencies**:
- Existing: React, react-router 8, shadcn/ui on `radix-ui` (`Sheet`, `AlertDialog`,
  `Dialog`, `Button`, `Tooltip`), Tailwind CSS 4, lucide-react, Vite 8. Browser built-ins:
  IndexedDB, Service Worker + Cache Storage, `BroadcastChannel`, Web Locks (optional),
  `navigator.storage.persist`.
- **New (dev only)**: `fake-indexeddb` (Apache-2.0) for tests (research R14).
- No runtime dependency is added. `vite-plugin-pwa`/Workbox, `idb` and Dexie were rejected
  (research R1, R2).

**Storage**: Browser IndexedDB `rustycloud-offline` v1, with the stores `meta`, `pending` and
`copies` ([data-model.md](./data-model.md)), plus a shell-only Cache Storage. Nothing is
stored on the server.

**Testing**:
- Vitest + Testing Library + jsdom, with `fake-indexeddb`, injected `BroadcastChannel` and
  locks fakes, and mocked `fetch`.
- A pure table test for the worker's `strategy()`, and a plugin test on a fake bundle.
- A Rust unit test in `assets.rs` for `/sw.js` headers.
- Manual real-browser and real-device checks in [quickstart.md](./quickstart.md).

**Target Platform**: Current desktop Chrome, Firefox and Safari; iOS Safari; Android Chrome.
Story 4 needs a secure context (HTTPS or `localhost`). Server unchanged (Linux
x86_64/aarch64).

**Project Type**: Web application (Rust server with an embedded React frontend). This feature
changes the frontend and its build. The server gains one test.

**Performance Goals**:
- Pending saves upload within 30 s of the server becoming reachable while a tab is open
  (SC-002, 10 s probe).
- The offline interface appears within 3 s (SC-009, 2.5 s navigation timeout).
- An offline save of a 5 MB file completes in under 1 s (one IndexedDB transaction).
- Typing performance is unchanged from spec 006.

**Constraints**:
- No file text in Cache Storage, `localStorage`, `sessionStorage` or logs (FR-027, FR-028).
- The worker passes `/api`, `/dav` and `/healthz` through untouched (contract §2).
- The CSP is unchanged.
- Spec 006's online save path and its tests are unchanged.
- Offline copies are capped at 50 files and 50 MB per account. Pending saves are never
  dropped.
- The server sees nothing new except `GET /healthz` probes (one per 10 s per tab, only while
  offline or pending).

**Scale/Scope**:
- About 12 new and 9 changed frontend source files, 1 Vite plugin, and about 11 new test files.
- 1 Rust unit test and a few lines of docs.
- Up to 5 MB per pending save. Typical use is a handful of pending saves and up to 50 copies.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Notes |
|-----------|--------|-------|
| I. Simplicity Over Features | ✅ Pass (one dev dependency recorded) | Traces to spec FR-001–FR-031 and the user's answers (Q1 = B, Q2 = A). No runtime dependency: the IndexedDB wrapper (about 80 lines), the service worker (about 100) and the Vite plugin (about 60) are in-house instead of `idb`, Dexie or Workbox (R1, R2). No server-side idempotency store: content comparison covers it (R6). Web Locks are an optimization, not a requirement (R7). The dev dependency `fake-indexeddb` is in Complexity Tracking. No plugin system. |
| II. Effortless Self-Hosting | ✅ Pass | No configuration and no new service. The worker and shell are embedded in the binary like the rest of the frontend. Server cost is a tiny `/healthz` probe while offline or pending. Plain-HTTP installs keep working, with Story 4 needing HTTPS, as documented in `docs/install.md` and shown in the UI (R4). IndexedDB schema upgrades run automatically in `onupgradeneeded`. |
| III. Data Ownership & Open Standards | ✅ Pass | Files stay ordinary files, written only through the existing atomic `PUT`. No new server metadata, so the account export is unchanged. Pending saves are device-local drafts, outside the export by design (spec Key Entities). WebDAV clients and offline uploads are protected against each other through the same ETag check (feature 001 FR-012). |
| IV. Secure by Default | ✅ Pass | No new endpoints. Uploads need the normal session and check the account first (FR-029, R8). The offline status never talks to the server as signed in. Local records are bound to `id:username` and never shown to another account (FR-025). The worker caches only the public shell and passes all API/DAV traffic through (R3, table-tested), so no user data lands in Cache Storage. File text on the device is the spec's explicit trade-off (FR-028 replaces 006 FR-026), limited by sign-out removal and the sign-out warning, with server sign-out deferred, never skipped (R9). CSP unchanged (`default-src 'self'` covers the worker). No file text in logs. `forbid(unsafe_code)` unaffected. |
| V. Test-First Quality Gates | ✅ Pass | Tests derived from each story's acceptance scenarios are written first. The real IndexedDB code runs against `fake-indexeddb`. The sync engine is tested against every response class, lost responses, cut bodies, revision rebasing and copy idempotency (SC-003, SC-004 as randomized runs). Worker strategy table, plugin output, auth offline transitions, sign-out cleanup (SC-006), account isolation (SC-007). Rust: `/sw.js` headers. Gates: `fmt`, `clippy`, `cargo test`, `npm run lint`, `npm test`, `cargo deny`, `npm audit`. |

**Technology constraints**:
- ✅ React + TypeScript + shadcn/ui: the indicator, panel and dialogs use the existing
  `Sheet`, `AlertDialog` and `Button`.
- ✅ The frontend, now including `sw.js`, stays embedded in the single executable.
- ✅ Linux x86_64/aarch64 unaffected.
- ✅ No telemetry and no third-party requests. The only new request is `GET /healthz` to the
  person's own server.

**Post-design re-check (after Phase 1)**: ✅ Still passing. Confirmed against the current
code:
- `assets.rs` serves `dist/sw.js` from the build-root branch with `no-cache` and the SPA
  security headers, so no server change is needed;
- `SPA_CSP` has no `worker-src`, so `default-src 'self'` applies;
- ETags change on every atomic replace (`<ino>-<len>-<ctime>`), so `If-Match` detects any
  newer write, including same-length ones (already tested in spec 006);
- `PUT ?conflict=fail` returns `409 already_exists` without overwriting (spec 006 contract §1);
- `/healthz` is public and outside `/api`.

One accepted gap, inherited from spec 006 R6: *Save as copy* in a folder deleted at the same
instant can recreate that folder, with no data lost.

## Project Structure

### Documentation (this feature)

```text
specs/007-offline-edits/
├── plan.md              # This file
├── research.md          # Phase 0: decisions R1–R14
├── data-model.md        # Phase 1: IndexedDB schema, pending save + state machine, offline copy, connection/auth/editor states, shell cache
├── quickstart.md        # Phase 1: run, gates, per-story checks, tabs/accounts, accessibility, budget
├── contracts/
│   └── offline.md       # Phase 1: server reliance, service worker, device storage, upload guarantees, UI and wording, tabs
├── checklists/
│   └── requirements.md  # Spec quality checklist
└── tasks.md             # Phase 2 output (/speckit-tasks, not created by /speckit-plan)
```

### Source Code (repository root)

```text
frontend/
├── package.json                          # + devDependency fake-indexeddb
├── vite.config.ts                        # + offlineShell() plugin
├── scripts/
│   └── vite-plugin-offline-shell.ts      # NEW: emits sw.js, injects precache list + version, excludes pdf.js (R2)
├── src/
│   ├── main.tsx                          # registers the worker (secure context, prod only) (R4)
│   ├── App.tsx                           # RequireAuth lets `offline` through; "Not available offline" for Trash/Settings/Users
│   ├── sw/
│   │   ├── sw.ts                         # NEW: install/activate/fetch handlers (contract §2)
│   │   ├── strategy.ts                   # NEW: pure pass / cache-first / network-first decision (R3)
│   │   └── register.ts                   # NEW: registration guard (R4)
│   ├── offline/
│   │   ├── env.ts                        # NEW: injectable BroadcastChannel, locks, clock, storage.persist (R14)
│   │   ├── db.ts                         # NEW: IndexedDB open/upgrade v1, promise helpers (R1)
│   │   ├── store.ts                      # NEW: pending saves (revision rule), offline copies (trim), meta, account wipe (data-model)
│   │   ├── channel.ts                    # NEW: change notices across tabs (R7)
│   │   ├── connection.ts                 # NEW: online/offline state, /healthz probe, triggers (R5)
│   │   ├── sync.ts                       # NEW: upload passes, verify-by-bytes, conflicts, Replace/Save as copy/Discard, backoff (R6, R12)
│   │   └── OfflineContext.tsx            # NEW: provider + hooks (connection, pending list, record for a path)
│   ├── auth/
│   │   └── AuthContext.tsx               # `offline` status, remembered account, deferred sign-out, sign-out wipe (R8, R9)
│   ├── api/
│   │   └── client.ts                     # reports network/gateway failures to connection.ts (R5)
│   ├── hooks/
│   │   └── use-text-document.ts          # sources server/pending/copy; pending fallback on network-class failure; pending states (R13)
│   ├── components/
│   │   ├── AppLayout.tsx                 # indicator in header, live region, sign-out warning, conflict toast
│   │   ├── FileList.tsx                  # "Not uploaded yet" marker; offline-disabled actions
│   │   ├── FileListNarrow.tsx            # same
│   │   ├── editor/
│   │   │   ├── TextEditor.tsx            # pending status, offline-copy banner, one-time notice
│   │   │   └── EditorMessage.tsx         # pending-conflict / local-conflict / not-offline panels (contract §5)
│   │   └── offline/
│   │       ├── PendingIndicator.tsx      # NEW: header button (contract §5 "Indicator")
│   │       ├── PendingSheet.tsx          # NEW: list, row actions, conflict choices, HTTPS note
│   │       ├── OfflineFiles.tsx          # NEW: "You're offline / Available offline" list for the Files page
│   │       └── SignOutDialog.tsx         # NEW: warning naming pending files
│   └── pages/
│       ├── Files.tsx                     # offline mode, open-from-local, disabled actions
│       └── Login.tsx                     # "You're offline. Connect to sign in."
├── tests/
│   ├── helpers.tsx                       # + fake channel/locks, IndexedDB reset, online/offline fetch mocks
│   ├── offline-store.test.ts             # NEW: revision rule, trim 50/50 MB, account isolation, wipe (SC-006, SC-007)
│   ├── sync.test.ts                      # NEW: every response class, lost response, cut body, rebase, copy idempotency, 100 conflicts (SC-003), 50 interruptions (SC-004)
│   ├── connection.test.ts                # NEW: failure classes, probe schedule, triggers
│   ├── sw-strategy.test.ts               # NEW: contract §2 table
│   ├── offline-shell-plugin.test.ts      # NEW: manifest content, pdf.js excluded, no import/export
│   ├── AuthContext.offline.test.tsx      # NEW: offline status, reconnect, account switch, deferred sign-out
│   ├── TextEditor.offline.test.tsx       # NEW: Story 1 and 4 editor flows, local-conflict, notice, >5 MB refusal
│   ├── PendingSheet.test.tsx             # NEW: Story 3 list, actions, conflict choices
│   ├── Files.offline.test.tsx            # NEW: offline page, markers, disabled actions
│   ├── SignOut.offline.test.tsx          # NEW: warning, wipe, offline sign-out
│   └── contrast.test.ts                  # + indicator, warning dot, banner

crates/rustycloud/src/http/assets.rs      # + unit test: sw.js served as text/javascript, no-cache, SPA CSP
docs/install.md                           # + offline use needs HTTPS (R4)
flake.nix                                 # npmDepsHash for the new lockfile
specs/006-text-file-editor/spec.md        # FR-026: note "amended by spec 007 FR-028"
```

**Structure Decision**: The existing web-application layout (Cargo workspace + `frontend/`).
- Offline logic is a new, React-free module group, `frontend/src/offline/`, so the store and
  the sync engine are unit-testable without rendering. React access goes through
  `OfflineContext.tsx`.
- The worker lives in `frontend/src/sw/`. Its only import is `strategy.ts`, so it builds as a
  classic script.
- UI pieces live in `frontend/src/components/offline/`, next to `editor/` and `viewer/`.
- The server gains only a unit test. Spec 006's FR-026 gets a pointer to the amendment
  (spec FR-028).

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| New **dev** dependency `fake-indexeddb` (Apache-2.0, no runtime footprint) | Principle V: the IndexedDB wrapper, the revision rule (one transaction), trimming and account isolation must be tested as real IndexedDB code. jsdom has no IndexedDB | *An in-memory fake of `store.ts`*: leaves the transaction and index code, where the subtle bugs live, untested. *Browser-run tests (Playwright)*: a far larger toolchain (research R14). |
| A second build output (`sw.js`) via an in-house Vite plugin | Story 4 (user's Q1 = B) needs the shell available offline, including lazy chunks | *`vite-plugin-pwa` / Workbox*: dozens of packages and hidden routing (research R2). *Runtime-only caching without a plugin*: misses lazy editor chunks never loaded in that version, so the offline editor could fail to open. |

**Measured after implementation (T058, 2026-12-16)**:

| What | Spec 006 (`main`) | This feature | Change |
|---|---|---|---|
| Entry chunk `dist/assets/index-*.js` | 557,480 B | 582,700 B | +4.52 % (budget 5 %) |
| `dist/sw.js` | – | 1,878 B | budget 10 KB |
| Precache (shell cache) | – | 17 files, 964,534 B | budget 1.5 MB. No PDF viewer files |
| `nix build .#rustycloud` (x86_64, glibc) | 16,869,840 B | 16,910,800 B | +41 KB |
| Interface shown with the server stopped (headless Firefox 161, localhost) | – | 194–261 ms | SC-009: ≤ 3 s |
| One pending save uploaded after the server returns, page open | – | 9.9 s | SC-002: ≤ 30 s. Most of it is the 10 s probe interval |
| 10 pending saves of 1 MB uploaded once the app opens | – | 1.9 s | SC-002: ≤ 30 s |

Two changes made to stay within budget:
- The pending list (`PendingList-*.js`) and the sign-out warning (`SignOutDialog-*.js`) are
  loaded on first use.
- The conflict actions live in `src/offline/resolve.ts`, which only the lazily loaded editor
  and list import, so they are not in the entry chunk.

Details are in [validation.md](./validation.md).
