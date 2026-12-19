# Quickstart & Validation: Public Link Sharing

How to run the feature, and the checks that prove each user story and success criterion.
Where to find the rest:
- endpoints: [contracts/openapi-shares.yaml](./contracts/openapi-shares.yaml)
- addresses, headers, cookies, logging, wording: [contracts/public-links.md](./contracts/public-links.md)
- tables and states: [data-model.md](./data-model.md)
- decisions: [research.md](./research.md)

## 0. Prerequisites

- Everything from the [spec 001 quickstart](../001-personal-cloud-mvp/quickstart.md):
  `nix develop`, a built and embedded frontend, a running server, and the accounts `alice`
  and `bob`.
- Fixtures in `alice`'s storage:
  - `Holiday 2026/` with a few JPEGs, a PDF and a subfolder `Day 2/`;
  - `big.bin`, 2 GB (`head -c 2G /dev/urandom > big.bin`, uploaded);
  - `Private/secret.txt`, a sibling of the shared folder;
  - `Holiday 2026/escape`, a symlink to `../Private` made directly on disk;
  - `Many/` with 10,000 small files (script from the 001 quickstart, SC-006).
- A private browser window (no rustycloud session) as the visitor. A phone on the same
  network, or HTTPS through `docs/examples/Caddyfile`.
- `curl` and `jq`.

## 1. Run

```bash
nix develop
(cd frontend && npm ci && npm run gen:api && npm run build)
cargo run -- serve
```

Validate against the built and embedded UI.

## 2. Quality gates (must all pass, Constitution Principle V)

```bash
(cd frontend && npm run lint && npm test)
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo deny check advisories
(cd frontend && npm audit --omit=dev)    # no new packages expected (research R17)
nix build .#rustycloud
```

Targeted suites: `cargo test --test shares_api --test shares_public --test shares_lifecycle
--test security_shares --test security_logs`.

## 3. Story 1: share a file or folder

1. As `alice`, choose *Share link* on `Holiday 2026` and then *Create link*. *Copy* puts
   `http://localhost:8080/s/<43 chars>` on the clipboard. The folder shows the "Shared" icon.
2. In the private window, open the link. Check:
   - the folder name and list appear;
   - `Day 2/` opens;
   - a JPEG and the PDF open in the viewer;
   - *Download all* gives a ZIP identical to the folder (`unzip -l`), **without** `escape/`.
3. Share `big.bin`, then in a terminal:

   ```bash
   T=<token>
   curl -sS -o big.part -r 0-999999999 "http://localhost:8080/api/v1/public/s/$T/content/"
   curl -sS -C - -o big.part "http://localhost:8080/api/v1/public/s/$T/content/"   # resumes
   cmp big.part big.bin
   ```

4. Confinement (SC-004 by hand; the full run is `security_shares.rs`). Each of these must
   give `403`/`404`/`400`, and no response may contain `Private` or `secret`:

   ```bash
   B="http://localhost:8080/api/v1/public/s/$T"   # T = the folder link's token
   for p in '..' '%2e%2e' '..%2fPrivate' 'escape' 'escape/secret.txt' '%2FPrivate' 'Day%202/../../Private'; do
     curl -s -o /dev/null -w "%{http_code} tree/$p\n" "$B/tree/$p"
     curl -s -o /dev/null -w "%{http_code} content/$p\n" "$B/content/$p"
   done
   curl -s "$B/archive?dir=/&name=escape" -o /dev/null -w "%{http_code}\n"
   ```

5. Nothing reveals the owner (FR-009): `curl -s "$B" "$B/tree/" | grep -c alice` prints `0`.
   The page shows no username.
6. Revoke the link in the dialog. Reload the visitor page: "This link is not available". A
   `curl` resume of `big.bin` now returns `404`.
7. Compare responses for a revoked link and a made-up token of the right length. They match
   except for `date` and `x-request-id`:

   ```bash
   diff <(curl -si "$B" | grep -viE '^(date|x-request-id):') \
        <(curl -si "http://localhost:8080/api/v1/public/s/$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | cut -c1-43)" | grep -viE '^(date|x-request-id):')
   ```

8. Headers (FR-032): `curl -sI "http://localhost:8080/s/$T"` and `curl -si "$B"` show
   `X-Robots-Tag: noindex, nofollow, noarchive` and `Referrer-Policy: no-referrer`. The
   public API also shows `Cache-Control: private, no-store`.

## 4. Story 2: see and manage links

1. Create links on `Holiday 2026`, `big.bin` and `Private/secret.txt`. Open one as a
   visitor. Revoke one. Set one to expire tomorrow, then advance time. In a test, use the
   injectable `Clock`. By hand, set the expiry to today and wait for midnight.
2. *Shared links* lists:
   - the revoked link is gone;
   - the expired one says "Expired";
   - the opened one has a last-opened time;
   - the others say "Never".
3. *Copy link* gives the same address as before. *Go to item* opens the folder.
4. On a phone (360 px), the list and its actions are usable (spec 002).

## 5. Story 3: expiry and password

1. On a link, set a password (`correct horse battery`, 21 characters) and an expiry date
   tomorrow.
2. In a new private window: "This link is protected". The page title, the DOM and
   `curl -s $B` show no item name (FR-018). A wrong password gives "That password is not
   right".
3. The right password opens it. Reload: still open. Close the private window and open a new
   one: the password is asked again.
4. Change the password in the dialog. The already-unlocked window gets "This link is
   protected" at its next action.
5. Move the expiry date into the past: the dialog refuses it. In `shares_public.rs`, the clock
   moves past `expires_at`, and the link is `404` even with a valid unlock cookie. Moving the
   date into the future brings it back with the same address.
6. Throttle (SC-005):

   ```bash
   for i in $(seq 1 12); do
     curl -s -o /dev/null -w "%{http_code}\n" -H 'Content-Type: application/json' \
       -d '{"password":"wrong-wrong-wrong"}' "$B/unlock"
   done
   # expect 401 ×10, then 429 with Retry-After
   ```

   Repeat with 12 random tokens against `GET /api/v1/public/s/<random>`: `404` ×10, then
   `429`.

## 6. Story 4: visitor uploads

1. On the `Holiday 2026` link, turn on *Allow uploads*. The warning names the storage limit
   (or its absence). Confirm.
2. As the visitor:
   - upload two files, one named like an existing file: it is saved as `name (1).ext` and
     the page says so;
   - drop a folder tree: it lands complete, and as `Day 2 (1)/` if `Day 2/` exists;
   - all appear for `alice` with identical bytes (`sha256sum` on disk) (SC-009).
3. No delete, rename or move control exists. Through the API, each of these fails, and the
   files are unchanged (SC-010; the 100-attempt run is in `security_shares.rs`):

   ```bash
   curl -s -X PUT --data-binary @x "$B/content/existing.jpg?conflict=replace"   # kept both
   curl -s -X DELETE "$B/content/existing.jpg"                                   # 405
   curl -s -X POST "$B/move" -d '{}'                                             # 404/405
   ```

4. Give `alice` a storage limit just above her usage. A larger visitor upload fails with "This
   folder has no room left". The response has no numbers, and no partial file is left.
5. Turn uploads off. The Upload button disappears after reload, and a `PUT` returns
   `403 uploads_not_allowed`.
6. File links have no *Allow uploads* switch, and `PATCH {allow_upload:true}` on one is `400`.

## 7. Story 5: operator switch

1. Start with `RUSTYCLOUD_SHARING__PUBLIC_LINKS=false cargo run -- serve`.
2. *Share link* is gone. *Shared links* shows the banner and still lists links. All links
   show "not available". `POST /api/v1/shares` returns `403 sharing_disabled`.
3. Restart without the variable. Unexpired links work again with the same addresses.

## 8. Lifecycle (spec Edge Cases)

| Action as `alice` | Expected for a link on `Holiday 2026` |
|---|---|
| Rename to `Holiday 2026 (old)` in the web UI | Same address works and shows the new name. |
| `MOVE` it via WebDAV into `Archive/` | Same address works. |
| Move a parent folder of a shared file | Link follows. |
| Delete (trash) the folder | The confirmation says "1 share link will stop working…". The link is gone from *Shared links* and shows "not available". |
| Restore it from the trash | The link stays gone. |
| Create a new `Holiday 2026` | The old address stays "not available". |
| WebDAV `MOVE other → Holiday 2026` with `Overwrite: T` | The link on the old item is gone. It never serves `other`. |
| Admin disables `alice` | All her links show "not available". Re-enable: they work again. |
| Admin deletes `alice` | Her rows are gone (`SELECT count(*) FROM shares`). |
| `rm -r` the folder on disk while the server runs | Next open shows "not available". *Shared links* shows "Item unavailable". A folder recreated by hand is not served. |
| Same while the server is stopped | After start, *Shared links* shows "Item unavailable" (startup check). |

## 9. Logs and export

1. Run §3–§6 with `log.level = "debug"`, then:

   ```bash
   journalctl -u rustycloud --since "-1h" > log.txt   # or the captured stdout
   for s in $TOKENS 'correct horse battery'; do grep -c -- "$s" log.txt; done   # all 0
   grep -c '/s/\[link\]' log.txt                                               # > 0
   ```

2. `rustycloud export > e.json`. Check that `jq '.version'` is `2`,
   `jq '.users[].shares'` lists the links, and `grep -c token e.json` is `0`. `ops_export.rs`
   validates it against the updated `export.schema.json`.

## 10. Budget and devices

- **SC-006**: as a visitor, open a link on `Many/`. The list renders in under 2 s on a laptop
  (DevTools Performance).
- **SC-007**: on a 1 GB device (Raspberry Pi or a VM with `mem=1G`), 5 parallel downloads:

  ```bash
  for i in 1 2 3 4 5; do curl -s -o /dev/null "$B/content/" & done; wait
  ```

  All finish. The server's RSS stays under 128 MB (`ps -o rss`). `alice` can still browse
  meanwhile.
- **SC-001**: time *Share link* → *Create link* → *Copy* from the file list: under 15 s.
- **SC-002**: 5 people unfamiliar with rustycloud open a folder link on their phones and
  download a file. All succeed unaided. Note any confusion.
- **SC-011**: complete every share page action with the keyboard only, in light and dark
  appearance, at 360 px. Contrast checks are in the Vitest suite.
