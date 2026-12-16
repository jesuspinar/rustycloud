# Data Model: Offline Editing for Text Files

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Nothing is added to the server, its database or the account export. Every entity here lives
in the person's browser:
- in IndexedDB (`rustycloud-offline`, schema version 1, research R1);
- in the service worker's shell cache, which holds no user data (research R3);
- or in page state.

Stored files stay ordinary files on disk (Principle III).

## Account key

| Field | Type | Rule |
|---|---|---|
| `accountKey` | string | `"<me.id>:<me.username>"` (research R8). It prefixes every record key, and every read filters by the signed-in or remembered account. A record with another key is never shown, opened or uploaded (FR-025) |

## IndexedDB schema (`rustycloud-offline`, v1)

| Store | Key | Indexes | Holds |
|---|---|---|---|
| `meta` | string | – | `account`, `signOutPending`, `notice:<accountKey>` |
| `pending` | `[accountKey, path]` | `byAccount` on `accountKey` | Pending saves |
| `copies` | `[accountKey, path]` | `byAccount` on `accountKey`; `byAccountOpened` on `[accountKey, openedAt]` | Offline copies |

Later schema versions upgrade in `onupgradeneeded`, so an upgrade never needs a manual step
(Principle II). A database newer than the page (an older tab after an upgrade) is closed on
`versionchange`, and that tab reloads.

## `meta` records

| Key | Value | Written | Removed |
|---|---|---|---|
| `account` | `{ id, username, role }`, no secrets | each successful `GET /me` | sign-out (R9), or overwritten by the next account |
| `signOutPending` | `true` | sign-out while the server was unreachable | after `DELETE /session` succeeds at a later start |
| `notice:<accountKey>` | `true` | when the FR-008 notice is shown | sign-out of that account |

## Pending save

| Field | Type | Meaning / rule |
|---|---|---|
| `accountKey` | string | Owner (FR-025) |
| `path` | string | Full path in the person's storage, as the API gives it (`entry.path`). The address's `?edit=` name is never used as a path |
| `dir`, `name` | string | Folder and file name, for the list and for *Save as copy* |
| `text` | string | The saved text with `\n` line endings, at most 5,000,000 bytes once encoded |
| `meta` | `TextMeta` | `bom` and `lineEnding` from spec 006's codec. Applied by `encodeText` at upload (FR-010) |
| `baseEtag` | string | The quoted ETag of the stored version the text is based on (conflict check, FR-014) |
| `revision` | integer ≥ 1 | +1 on each offline save of this file (FR-005, research R7) |
| `savedAt` | ms timestamp | Shown in the list (FR-018) |
| `status` | see the state machine | |
| `reason` | `offline` \| `sign-in` \| `storage-limit` \| `disk-full` \| `error` \| `null` | Why it is waiting (FR-018) |
| `message` | string \| null | The server's message for `storage-limit` and `error` |
| `conflict` | `changed` \| `deleted` \| `folder-gone` \| `null` | Set when `status = conflict` |
| `latestEtag` | string \| null | The newer stored version found by the check. *Replace* overwrites only that version |
| `copyName` | string \| null | The name chosen for *Save as copy* before sending, so a retry finds its own copy (research R6) |
| `nextAttemptAt` | ms timestamp \| null | Backoff for `storage-limit`, `disk-full` and `error` (research R12) |
| `attempts` | integer ≥ 0 | Consecutive backed-off attempts. It picks the next delay (1, 2, 4, 8, then 15 minutes) and is reset to 0 by a new save or an upload |

**Validation**:
- Writing a pending save whose encoded size is over 5,000,000 bytes is refused with
  "This file is now larger than 5 MB and can't be kept on this device. Keep the page open and
  save again when you're back online." Nothing is stored.
- A write of `revision` *n* + 1 succeeds only if the stored record has `revision` *n*, or if
  there is no record and the editor's base is the server version (`baseRevision = 0`).
  Otherwise the editor gets `local-conflict` (research R7).

**Lifecycle (FR-012, FR-020, FR-026)**: removed when uploaded (and its revision is still
current), discarded by the person, or removed at sign-out. It is never removed by time,
trimming or quota handling.

### Pending save state machine

```text
                 offline save / network-class failure on save
                                 │
                                 ▼
          ┌──────────────── waiting(reason) ◄─────────────────────────────┐
          │   pass starts (R12, nextAttemptAt passed)                      │
          │                       ▼                                         │
          │                  uploading ── network / 502-504 ──► waiting(offline)
          │                       │      401 ──────────────► waiting(sign-in)   (pass stops)
          │                       │      413 quota ────────► waiting(storage-limit) + backoff
          │                       │      507 ──────────────► waiting(disk-full)     + backoff
          │                       │      other ────────────► waiting(error)         + backoff
          │                       │
          │      200 ─────────────┼─────────────────────────────► uploaded ⇒ record deleted
          │                       │                                (or rebased: newer revision
          │      412 ─► verifying ┼── same bytes stored ─────────►  keeps waiting, baseEtag = new)
          │                       └── different / missing ──► conflict(changed | deleted | folder-gone)
          │                                                     │
          │      Replace (If-Match: latestEtag) ──► uploading ◄─┤
          │      Save as copy (copyName, conflict=fail) ────────┤──► copied ⇒ record deleted
          │      Download ──► (stays in conflict)               │
          └──── new offline save of the same file ──────────────┤   (conflict cleared,
                                                                 │    revision + 1, waiting)
                 Discard (confirmed) ──► record deleted ◄───────┘   (allowed from any state)
```

`uploading` and `verifying` are not stored. They exist only in the running pass. A tab that
reloads mid-pass leaves the record `waiting`, and the next pass repeats safely (research R6).

## Offline copy

| Field | Type | Meaning / rule |
|---|---|---|
| `accountKey`, `path`, `dir`, `name` | string | As for a pending save |
| `text` | string | The text as last loaded from or saved to the server, `\n` line endings |
| `meta` | `TextMeta` | As loaded |
| `etag` | string | The stored version the text came from. A pending save made from this copy gets it as `baseEtag` (FR-023) |
| `size` | integer | UTF-8 byte length of the encoded text, for the 50 MB limit |
| `openedAt` | ms timestamp | Last time it was loaded in the editor. Drives trimming and the offline list order |

**Rules (FR-021, FR-027, research R10)**:
- Written after each successful online load in the editor, and after each successful save,
  upload, *Replace* or *Discard and reload*.
- In the same transaction, the account's least recently opened copies are deleted until at
  most 50 remain and their total `size` is ≤ 50,000,000.
- A failed write is ignored.
- Removed at sign-out, with no prompt.
- Never uploaded unless the person saves it, which makes a pending save.
- Online, the editor never reads it.

## Connection state (page)

| Value | Becomes it when | Effect |
|---|---|---|
| `online` | any non-gateway response from the server, or `GET /healthz` → `200` | Normal UI. A pass starts if records are waiting |
| `offline` | a `fetch` to the server rejects, or the response is `502`, `503` or `504` | Offline banner. Actions that need the server are disabled with "You're offline" (FR-024). Probes run every 10 s while visible (research R5) |

Shared by all components through `OfflineProvider`. Each tab detects it on its own.

## Auth status (page, extends spec 001)

`loading | signed-in | signed-out | setup | offline`. `offline` (research R8) has `me` = the
remembered `account`, and only reads local records. With `signOutPending`, the start sequence
first tries `DELETE /session` and treats the person as signed out until it succeeds.

## Editor additions (extends spec 006 "Loaded document" and "Editor state")

| Field | Type | Meaning |
|---|---|---|
| `source` | `server` \| `pending` \| `copy` | Where the text came from (research R13) |
| `baseRevision` | integer | `0` for server text. Otherwise the pending revision the text is based on |

New editor states, next to spec 006's:

| State | Shown as (contract §5) | Leaves to |
|---|---|---|
| `pending` | "Saved on this device. Will upload when online." plus the reason if it is not `offline` | `ready` ("Saved") when the record is uploaded; `pending-conflict`; `pending` again on another save |
| `pending-conflict` | Spec 006 conflict panel, worded for an earlier save (contract §5) | Via the sync engine's *Replace*, *Save as copy*, *Download* or *Discard* |
| `local-conflict` | "This file was saved in another tab after you opened it." | *Save as copy* (when online) or *Download*; *Discard and reload* shows the other tab's pending text |
| `unavailable: not-offline` | "This file isn't available offline." | *Close* |

`dirty`, `confirm-discard`, the unsaved-changes guard and the spec 006 online states are
unchanged. A pending save is not dirty: the text is kept, so closing needs no warning.

## Shell cache (service worker)

| Item | Rule |
|---|---|
| Cache name | `rustycloud-shell-<build hash>` |
| Contents | Exactly the precache list from the build (research R2): `index.html`, `theme-init.js`, favicon, JS, CSS, fonts. Never API responses or file content |
| Filled | At `install`, all or nothing (a failed fetch fails the install, and the old worker stays) |
| Removed | Older `rustycloud-shell-*` caches at `activate` |
