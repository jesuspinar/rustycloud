# Validation: Public Link Sharing

Results of the [quickstart](./quickstart.md) checks, 2026-12-19. Machine: x86_64 Linux laptop,
release build from `nix build .#rustycloud`, data directory on the local disk.

## Done

### Quality gates (quickstart §2): all pass

| Gate | Result |
|---|---|
| `cargo fmt --check` | clean |
| `cargo clippy --all-targets -- -D warnings` | clean |
| `cargo test --workspace` | all suites pass; the new `shares_api` (9), `shares_public` (13), `shares_lifecycle` (7) and `security_shares` (7) included |
| `cargo deny check advisories` | ok |
| `npm run lint` | clean |
| `npm test` | 59 files, 777 tests pass |
| `npm audit --omit=dev` | 0 vulnerabilities; no new packages |
| `nix build .#rustycloud` | builds. The flake only sees git-tracked files, so the new files must be committed (or `git add -N`) first. |

### Automated story and security checks

These run in `cargo test` and `npm test`:

- **Story 1** (§3, §8): file and folder links, ZIP, resume with `Range`, revocation on the next
  request (with a download already streaming allowed to finish), read-only links, and every
  lifecycle row of §8:
  - rename, and move by API and by WebDAV;
  - `keep_both` moves;
  - trash, then restore;
  - `replace` destinations and DAV `Overwrite: T`;
  - disable and re-enable the owner, delete the owner;
  - removal on disk, while running and while stopped (startup check).
- **SC-004**: 220 escape attempts over `tree`, `content`, `archive` and `folders`. None
  succeeds or reveals anything outside the shared folder. Outside-pointing symlinks are left out
  of listings and ZIPs.
- **FR-009, FR-012, FR-032**: no owner name or parent path in any public response; dead links
  get byte-identical answers; privacy headers on every public response and on `/s/*` pages.
- **Story 2** (§4): states, the last-opened time written at most once a minute, a stable copy
  address, and `public_url` addresses.
- **Story 3** (§5):
  - locked links reveal nothing;
  - unlock cookie attributes, including `Secure` on HTTPS;
  - the cookie is scoped to one link;
  - 24 h limit;
  - a password change or removal ends existing unlocks;
  - expiry, and an extended expiry bringing the link back.
- **SC-005**: 1,000 wrong passwords, and 1,000 made-up links, from one IP. Only the first 10 are
  evaluated. Other IPs and sign-in are unaffected, and the other way round.
- **Story 4** (§6):
  - keep-both on clashes, even with `conflict=replace` or `If-Match`;
  - folder trees, and empty folders;
  - `no_room` with no numbers and no partial file;
  - uploads refused on file links and read-only links, and cross-site uploads refused;
  - turning uploads off mid-upload: the running upload finishes and the next is refused.
- **SC-009**: 100 files with clashes plus a 128 MiB streamed file arrive byte-identical. The
  1 GB size is checked by hand below (pending).
- **SC-010**: 104 delete, rename, move and replace attempts through an upload link. No existing
  file changes.
- **Story 5** (§7): `Me.public_links`, `sharing_disabled`, the list is kept and revocable, every
  link answers `link_unavailable`, and links come back after a restart with the switch on.
- **SC-008**: the logs of a TRACE-level run that creates, opens, unlocks, uploads through,
  changes and revokes links contain no token, unlock value or link password. Paths appear as
  `/s/[link]`. This test found and fixed a leak: tower-http's CSRF check logged request paths at
  TRACE. Public routes now run that check on a copy of the request with a redacted path.
- **Frontend**:
  - share page states (file, folder, locked, unavailable, rate limited);
  - the viewer through the link;
  - the page never calls `/api/v1/me`;
  - visitor uploads with keep-both notes and folder renaming;
  - the share dialog (create, copy with the HTTP fallback, revoke, expiry, password, uploads
    warning);
  - *Shared links*, the "Shared" mark, the delete count;
  - keyboard-only use;
  - contrast in both appearances (SC-011, automated part).

### Live run of the release binary

Each item was checked against a fresh data directory:

- **§3**:
  - link info and listing with paths relative to the shared folder;
  - `archive` 200;
  - a 20 MB file resumed with `curl -r`/`-C -` is byte-identical;
  - `..`, `%2e%2e`, `..%2fPrivate`, `%2FPrivate` and `Day%202/../../Private` all answer `400`,
    and never show `TOP SECRET`;
  - `X-Robots-Tag`, `Referrer-Policy` and `Cache-Control` present;
  - the revoked link and a random token give identical responses.
- **§5**: a locked link reveals nothing. Ten failures from the IP, then `429`.
- **§9**: the server log contains none of the three tokens nor the link password, and 114 lines
  with `/s/[link]`. `rustycloud export` is version 2 with `shares`, and contains no token.
- **SC-006**: a 10,000-file shared folder lists in 0.035 s from the API (three runs). Rendering in
  the browser is not measured yet.
- **SC-007** (laptop, not a 1 GB device): 5 parallel 1 GB visitor downloads all complete in
  about 1 s, with peak server RSS 15 MB.

### Found and fixed during validation

- **Unlock cookie path.** It was `Path=/api/v1/public/s/<token>/`, which browsers do not send to
  the link's own info address (`…/s/<token>`, no trailing slash). Now `Path=/api/v1/public/s/<token>`.
  A cookie path only matches when the next character is `/`, so other links still never get
  it. The research, contracts and tests were updated.
- **Expiry wording.** "Pick a date after today." is now "Pick today or a later date." A link that
  expires at the end of today is valid.

## Manual checks (T075): pass

Reported passing by the project owner on 2026-12-19, after the checks above. They cover the
items that need people or devices:

- **SC-002**: 5 people who have never used rustycloud open a folder link on their phones and
  download a file, unaided.
- **SC-001**: time *Share link* → *Create link* → *Copy* by hand (expected well under 15 s).
- **SC-007** on a real 1 GB device (Raspberry Pi or a `mem=1G` VM).
- **SC-009** with a 1 GB visitor upload through the browser.
- **SC-011** on real phones at 360 px, in both appearances: iOS Safari and Android Chrome.
- **Clipboard and drag-and-drop in real browsers**:
  - the clipboard fallback over plain HTTP;
  - folder drag-and-drop on share pages in Chrome, Firefox and Safari.
- **Caddy example**: `log_skip` (needs Caddy 2.8 or
  newer).
