# Contract: Public Links

What [openapi-shares.yaml](./openapi-shares.yaml) cannot express: addresses, headers,
cookies, throttling, logging, configuration, and the wording and behavior of the share page
and owner UI. Decisions are in [research.md](../research.md).

## §1 Addresses

| Address | Served by | Notes |
|---|---|---|
| `/s/<token>` | SPA `index.html` | Share page for the shared item. |
| `/s/<token>/<seg>/<seg>…` | SPA | A subfolder of a folder link. Each segment is percent-encoded like `/files/…`. |
| `…?view=<name>` | SPA | Viewer for a viewable file in the shown folder (spec 004 rules). |
| `/api/v1/public/s/<token>…` | public API | See openapi-shares.yaml. |

- `<token>` matches `^[A-Za-z0-9_-]{43}$`. Anything else gets the "not available" page and
  `404 link_unavailable` without a database lookup (still counted by the throttle).
- Owner-side additions: `/shared` (*Shared links* page). `/api/v1/shares…` is session-only.
- The `cli-and-config.md` "HTTP surface" table gains the row
  `GET /s/* | public | SPA index.html for share pages, with X-Robots-Tag (§2)`.

## §2 Headers

| Response | Headers added by this feature |
|---|---|
| SPA for `/s/*` | `X-Robots-Tag: noindex, nofollow, noarchive`. The existing SPA headers already include `Referrer-Policy: no-referrer`, CSP and `X-Frame-Options: DENY`. |
| Every `/api/v1/public/*` response, including errors | `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store` |
| Public file content and archives | The owner download headers too: `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `ETag`, `Accept-Ranges: bytes` (files) |
| `index.html` (all routes) | `<meta name="referrer" content="no-referrer">` in the document |

`link_unavailable` responses are byte-identical whatever the reason (FR-012), apart from
`Date` and `x-request-id`.

## §3 Unlock cookie

- Name `rc_share`. Value: 256 random bits, base64url.
- `Path=/api/v1/public/s/<token>` (no trailing slash, so the link's own info address matches; a
  cookie path only matches when the next character is `/`, so other links never get it);
  `HttpOnly; SameSite=Strict`, plus `Secure` under the
  session cookie's rule (001 research R6).
- No `Max-Age` or `Expires`: it ends when the browser closes. The server refuses it after
  24 h, and as soon as the link's password changes or is removed (FR-019).
- Only password-protected links set it. A request whose cookie is missing, unknown, expired
  or for another link gets `401 link_locked`.

## §4 Throttling

- Limiter `share`: 10 failures per client IP, then one more per 90 s (as sign-in, 001 R7).
  Client IP follows `trusted_proxies` as for sign-in.
- Failures: a malformed token, an unknown or inactive link, and a wrong password.
- While blocked, every `/api/v1/public/*` request from that IP gets `429 rate_limited` with
  `Retry-After`, before any lookup.
- Logged at `warn`: `share access refused ip=… reason=unknown|inactive|wrong_password`. The
  log line never includes the token.

## §5 Logging

- The request span's `path` passes through `redact_path`: `/s/<token>…` → `/s/[link]…` and
  `/api/v1/public/s/<token>…` → `/api/v1/public/s/[link]…`.
- Owner events at `info`: `share created id=<id> user=<id> kind=<kind> upload=<bool>
  password=<bool>`, `share changed id=…`, `share revoked id=…`. Lifecycle events: `share
  removed id=… reason=trashed|account_deleted`, `share unavailable id=… reason=missing|kind`.
- Never logged: tokens, URLs containing them, unlock values, link passwords, password hashes,
  file contents.
- `docs/install.md` and `docs/examples/Caddyfile`: reverse-proxy access logs contain request
  paths, so `/s/` secrets end up there. The Caddy example shows how to leave them out.

## §6 Configuration

```toml
[sharing]
public_links = true   # default; RUSTYCLOUD_SHARING__PUBLIC_LINKS
```

`docs/examples/rustycloud.toml` and `cli-and-config.md` gain this section. Changing it needs
a restart, like every other setting.

## §7 Share page (visitor)

All states follow the visitor's light or dark setting (spec 003) and work at 360 px wide
(spec 002). There is no sidebar, no account menu, and nothing that reveals the owner.

| State | What the page shows |
|---|---|
| Loading | Skeleton. |
| Unavailable (`404 link_unavailable`, or malformed token) | Heading **"This link is not available"**. Text: "It may have expired or been turned off by the person who shared it." No other detail. |
| Rate limited (`429`) | "Too many attempts. Try again in N minutes." |
| Locked (`401 link_locked`) | Heading **"This link is protected"**. Password field (label "Password"), button **Open**. After a wrong password: "That password is not right." The item's name and kind are not shown. |
| File link | Name, size, modified date, **Download** button. Viewable files (spec 004) open in the viewer inline, with the viewer's own download. |
| Folder link | Breadcrumb starting at the shared folder's name. List with name, size and modified, sortable, virtualized. **Download all** (ZIP of the shown folder). Each file row has Download. Viewable files open in the viewer with Previous/Next across the folder. |
| Folder link with uploads | Everything above, plus an **Upload** button (files and folders) and drag-and-drop onto the list. The upload queue shows progress. When a name was taken: "Saved as *name (1).ext* because *name.ext* already exists." When there is no room: "This folder has no room left." No delete, rename or move actions exist. |

- The document title is `<item name> – rustycloud`. While locked or unavailable it is
  `rustycloud`.
- The page never calls `/api/v1/me` and never redirects to `/login`.
- Keyboard: every action is reachable with Tab and Enter or Space. Focus rings and contrast as
  in spec 003 (SC-011).

## §8 Owner UI

**Share dialog** (from *Share link* in the item's actions menu or context menu; hidden when
`Me.public_links` is false):

- Title: "Share *name*". If the item has no links: text "Anyone with a link can open this
  [file|folder] without signing in." and button **Create link**.
- Each link row shows:
  - the address, read-only and selectable, with a **Copy** button (shows "Copied"; works on
    HTTP via a `document.execCommand` fallback);
  - the state badge;
  - "Expires *date*" or "No expiry";
  - "Password" if set;
  - "Uploads allowed" if on;
  - **Edit** (expands the settings) and **Revoke**.
- **Settings**:
  - *Expiry date*: date input with **Clear**. Days before today are refused: "Pick today
    or a later date."
  - *Password*: "Set password" or "Change password" field, with **Remove password**. Rules
    as for account passwords. The current password is never shown.
  - *Allow uploads* (folders only): a switch. Turning it on asks first (AlertDialog):
    "Anyone with this link will be able to add files to *name*. Added files count toward
    your storage[ limit of N]. Without a limit, they can use up the server's free disk
    space." Buttons **Allow uploads** and **Cancel**.
- **Create another link** adds a new row (FR-002).
- **Revoke** asks first: "Revoke this link? Anyone using it will lose access right away."

**Shared links page** (`/shared`, sidebar entry "Shared links" between Files and Trash):

- Table, or cards when narrow: item name and location, created, last opened ("Never"),
  state (Active / Expired / Item unavailable), limits (expiry, password, uploads), and
  actions **Copy link**, **Go to item**, **Edit**, **Revoke**.
- Empty state: "You haven't shared anything yet."
- If `sharing_enabled` is false, a banner reads: "Public links are turned off on this server.
  Existing links don't work until the administrator turns them back on." The list stays, so
  links can be revoked.

**File list**: a link icon with the label "Shared" next to the name of entries with
`shared: true`, in both the wide and the narrow list.

**Delete confirmation**: when the selection contains active links (on the items or inside
them), add: "*N* share link(s) will stop working and won't come back if you restore the
item(s)."
