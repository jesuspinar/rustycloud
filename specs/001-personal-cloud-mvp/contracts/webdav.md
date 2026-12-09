# Contract: WebDAV interface

Implements FR-010, FR-011, FR-012 and Story 2. It is served by `dav-server` 0.12 with a
rustycloud filesystem (research R1).

## Endpoint and authentication

| Item | Value |
|---|---|
| Base URL | `<public_url>/dav/` (the root is the signed-in user's `files/` folder) |
| Auth | HTTP Basic: `username` + **app password** (FR-011). The main account password is rejected. |
| Challenge | `401` + `WWW-Authenticate: Basic realm="rustycloud", charset="UTF-8"` |
| Throttling | Valid app passwords always succeed. Failed attempts are counted per client IP in a WebDAV-only limiter (research R7). After 10 in 15 minutes, further failures get `429` + `Retry-After`. They never block web sign-in or the user's other devices. |
| Disabled user | `401` (same as wrong credentials) |

Example client URLs: `davs://cloud.example.com/dav/` (GNOME/KDE), `https://cloud.example.com/dav/`
(Windows "Map network drive", macOS "Connect to Server", rclone `webdav` remote with
`vendor = other`).

## Supported methods

| Method | Behavior |
|---|---|
| `OPTIONS` | `DAV: 1, 2`. Lists the allowed methods. |
| `PROPFIND` | `Depth: 0` or `1`. `Depth: infinity` → `403` (`propfind-finite-depth`). Live properties: `resourcetype`, `getcontentlength`, `getlastmodified`, `getetag`, `getcontenttype`, `creationdate`, `displayname`, `supportedlock`, `lockdiscovery`, `quota-used-bytes`, `quota-available-bytes` (RFC 4331). |
| `GET` / `HEAD` | File content with `ETag`, `Last-Modified`, single `Range`. Responses add `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`. Collections → `405` (no HTML autoindex). |
| `PUT` | Streams to `uploads/<uuid>.part`, then atomically renames on completion. Honors `If-Match`, `If-None-Match: *` and the `If:` header (`412` on mismatch, FR-012). `If-Match` and `If-None-Match: *` are checked again at commit, so two concurrent PUTs with the same `If-Match` cannot both land (data-model.md "Committing a write", research R1.8). `X-OC-Mtime` sets the mtime before the commit. The response `ETag` is the committed version's. Partial updates (`Content-Range`, `X-Update-Range`) → `501`. Over quota → `507` (only the size difference counts when overwriting). Parent missing → `409`. Overwriting replaces the content, which is not kept (data-model.md "Replacing an existing item"). |
| `MKCOL` | Creates a folder. Exists → `405`. Parent missing → `409`. |
| `DELETE` | **Handled by rustycloud, not dav-server** (research R1.3): checks locks on the target and its descendants (`423 Locked` unless the `If:` header carries the token), then moves the whole item to trash in one rename. `204`. |
| `COPY` | `Depth: 0`/`infinity`, `Overwrite: T/F` (`412` when `F` and destination exists). Quota checked per file (`507`). A replaced destination goes to trash first. |
| `MOVE` | Single atomic rename. `Overwrite` semantics as COPY. A replaced destination goes to trash first. |
| `PROPPATCH` | Win32 timestamp properties (`Win32LastModifiedTime`, ...) are applied to the file's mtime. Other (dead) properties → `403` per property (not stored in v1). |
| `LOCK` / `UNLOCK` | In-memory lock manager (`MemLs`). Exclusive and shared write locks, timeouts honored, lost on restart. |

## Guarantees

- **Isolation**: a user can only reach paths under their own `files/` (cap-std confinement,
  research R3). Requests for paths outside, including via `..` or escaping symlinks, → `403` and
  a `security.path_rejected` log event (SC-009).
- **Atomic writes**: a client never observes a partially written file under its final name.
- **ETags**: `<ino>-<len>-<ctime ns>` (data-model.md Entry.etag), the same value the web API
  reports. Every write through rustycloud changes it (new inode), and so does any edit made
  directly on disk (ctime). A client cannot reproduce an old ETag, for example with
  `X-OC-Mtime`, because it cannot set ctime.
- **Deletes are recoverable** for 30 days (FR-007). Clients cannot list the trash
  over WebDAV; it is managed in the web UI.

## Conformance

`litmus` 0.17 suites `basic`, `copymove` and `http` must pass 100%. `locks` must pass 100% except
`owner_modify`, which sets a dead property on a locked resource. In `props`, only dead-property
tests may fail. Dead properties are not stored in v1 (research R1.6): `PROPPATCH` answers `207` with
`403` for each one. `scripts/litmus.sh` runs the suites and enforces this. See quickstart.md §4.
