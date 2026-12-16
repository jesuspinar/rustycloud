---

description: "Task list for Offline Editing for Text Files"
---

# Tasks: Offline Editing for Text Files

**Input**: Design documents from `/specs/007-offline-edits/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/offline.md, quickstart.md

**Tests**: Included. Constitution Principle V requires acceptance tests that are written and seen
failing before each story's implementation. The test approach is in research.md R14.

**Organization**: Tasks are grouped by user story so that each story can be implemented and
tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: The user story a task belongs to (US1–US4, as numbered in spec.md)
- Runtime changes are all in `frontend/`. The server (`crates/`) gets one unit test only (plan
  Summary).

## Conventions used below

- "Contract §n" refers to the sections of `specs/007-offline-edits/contracts/offline.md`.
- "Rn" refers to the decisions in `specs/007-offline-edits/research.md`.
- "006 …" refers to `specs/006-text-file-editor/` (its contract, data model and code).
- Field rules are cited as `data-model.md` **Entity.field**. The entities are:
  - **Account key** (`accountKey`)
  - **meta records** (`account`, `signOutPending`, `notice`)
  - **Pending save** (`accountKey`, `path`, `dir`, `name`, `text`, `meta`, `baseEtag`,
    `revision`, `savedAt`, `status`, `reason`, `message`, `conflict`, `latestEtag`,
    `copyName`, `nextAttemptAt`)
  - **Offline copy** (`accountKey`, `path`, `dir`, `name`, `text`, `meta`, `etag`, `size`,
    `openedAt`)
  - **Connection state** (`value`)
  - **Auth status** (`status`)
  - **Editor additions** (`source`, `baseRevision`, and the new editor states)
  - **Shell cache** (`name`, `contents`, `filled`, `removed`)
- Every test file that touches offline storage calls `installOfflineEnv()` from
  `frontend/tests/helpers.tsx` (T002) in `beforeEach`. Every test of server traffic uses
  `createFakeServer()` from `frontend/tests/fake-server.ts` (T003).
- Commands run inside `nix develop` from the repository root unless a directory is given.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: The test dependency and test fixtures every story uses.

- [X] T001 In `frontend/`, run `npm install --save-dev --save-exact fake-indexeddb@latest`.
  - Commit `frontend/package.json` and `frontend/package-lock.json`.
  - Update `npmDepsHash` in `flake.nix`: run `nix build .#rustycloud` and take the hash it
    reports.
  - Confirm `npm audit --omit=dev` reports nothing new: the package is dev-only (plan
    Complexity Tracking).
- [X] T002 [P] Extend `frontend/tests/helpers.tsx` with `installOfflineEnv(options?)`:
  - gives each test a fresh `IDBFactory` from `fake-indexeddb` as `globalThis.indexedDB`,
    plus `IDBKeyRange`;
  - installs an in-memory `BroadcastChannel` hub shared by all "tabs" of one test;
  - installs an optional fake `navigator.locks` (`withLocks: false` simulates plain HTTP);
  - stubs `navigator.storage.persist` with a spy;
  - controls `document.visibilityState` and `navigator.onLine`;
  - returns `{ newTab() }`, which creates a second, independent `env.ts` instance on the same
    database and hub, for two-tab tests (R7, R14).
  - *As built*: the offline modules keep their state per module, so two consumers in one test
    already behave like two tabs through `channel.ts`'s local delivery. `sync.test.ts` gets a
    truly separate tab with `vi.resetModules()`. No `newTab()` or channel hub was needed.
- [X] T003 [P] Create `frontend/tests/fake-server.ts` with `createFakeServer({ accounts })`:
  an in-memory rustycloud API served by a mocked `fetch`.
  - **Endpoints**: `/healthz`, `/api/v1/me`, `GET`/`PUT` `/api/v1/content/…` (`If-Match`,
    `?conflict=fail`, `?conflict=keep_both`), `/api/v1/tree/…`, `DELETE /api/v1/session`.
  - **ETags**: change on every write, including same-length rewrites, like
    `<ino>-<len>-<ctime>`.
  - **Faults**: `down()` makes `fetch` reject, `gateway(502|503|504)`,
    `dropNextResponseAfterCommit()`, `cutNextBody()` (nothing stored),
    `quota(bytesLeft)`, `diskFull()`, `expireSession()`, `signInAs(user)`.
  - **Inspection**: `writes` (a log of committed writes per path), `file(path)` and
    `setFile(path, bytes)` for "changed elsewhere".
- [X] T004 [P] In `specs/006-text-file-editor/spec.md` **FR-026**, add the sentence "Amended by
  feature 007, FR-028: pending saves and offline copies may be kept in the browser's storage."

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Local storage, tab notices and connection state, which every story builds on.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

### Tests (write first, see them fail)

- [X] T005 [P] Write `frontend/tests/offline-store.test.ts`, foundational part:
  - **Schema**: `openDb()` creates `rustycloud-offline` v1 with exactly the stores and
    indexes of `data-model.md` "IndexedDB schema". A `versionchange` closes the connection
    and calls the reload hook.
  - **Account key**: `accountKey({ id: 1, username: "alice" })` is `"1:alice"`
    (`data-model.md` **Account key.accountKey**).
  - **Pending saves** (`putPendingSave`, `getPendingSave`, `listPendingSaves`):
    - the revision rule of `data-model.md` **Pending save.revision**: a write with base 0 and
      no record → revision 1; base 1 and stored 1 → 2; base 1 and stored 2 →
      `{ ok: false, reason: "local-conflict" }`, record unchanged;
    - the 5 MB refusal of **Pending save.text**: 5,000,001 encoded bytes are refused and
      nothing is stored;
    - `listPendingSaves("2:bob")` never returns alice's records.
  - **meta**: get and set `account`, `signOutPending` and `notice:<accountKey>`
    (`data-model.md` **meta records**).
  - **Wipe**: `wipeAccount("1:alice")` removes alice's `pending` and `copies` records, her
    `notice:` key and `account` (if it is alice), and leaves bob's records.
  - **Notices**: every write posts `{ type: "changed", accountKey, path }` on the channel
    (R7).
- [X] T006 [P] Write `frontend/tests/connection.test.ts` (R5, `data-model.md` **Connection
  state.value**):
  - a rejected `fetch` → `offline`;
  - `502`, `503`, `504` → `offline`;
  - `401`, `404`, `412` and `200` → `online`;
  - while `offline`, a `/healthz` probe every 10 s, only while visible; `200` → `online`,
    `503` stays `offline`;
  - immediate probes on the `online` event, on `visibilitychange` to visible, and on
    `focus`;
  - `navigator.onLine === false` skips the probe;
  - `api` requests from `frontend/src/api/client.ts` report their outcome to the connection
    module.

### Implementation

- [X] T007 [P] Create `frontend/src/offline/env.ts`: one object with the injectable browser
  parts:
  - `indexedDB`;
  - `createChannel(name)` (`BroadcastChannel`);
  - `locks` (`navigator.locks` or `null`);
  - `now()`;
  - `setTimer` / `clearTimer`;
  - `persistStorage()` (`navigator.storage?.persist`, or a no-op);
  - `isSecureContext`;
  - `reload()`.

  Production uses the real globals. Tests replace it through T002 (R14).
- [X] T008 Create `frontend/src/offline/db.ts` (R1): `openDb()` opens `rustycloud-offline`
  version 1.
  - In `onupgradeneeded`, it creates `meta`, `pending` (key `[accountKey, path]`, index
    `byAccount`) and `copies` (same key, indexes `byAccount` and `byAccountOpened` on
    `[accountKey, openedAt]`) (`data-model.md` "IndexedDB schema").
  - On `versionchange`, it closes and calls `env.reload()`.
  - It provides small promise helpers: `tx(stores, mode, fn)`, `get`, `put`, `del`,
    `getAllByIndex`.
  - No library. Keep it to about 80 lines.
- [X] T009 [P] Create `frontend/src/offline/channel.ts` (R7):
  - `notify(msg)` and `subscribe(fn)` on the channel `rustycloud-offline`;
  - message types: `changed {accountKey, path}`, `signed-out {accountKey}` and
    `account {accountKey}`;
  - a tab also delivers its own messages locally, so one code path updates the UI.
- [X] T010 Create `frontend/src/offline/store.ts` until T005 passes:
  - `accountKey(me)` (`data-model.md` **Account key.accountKey**);
  - `getMeta` / `setMeta` / `deleteMeta` (`data-model.md` **meta records**);
  - `putPendingSave(input, baseRevision)`:
    - checks the encoded size with 006 `encodeText` (`data-model.md` **Pending save.text**);
    - applies the revision rule in one readwrite transaction (`data-model.md` **Pending
      save.revision**);
    - sets `savedAt = env.now()` (**Pending save.savedAt**);
    - sets `status: "waiting"`, `reason: "offline"` (**Pending save.status**, **Pending
      save.reason**);
    - clears `conflict`, `latestEtag`, `copyName` and `nextAttemptAt` (**Pending
      save.conflict**, **Pending save.latestEtag**, **Pending save.copyName**, **Pending
      save.nextAttemptAt**);
    - stores `path`, `dir`, `name`, `meta` and `baseEtag` as given (**Pending save.path**,
      **Pending save.dir**, **Pending save.name**, **Pending save.meta**, **Pending
      save.baseEtag**);
  - `updatePendingSave(key, revision, patch)`: applies only if the stored revision matches,
    and otherwise reports the newer revision;
  - `getPendingSave`, `listPendingSaves(accountKey)` and `deletePendingSave(key, revision?)`;
  - `wipeAccount(accountKey)`;
  - a channel notice after every committed write.

  Never read or return records of another `accountKey` (**Pending save.accountKey**,
  FR-025).
- [X] T011 Create `frontend/src/offline/connection.ts` until T006 passes:
  - `connection.state`, `connection.subscribe(fn)` and `connection.report(outcome)`, where
    the outcome is `ok | network | gateway`;
  - the probe loop and the triggers of R5;
  - `connection.probeNow()`.

  It keeps one state per tab (`data-model.md` **Connection state.value**).
- [X] T012 In `frontend/src/api/client.ts`, report each `request()` outcome to
  `connection.report()`:
  - a `fetch` rejection → `network`;
  - a `502`, `503` or `504` → `gateway`;
  - anything else → `ok`.

  Export `reportFetchOutcome(resOrError)` for code that calls `fetch` directly (006
  `use-text-document.ts`, `sync.ts`). Keep 006's `holdUnauthorized` behavior unchanged.
- [X] T013 Create `frontend/src/offline/OfflineContext.tsx`: `<OfflineProvider>` (mounted in
  `frontend/src/main.tsx` inside `<AuthProvider>`) and these hooks:
  - `useConnection()`: `online | offline`;
  - `useOfflineAccount()`: the `accountKey` of `useAuth().me`, or `null`;
  - `usePendingSaves()`: the current account's records, kept live through `channel.ts`;
  - `usePendingSave(path)`: one record, or `null`.

**Checkpoint**: Local storage, tab notices and connection state work and are tested. User
stories can start.

---

## Phase 3: User Story 1 - Save while offline, upload later (Priority: P1) 🎯 MVP

**Goal**: A save that cannot reach the server is kept on the device and uploaded
automatically, exactly once, when the server answers again. This survives reloads and
restarts.

**Independent Test**: quickstart §3 (1.1–1.6). Open `notes.txt`, stop the server, save, quit
the browser. Start the server and open rustycloud: within 30 s the stored file holds exactly
the saved text, with no action from the person.

### Tests for User Story 1 (write first, see them fail) ⚠️

- [X] T014 [P] [US1] Write `frontend/tests/sync.test.ts`, upload part, against
  `createFakeServer()` (R6, R12, contract §4, `data-model.md` "Pending save state machine"):
  - **`200`**: the record is deleted, and the stored bytes equal `encodeText(text, meta)`.
  - **Network-level failure or `502`–`504`**: `waiting(offline)`, and the connection becomes
    `offline`.
  - **Lost response** (`dropNextResponseAfterCommit`): the next pass gets `412`, then a `GET`
    with identical bytes → success, and `writes` shows exactly one write.
  - **`cutNextBody`**: the stored file is unchanged and the record stays `waiting`.
  - **Rebase**: the record's revision advances while an upload is in flight. The record is
    kept, `baseEtag` = the new ETag, and the next pass uploads the newer text.
  - **`401`**: the pass stops, and every record of the account becomes `waiting(sign-in)`
    with no further requests.
  - **Backoff**:
    - `413` → `waiting(storage-limit)` with the server `message`;
    - `507` → `waiting(disk-full)`;
    - other errors → `waiting(error)`;
    - in each case `nextAttemptAt` follows 1, 2, 4, 8, 15, 15 … minutes, and no request is
      made before it (**Pending save.nextAttemptAt**, **Pending save.message**).
  - **Account check**: when `/me` returns another account, none of alice's records are sent.
  - **Conflicts are only marked here**:
    - `412` with different bytes → `conflict(changed)` with `latestEtag`;
    - `412` then `404` → `deleted`, or `folder-gone` when `/tree/{dir}` is `404` too
      (**Pending save.conflict**, **Pending save.latestEtag**).
  - **Two tabs** (`newTab()`): passes in both, with locks and with `withLocks: false`, give
    exactly one write per revision.
  - **SC-004**: 50 seeded random interruptions (drop, cut or down at a random step). Each
    file ends as the old version or the newest pending text, and each revision is applied
    at most once.
- [X] T015 [P] [US1] Write `frontend/tests/TextEditor.offline.test.tsx`, Story 1 part
  (spec Story 1 scenarios 1–7, FR-001–FR-008, contract §5 "Editor statuses"). Render `Files`
  with the editor open on `a-notes.txt`, using `createFakeServer()`:
  1. Server `down()`, type, Ctrl+S → status "Saved on this device". No unsaved-changes dot.
     The live region announces "Saved on this device". A pending record exists with
     `baseEtag` = the loaded ETag and revision 1.
  2. Server back, connection probe → the record is uploaded and the status shows "Saved".
  3. Unmount everything and render again (a reload) with the server still down → the record
     is still there.
  4. Reopen the file (server up, record waiting) → the editor shows the pending text and
     says it is not uploaded yet (`data-model.md` **Editor additions.source** = `pending`).
  5. Edit and save again while down → revision 2. After upload, only the second text is
     stored and `writes` has one entry.
  6. The server goes down in the middle of a save (`down()` after the request starts) → a
     pending save, and the stored file is unchanged.
  7. Online save → exactly 006 behavior, and IndexedDB `pending` stays empty.

  Plus:
  - **FR-005**: two tabs, both based on revision 0. Tab 1 saves offline, then tab 2 saves
    offline → tab 2 shows `local-conflict`, and tab 1's text stays stored (**Editor
    additions.baseRevision**).
  - **FR-007**: `putPendingSave` throws `QuotaExceededError` → 006's network save-error
    message, and the text stays in the editor.
  - **FR-008**: the one-time notice on the first pending save only (`data-model.md` **meta
    records.notice**), and `persistStorage` is called once.
  - A text over 5,000,000 encoded bytes is refused with the data-model message.
- [X] T016 [P] [US1] Write `frontend/tests/Files.offline.test.tsx`, Story 1 part (FR-003):
  - rows of files with a pending save show the cloud-up icon with the accessible label "Not
    uploaded yet", in `FileList` and `FileListNarrow`;
  - the icon disappears when the record is uploaded (via a channel notice).

### Implementation for User Story 1

- [X] T017 [US1] Create `frontend/src/offline/sync.ts`, upload half, until T014 passes:
  - **`runPass(accountKey)`**:
    - wraps itself in `env.locks.request("rustycloud-upload", { ifAvailable: true })` when
      locks exist (R7);
    - checks `/me` against the account key first;
    - uploads each `waiting` record whose `nextAttemptAt` has passed, with
      `PUT If-Match: baseEtag` and `encodeText` (R6 steps 1–4);
    - after a `412`, verifies by bytes;
    - on success, deletes or rebases the record in one transaction through
      `updatePendingSave` / `deletePendingSave`;
    - maps the response classes to `reason`, `message` and `conflict` (contract §4);
    - computes backoff (R12);
    - reports to `connection.report()`.
  - **`onUploaded(fn)`**: lets the editor and US4 react (for example by writing a copy).
- [X] T018 [US1] In `frontend/src/offline/OfflineContext.tsx`, schedule passes as R12
  describes:
  - at mount once signed in;
  - on each `offline` → `online` transition;
  - right after an offline save;
  - every 10 s while connected and any record is `waiting` for `offline` or `sign-in`;
  - at the earliest `nextAttemptAt` for backed-off records.

  Expose `runPassNow()`. No pass runs without a signed-in account.
- [X] T019 [US1] Extend `frontend/src/hooks/use-text-document.ts` until T015 scenarios 1–7,
  FR-005 and FR-007 pass (R13):
  - **Load**: read `usePendingSave(path)` first. If there is a record, the baseline is its
    text, with `source: "pending"`, `baseRevision` = its revision and `etag` = its
    `baseEtag`, and the state is `pending` (`data-model.md` **Editor additions.source**,
    **Editor additions.baseRevision**).
  - **Save, no record**: run 006's `PUT`. Only a network rejection or `502`–`504` falls back
    to `putPendingSave` with base 0 (`data-model.md` **Pending save.baseEtag** = `doc.etag`).
  - **Save, with a record or while offline**: write directly with `putPendingSave(…,
    baseRevision)`, then call `runPassNow()`.
  - **Responses from the store**: `local-conflict` → state `local-conflict`; quota error →
    006 `save-error: network`; too large → its message.
  - **Following the record**: when it is uploaded, go to `ready` ("Saved", new ETag and
    baseline). When it becomes a conflict, go to `pending-conflict`, which US2 renders.
  - Keep every 006 online path and test unchanged.
- [X] T020 [US1] Update `frontend/src/components/editor/TextEditor.tsx` (contract §5 "Editor
  statuses"):
  - the `pending` status (cloud-up icon, "Saved on this device", full text in `title` and
    the dialog description, plus the reason when it is not `offline`);
  - the live region text "Saved on this device";
  - the one-time FR-008 notice with *Got it*, which sets `notice:<accountKey>` and calls
    `env.persistStorage()` (R11, `data-model.md` **meta records.notice**).

  `pending` is not dirty, so *Close* never warns because of it.
- [X] T021 [US1] Add the `local-conflict` panel to
  `frontend/src/components/editor/EditorMessage.tsx` (contract §5):
  - the message "This file was saved in another tab after you opened it.";
  - *Save as copy* (only while online, using 006 `saveAsCopy`);
  - *Download* (the editor text, encoded like a save);
  - *Discard and reload*, which loads the other tab's pending text.
- [X] T022 [P] [US1] Add the pending marker to `frontend/src/components/FileList.tsx` and
  `frontend/src/components/FileListNarrow.tsx`: a cloud-up icon with `aria-label="Not uploaded
  yet"`, from `usePendingSaves()`, matched by `entry.path` (`data-model.md` **Pending
  save.path**). Make T016 pass.

**Checkpoint**: Story 1 works on its own. quickstart §3 passes, except 1.2's offline reopen,
which is Story 4.

---

## Phase 4: User Story 2 - Changes made elsewhere while offline (Priority: P2)

**Goal**: A pending save never overwrites a newer stored version. The person is told about
the conflict and chooses *Save as copy*, *Replace* or *Discard*, each safe to retry.

**Independent Test**: quickstart §4 (2.1–2.9). Device A saves `todo.md` offline. Device B
changes it. A comes online and does not upload, and each choice behaves as specified.

### Tests for User Story 2 (write first, see them fail) ⚠️

- [X] T023 [P] [US2] Extend `frontend/tests/sync.test.ts` with conflict resolution (R6,
  contract §4 and §5 "Conflict", FR-014–FR-016):
  - **`replace(key)`**: `PUT If-Match: latestEtag` → stored. If the file changed again
    first → a new `conflict(changed)` with the newer `latestEtag`, and the other text stays
    intact.
  - **`saveAsCopy(key)`**:
    - lists `/tree/{dir}`, picks the first free `name (n).ext`, stores it in `copyName` before
      sending (`data-model.md` **Pending save.copyName**), then sends
      `PUT …?conflict=fail`;
    - with `dropNextResponseAfterCommit`, the retry gets `409` with identical bytes → success
      with exactly one copy;
    - `409` with different bytes → the next name;
    - for `deleted`, the copy goes to the original folder;
    - for `folder-gone`, it is not offered.
  - **`discard(key)`**: deletes the record.
  - **`downloadPending(key)`**: produces a `Blob` equal to `encodeText(text, meta)`, named
    `name`.
  - A new offline save of a file in conflict → revision + 1, the conflict is cleared, and
    the record is `waiting`.
  - **Same text**: two devices with identical pending text → no conflict on either.
  - **SC-003**: 100 seeded random conflict cases (changed, deleted, folder gone, then a random
    choice). Neither text is ever lost unless *Replace* or *Discard* was chosen.
- [X] T024 [P] [US2] Extend `frontend/tests/TextEditor.offline.test.tsx` with the
  `pending-conflict` panel (contract §5 "Conflict"):
  - the exact meaning of the message for `changed`, `deleted` and `folder-gone`;
  - the offered actions per kind;
  - each action calls the sync engine, and the editor ends in the right state (*Save as
    copy* edits the copy, as in 006);
  - the live region announces "*name* needs your attention".
- [X] T025 [P] [US2] Write `frontend/tests/AppLayout.conflicts.test.tsx` (FR-016):
  - with conflicts at start, or after an account change, a non-modal toast says "*m* files
    need your attention" and names the files;
  - each name opens the editor on that file;
  - it reappears on every start until the conflicts are resolved;
  - there is no toast without conflicts.

### Implementation for User Story 2

- [X] T026 [US2] Add `replace`, `saveAsCopy`, `discard` and `downloadPending` to
  `frontend/src/offline/sync.ts` until T023 passes:
  - each runs under the same lock and the same verify-by-bytes rule as uploads (R6);
  - each updates the record through `updatePendingSave` (`data-model.md` **Pending
    save.latestEtag**, **Pending save.copyName**, **Pending save.conflict**);
  - `downloadPending` creates an object URL and clicks an `a[download]`, then revokes it.
- [X] T027 [US2] Render the `pending-conflict` panel in
  `frontend/src/components/editor/EditorMessage.tsx` and wire its actions in
  `frontend/src/components/editor/TextEditor.tsx` (contract §5 "Conflict"):
  - reuse 006's conflict panel layout, with the wording for an earlier save;
  - *Discard* confirms with the 006 `confirm-discard` pattern;
  - make T024 pass.
- [X] T028 [US2] Add the conflict toast to `frontend/src/components/AppLayout.tsx`, using
  `usePendingSaves()` filtered by `status === "conflict"`. It is shown at mount and on account
  changes, and links each file to `/files/<dir>?edit=<name>`. Make T025 pass.

**Checkpoint**: Stories 1 and 2 work. No pending save overwrites a newer version, and every
choice is retry-safe.

---

## Phase 5: User Story 3 - See and manage changes not yet uploaded (Priority: P2)

**Goal**: An indicator and a list show every pending save, with its reason and actions.
Signing out warns first and removes the account's data from the device, even offline.

**Independent Test**: quickstart §5 (3.1–3.8). Save two files offline. The indicator shows 2,
and the list shows both with time and reason. Download one, discard the other. Signing out
warns and names the rest, and afterwards IndexedDB holds nothing of the account.

### Tests for User Story 3 (write first, see them fail) ⚠️

- [X] T029 [P] [US3] Write `frontend/tests/PendingSheet.test.tsx` (contract §5 "Indicator"
  and "Pending list", FR-017–FR-019):
  - **Indicator**: every row of the indicator table (nothing; "*n* not uploaded";
    "Offline"; "Offline · *n* not uploaded"; the warning dot and its accessible name).
  - **List**: opening it shows one row per record, newest first, with name, folder, "Saved
    *relative time*" (`data-model.md` **Pending save.savedAt**) and the reason text for each
    `reason` and `conflict` value (**Pending save.reason**, **Pending save.conflict**).
  - **Row actions**:
    - *Open* navigates to the editor address;
    - *Download* calls `downloadPending`;
    - *Discard…* confirms with *Keep* focused by default;
    - conflict rows offer the US2 choices inline.
  - **Other**: *Sign in* opens `/login` in a new tab for `sign-in`, and *Try again now*
    calls `runPassNow()`.
  - **HTTPS note**: shown only when `env.isSecureContext` is `false`.
  - **Live region**: announces "*name* uploaded" and "*n* changes waiting".
  - **Focus**: returns to the indicator when the panel closes.
- [X] T030 [P] [US3] Write `frontend/tests/SignOut.offline.test.tsx` (FR-020, FR-027, R9):
  - with pending saves, *Sign out* opens the warning listing the names, with *Cancel*
    focused by default, and *Cancel* changes nothing;
  - *Sign out and remove changes* → `wipeAccount` runs and `DELETE /session` is sent;
  - afterwards IndexedDB holds no alice `pending` or `copies` records, `account` or `notice`
    (**SC-006**);
  - without pending saves there is no dialog, and the same wipe runs;
  - **Offline sign-out**: sets `signOutPending` (`data-model.md`
    **meta records.signOutPending**) and shows the "server session will end" message. At the next
    start, `DELETE /session` is sent before `/me`, and the person is treated as signed out
    until it succeeds;
  - a `signed-out` channel notice sends other tabs to the sign-in page. A dirty editor there
    gets 006's signed-out state instead of losing its text;
  - **SC-007**: alice's session expires and bob signs in → bob sees no indicator, no rows and
    no markers, and alice's records are untouched.

### Implementation for User Story 3

- [X] T031 [P] [US3] Create `frontend/src/components/offline/PendingIndicator.tsx`:
  - a `Button` showing the states of contract §5 "Indicator", from `useConnection()` and
    `usePendingSaves()`;
  - a spinner while a pass runs;
  - a warning dot when any record is in conflict;
  - targets of at least 44×44 px on narrow screens.
- [X] T032 [US3] Create `frontend/src/components/offline/PendingSheet.tsx` (a shadcn `Sheet`:
  side on wide screens, bottom on narrow ones) with the list, reasons, row actions, inline
  conflict choices, *Try again now* and the HTTPS note of contract §5 "Pending list".
  Relative times use `frontend/src/lib/format.ts`. Make T029 pass together with T031 and
  T034.
- [X] T033 [P] [US3] Create `frontend/src/components/offline/SignOutDialog.tsx`: an
  `AlertDialog` with the wording of contract §5 "Sign-out", the file names, *Cancel* (default
  focus) and *Sign out and remove changes*.
- [X] T034 [US3] Wire it into `frontend/src/components/AppLayout.tsx`:
  - `PendingIndicator` in the header after `SidebarTrigger`, opening `PendingSheet`;
  - one `aria-live="polite"` region for offline/online, upload and conflict announcements
    (contract §5 "Accessibility");
  - the US2 toast also gets a *Review* button that opens the sheet;
  - *Sign out* opens `SignOutDialog` when the account has pending saves.
- [X] T035 [US3] Rewrite `signOut` in `frontend/src/auth/AuthContext.tsx` (R9) until T030
  passes:
  - run `wipeAccount(accountKey)` and send a `signed-out` channel notice;
  - then send `DELETE /session`. On a network failure, set `signOutPending` (`data-model.md`
    **meta records.signOutPending**) and report it to the caller for the message;
  - at start, if `signOutPending` is set, send `DELETE /session` first, clear the flag on
    success, and stay `signed-out` until then;
  - subscribe to `signed-out` notices from other tabs.

**Checkpoint**: Stories 1–3 work. Everything pending is visible and manageable, and sign-out
leaves nothing behind.

---

## Phase 6: User Story 4 - Open and edit files while offline (Priority: P3)

**Goal**: With HTTPS or `localhost`, rustycloud opens with no connection and lists recently
opened text files, which can be edited into pending saves.

**Independent Test**: quickstart §6 (4.1–4.8). Open `a.txt` and `b.md` online. Go offline
and open rustycloud in a new tab: within 3 s it lists both. `a.txt` opens with the
offline-copy banner, and a save becomes a pending save.

### Tests for User Story 4 (write first, see them fail) ⚠️

- [X] T036 [P] [US4] Write `frontend/tests/sw-strategy.test.ts`:
  - one case per row of contract §2's `strategy()` table, including `/api/v1/content/…`
    download navigations → `pass`, cross-origin → `pass`, `POST` → `pass`, and
    `public/assets/pdfjs-*` → `pass`;
  - a source scan asserting `frontend/src/sw/sw.ts` calls no `cache.put`, writes to the
    cache only via `addAll` in `install`, and never stores a response from a `fetch` event
    (`data-model.md` **Shell cache.contents**, FR-028).
- [X] T037 [P] [US4] Write `frontend/tests/offline-shell-plugin.test.ts`. Run the plugin's
  `generateBundle` on a fake bundle, then check that:
  - the manifest has `index.html`, `theme-init.js`, the favicon, and every JS, CSS and font
    asset, including lazy chunks;
  - nothing matching `pdfjs` is included;
  - the version hash changes when any asset changes (`data-model.md` **Shell cache.name**);
  - the emitted `sw.js` contains no line starting with `import` or `export` (R2).
- [X] T038 [P] [US4] Extend `frontend/tests/offline-store.test.ts` with offline copies
  (`data-model.md` "Offline copy", R10):
  - `putOfflineCopy` stores `size` as the UTF-8 byte length (**Offline copy.size**) and
    `openedAt = env.now()` (**Offline copy.openedAt**);
  - writing a 51st copy deletes the least recently opened;
  - copies totalling more than 50,000,000 bytes are trimmed oldest first;
  - pending saves are never deleted by trimming;
  - a failing write resolves without throwing;
  - `listAvailableOffline(accountKey)` merges copies and pending saves without duplicates,
    sorted newest first.
- [X] T039 [P] [US4] Write `frontend/tests/AuthContext.offline.test.tsx` (R8, `data-model.md`
  **Auth status.status**):
  - each successful `/me` stores `account` (**meta records.account**);
  - `/me` rejected (`down()`) with a remembered account → `offline`, with `me` = that
    account;
  - without one → `signed-out`;
  - in `offline`, nothing that needs a session is requested (FR-029);
  - **Reconnect**: the same account → `signed-in`; another account → switch, with alice's
    records hidden; `401` → the normal redirect, but not while 006 `holdUnauthorized` is held;
  - `accountKey` uses `id:username`, so a server reset that reuses id 1 for "carol" shows
    nothing of alice's.
- [X] T040 [P] [US4] Extend `frontend/tests/Files.offline.test.tsx` with Story 4 (scenarios
  1–5, FR-022, FR-024, contract §5 "Files page while offline"):
  - **Offline start**: "You're offline" and "Available offline" with copies and pending
    saves;
  - choosing a row opens the editor at `/files/<dir>?edit=<name>`;
  - an unknown `?edit=` → "This file isn't available offline.";
  - **Listing already on screen**: with the connection going offline, folder navigation,
    upload, *New folder*, *New text file*, rename, move, delete and download are disabled
    with "You're offline";
  - Trash, Settings and Users show "Not available offline." with a link to Files;
  - the Login page offline with no remembered account shows "You're offline. Connect to sign
    in." with the form disabled.
- [X] T041 [P] [US4] Extend `frontend/tests/TextEditor.offline.test.tsx` with offline copies
  (FR-021, FR-023):
  - a copy is written after an online load, a save, an upload, a *Replace* and a *Discard and
    reload*, with `etag` = the version loaded or written (**Offline copy.etag**);
  - offline, the file opens from its copy with the banner "Offline copy from … It may be out
    of date." (**Editor additions.source** = `copy`);
  - saving it makes a pending save with `baseEtag` = the copy's `etag`;
  - online, the editor never reads the copy, even if it exists;
  - a file with no copy and no pending save → `unavailable: not-offline`.
- [X] T042 [P] [US4] Add a unit test to `crates/rustycloud/src/http/assets.rs` (`#[cfg(test)]`):
  `file_response("sw.js", …, false, &Method::GET)` gives `Content-Type: text/javascript` and
  `Cache-Control: no-cache`. Through `service()`, a build-root file response carries
  `SPA_CSP` (contract §2). If `frontend/dist` may be missing in the test build, exercise
  `file_response` and the header layer directly rather than relying on `Assets::get`.

### Implementation for User Story 4

- [X] T043 [US4] Add `putOfflineCopy`, `getOfflineCopy` and `listAvailableOffline` to
  `frontend/src/offline/store.ts`:
  - trimming happens in the same transaction (`data-model.md` **Offline copy.size**,
    **Offline copy.openedAt**; R10);
  - fields stored as given: `accountKey`, `path`, `dir`, `name`, `text`, `meta`, `etag`
    (**Offline copy.accountKey**, **Offline copy.path**, **Offline copy.dir**, **Offline copy.name**, **Offline copy.text**, **Offline copy.meta**, **Offline copy.etag**);
  - write errors are swallowed.

  Make T038 pass.
- [X] T044 [US4] In `frontend/src/hooks/use-text-document.ts`:
  - write the offline copy after an online load, a successful save, *Replace* and *Discard
    and reload*, and from `sync.onUploaded`;
  - while `useConnection()` is `offline`, load from the pending save, else the copy (`source:
    "copy"`, `fromCopy`), else go to `unavailable: not-offline`;
  - a save of a copy uses base revision 0 and `baseEtag` = the copy's `etag`.

  Render the banner in `frontend/src/components/editor/TextEditor.tsx` and the `not-offline`
  message in `EditorMessage.tsx`. Make T041 pass.
- [X] T045 [US4] Extend `frontend/src/auth/AuthContext.tsx` with the `offline` status (R8):
  - store `account` on every successful `/me` and `setMe`;
  - on a network-level `/me` failure, use the remembered account, or go `signed-out`;
  - on reconnect (subscribe to `connection`), call `/me` again with the rules of T039;
  - expose `status === "offline"`.

  Make T039 pass.
- [X] T046 [US4] In `frontend/src/App.tsx`:
  - `RequireAuth` lets `offline` through;
  - add an `OnlineOnly` wrapper that renders "Not available offline." with a link to Files
    for `/trash`, `/settings` and `/admin` while offline.
- [X] T047 [US4] Create `frontend/src/components/offline/OfflineFiles.tsx` (the "You're
  offline / Available offline" list from `listAvailableOffline`). In
  `frontend/src/pages/Files.tsx`:
  - show it when offline and no listing is loaded (or loading a folder failed with a network
    error);
  - otherwise keep the listing and disable the actions of contract §5 with the reason "You're
    offline" (tooltips on wide screens, inline text on narrow ones);
  - while offline, resolve `?edit=<name>` against the local records for
    `<folder>/<name>`, never as a server path (006 data-model "Editor route.edit").

  Make T040 pass, together with T048.
- [X] T048 [P] [US4] In `frontend/src/pages/Login.tsx`: when the connection is `offline`,
  show "You're offline. Connect to sign in." and disable the form.
- [X] T049 [P] [US4] Create `frontend/src/sw/strategy.ts`:
  `strategy(request, { origin, precache })` returns `"pass" | "cache-first" |
  "network-first"`, exactly as in contract §2's table (R3). Make T036's table part pass.
- [X] T050 [US4] Create `frontend/src/sw/sw.ts`:
  - **Typing**: `/// <reference lib="webworker" />`. Add `frontend/tsconfig.sw.json` (lib
    `ES2022`, `WebWorker`; includes `src/sw/sw.ts` and `src/sw/strategy.ts`), referenced from
    `frontend/tsconfig.json`, and exclude `src/sw/sw.ts` from `frontend/tsconfig.app.json`.
  - **Manifest**: reads `self.__SHELL__` (`{ version, files }`).
  - **`install`**: `caches.open("rustycloud-shell-" + version)`, then `addAll(files)`, then
    `skipWaiting()` (`data-model.md` **Shell cache.filled**).
  - **`activate`**: delete other `rustycloud-shell-*` caches, then `clients.claim()`
    (**Shell cache.removed**).
  - **`fetch`**: `strategy()`:
    - `cache-first`: `caches.match`, then `fetch`;
    - `network-first`: race `fetch` against a 2.5 s timer, falling back to the cached
      `/index.html`;
    - `pass`: return without `respondWith`.
  - No runtime cache writes. Make T036's source scan pass.
- [X] T051 [US4] Create `frontend/scripts/vite-plugin-offline-shell.ts` and register it in
  `frontend/vite.config.ts` (add `scripts/*.ts` to `frontend/tsconfig.node.json`):
  - `buildStart`: emit `src/sw/sw.ts` as a chunk with `fileName: "sw.js"`;
  - `generateBundle`: collect the bundle's JS, CSS and font file names, `index.html`,
    `theme-init.js` and the favicon, and drop anything matching `pdfjs`;
  - compute a version hash over the collected names;
  - replace the `self.__SHELL__` placeholder in `sw.js` (`data-model.md` **Shell
    cache.contents**);
  - fail the build if `sw.js` would contain an `import` or `export` statement (R2).

  Make T037 pass.
- [X] T052 [US4] Create `frontend/src/sw/register.ts`: `registerShellWorker()` registers
  `/sw.js` with scope `/` after `load`, only if `"serviceWorker" in navigator &&
  env.isSecureContext && import.meta.env.PROD` (R4), and logs nothing. Call it from
  `frontend/src/main.tsx`.
- [X] T053 [US4] Build and check, as in quickstart §2 "Build checks":
  - run `cd frontend && npm run build`;
  - `frontend/dist/sw.js` exists, has no `import` or `export`, and does not mention `pdfjs`;
  - `cargo run -- serve` serves it with `text/javascript`, `no-cache` and the SPA CSP;
  - quickstart §6 rows 4.1, 4.7 and 4.8 work on `http://localhost:8080` in Chrome and
    Firefox.

**Checkpoint**: All four stories work. Offline launch works on HTTPS and `localhost`, and
plain HTTP falls back to Stories 1–3 with the note.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Accessibility, documentation, gates, measurements and manual validation.

- [X] T054 [P] Extend `frontend/tests/contrast.test.ts`: the indicator (all states), the
  warning dot, the offline-copy banner, the pending status text and the `OfflineFiles` list
  meet feature 003's contrast in light and dark (FR-031, contract §5 "Accessibility").
- [X] T055 [P] In `docs/install.md`, in the HTTPS section, add: "Offline use: rustycloud can
  open and edit recently used text files without a connection only when it is reached over
  HTTPS (or on `localhost`). Over plain HTTP, saves made while the server is unreachable are
  still kept and uploaded later while a rustycloud tab is open." (R4)
- [ ] T056 Keyboard and screen-reader pass (quickstart §8) on desktop Chrome with Orca or
  NVDA, and on iOS VoiceOver. Fix any gaps in the components of T020, T027 and T031–T034, and
  T047.
- [X] T057 Run all gates (quickstart §2):
  - `cd frontend && npm run lint && npm test`;
  - `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`;
  - `cargo deny check advisories`;
  - `cd frontend && npm audit --omit=dev`;
  - `nix build .#rustycloud`.

  Fix failures at their source.
- [X] T058 Measure and record under a new "Measured after implementation" heading in
  `specs/007-offline-edits/plan.md` (quickstart §9):
  - the entry-chunk size against `main`;
  - the size of `sw.js`;
  - the precache total;
  - `nix build .#rustycloud` binary size;
  - the time from going online to the indicator clearing for 10 pending 1 MB files (SC-002);
  - the time to the offline interface (SC-009).
- [ ] T059 Run the manual validation of quickstart §3–§7 on desktop Chrome, Firefox and Safari,
  iOS Safari over HTTPS and Android Chrome over HTTPS, and over plain HTTP (LAN IP). Record
  the results per row, including the SC-001 and SC-005 runs and any accepted gaps (for
  example Safari's storage eviction, R11), in `specs/007-offline-edits/validation.md`.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies. T001 must finish before any test that imports
  `fake-indexeddb` runs.
- **Foundational (Phase 2)**: depends on Setup. It blocks all stories.
- **US1 (Phase 3)**: depends on Foundational.
- **US2 (Phase 4)**: depends on US1. It extends `sync.ts` and the editor's pending states.
- **US3 (Phase 5)**: depends on US1. Its conflict rows and the *Review* button need US2, and
  can be left out if US3 ships before US2.
- **US4 (Phase 6)**:
  - its service worker and plugin tasks (T036, T037, T042, T049–T053) depend only on
    Foundational;
  - its editor and Files tasks (T041, T044, T047) depend on US1, because saving an offline
    copy creates a pending save.
- **Polish (Phase 7)**: depends on all stories that ship.

### Within Each User Story

- Tests are written first and seen failing (Principle V).
- `store.ts` → `sync.ts` → `OfflineContext.tsx` → hooks → components → pages.
- Each checkpoint is validated against its quickstart section before moving on.

### Shared files (same-file tasks are sequential)

| File | Tasks, in order |
|---|---|
| `frontend/src/offline/store.ts` | T010 → T043 |
| `frontend/src/offline/sync.ts` | T017 → T026 |
| `frontend/src/hooks/use-text-document.ts` | T019 → T044 |
| `frontend/src/components/editor/TextEditor.tsx` | T020 → T027 → T044 |
| `frontend/src/components/editor/EditorMessage.tsx` | T021 → T027 → T044 |
| `frontend/src/components/AppLayout.tsx` | T028 → T034 |
| `frontend/src/auth/AuthContext.tsx` | T035 → T045 |
| `frontend/tests/sync.test.ts` | T014 → T023 |
| `frontend/tests/TextEditor.offline.test.tsx` | T015 → T024 → T041 |
| `frontend/tests/Files.offline.test.tsx` | T016 → T040 |
| `frontend/tests/offline-store.test.ts` | T005 → T038 |

### Parallel Opportunities

- Setup: T002, T003 and T004 together, after T001.
- Foundational: the tests T005 and T006 together. Then T007 and T009 together. T008 → T010.
  T011 → T012. Then T013.
- US1: the tests T014, T015 and T016 together. T022 alongside T017–T021.
- US2: the tests T023, T024 and T025 together.
- US3: the tests T029 and T030 together. T031 and T033 together.
- US4: all tests T036–T042 together. T048, T049 and T051 alongside the store and auth work.
  The service-worker track (T049 → T050 → T051 → T052 → T053) can run in parallel with US1–US3
  once Foundational is done.
- Polish: T054 and T055 together.

---

## Parallel Example: User Story 1

```bash
# Tests first, in parallel:
Task: "T014 sync.test.ts upload part in frontend/tests/sync.test.ts"
Task: "T015 TextEditor.offline.test.tsx Story 1 part in frontend/tests/TextEditor.offline.test.tsx"
Task: "T016 Files.offline.test.tsx Story 1 part in frontend/tests/Files.offline.test.tsx"

# Then the engine and the file-list marker in parallel:
Task: "T017 upload half of frontend/src/offline/sync.ts"
Task: "T022 pending marker in frontend/src/components/FileList.tsx and FileListNarrow.tsx"
```

## Parallel Example: User Story 4

```bash
# All tests in parallel:
Task: "T036 frontend/tests/sw-strategy.test.ts"
Task: "T037 frontend/tests/offline-shell-plugin.test.ts"
Task: "T038 offline copies in frontend/tests/offline-store.test.ts"
Task: "T039 frontend/tests/AuthContext.offline.test.tsx"
Task: "T042 sw.js headers unit test in crates/rustycloud/src/http/assets.rs"

# Service-worker track in parallel with the app-side track:
Task: "T049 frontend/src/sw/strategy.ts"         # then T050, T051, T052
Task: "T043 offline copies in frontend/src/offline/store.ts"   # then T044, T045, T046, T047
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1: Setup.
2. Phase 2: Foundational.
3. Phase 3: US1. Saves made while the server is unreachable are kept and uploaded later.
   Conflicts are detected and never overwritten, but are only shown as an editor
   `pending-conflict` state with no choices until US2.
4. **Stop and validate** quickstart §3. This already removes the main way edits are lost
   today.

### Incremental Delivery

1. Setup + Foundational.
2. US1, then validate §3 (MVP).
3. US2: conflict choices, then validate §4. Do not release US1 to others without US2, because
   conflicts would otherwise wait with no way out.
4. US3: indicator, list and safe sign-out, then validate §5.
5. US4: offline launch, then validate §6. The service-worker track can be built early in
   parallel.
6. Polish, then the full quickstart and `validation.md`.

---

## Notes

- Tasks marked [P] touch different files and do not depend on incomplete tasks.
- Spec 006's online save path and its tests must keep passing unchanged after every task.
- Never put file text into `localStorage`, `sessionStorage`, Cache Storage or logs (contract §3).
  Review each change touching `src/offline/` or `src/sw/` against that rule.
- Commit after each task or logical group, with Conventional Commit messages.
