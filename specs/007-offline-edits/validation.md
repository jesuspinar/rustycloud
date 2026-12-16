# Validation: Offline Editing for Text Files

**Feature**: [spec.md](./spec.md) | **Guide**: [quickstart.md](./quickstart.md) | **Date**: 2026-12-16

## Automated gates (T057): done

| Gate | Result |
|---|---|
| `npm run lint` (ESLint + `tsc -b`, now including `tsconfig.sw.json`) | PASS |
| `npm test` | PASS: 52 files, 707 tests (spec 006: 41 files, 553 tests). All spec 006 tests pass unchanged |
| `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` | PASS |
| `cargo test` | PASS, including the 2 new unit tests in `assets.rs` (contract §2) |
| `cargo deny check advisories` | PASS |
| `npm audit --omit=dev` | PASS: 0 vulnerabilities. No new runtime package; `fake-indexeddb` 6.2.9 is dev-only |
| `nix build .#rustycloud` | PASS, with the new `npmDepsHash`. The new files had to be known to git (`git add -N`) for the flake to see them |

What the tests cover, by success criterion:

| Criterion | Where | Result |
|---|---|---|
| SC-001 (no save lost across reloads) | `TextEditor.offline.test.tsx` scenario 3, `sync.test.ts` | PASS at unit level. The 50-run manual series is not done (below) |
| SC-003 (100 conflicts, no silent loss) | `sync.test.ts` "SC-003: 100 random conflicts" | PASS |
| SC-004 (50 interrupted uploads) | `sync.test.ts` "SC-004: 50 interrupted uploads" | PASS: each file old or newest, at most one write per revision |
| SC-006 (sign-out leaves nothing) | `SignOut.offline.test.tsx` | PASS |
| SC-007 (another account sees nothing) | `SignOut.offline.test.tsx`, `AuthContext.offline.test.tsx` | PASS, including a reset server that reuses id 1 |
| FR-028 (no user data in Cache Storage) | `sw-strategy.test.ts` (routing table and source scan), and the browser check below | PASS |
| FR-031 (contrast) | `contrast.test.ts` "offline editing (spec 007)" | PASS in light and dark |

## Real browser: headless Firefox 161 (T053, part of T059)

A Node script (`target/offline-check/check.mjs`, git-ignored) drove **headless Firefox 161** over
WebDriver BiDi. It ran against a debug server with a throwaway data directory on
`http://localhost:18080`, a secure context, so the service worker runs. The production CSP was
active, and a preload script recorded every `securitypolicyviolation`. To take the server away,
the script stopped the process, the most realistic way. Stored files were checked on disk.

**Result: 17 of 17 checks pass.**

| Check | Result | Measured |
|---|---|---|
| `/sw.js` served as `text/javascript`, `no-cache`, with the SPA CSP (`curl`) | PASS | |
| Service worker installed and controlling the page | PASS | |
| One shell cache, `rustycloud-shell-<version>` | PASS | |
| Shell cache holds no `/api`, `/dav` or PDF URLs (FR-028) | PASS | 17 files |
| With the server stopped, a new navigation shows the interface (SC-009) | PASS | 194–261 ms |
| "Available offline" lists the file opened earlier | PASS | |
| It opens from its offline copy, with the "Offline copy from …" banner | PASS | |
| An offline save shows "Saved on this device", plus the one-time notice | PASS | |
| The stored file is unchanged while offline | PASS | |
| After the server restarts, the save is uploaded with no action (SC-002) | PASS | 9.9 s |
| The editor then shows "Saved" | PASS | |
| 10 pending saves of 1 MB upload once the app is open again (SC-002) | PASS | 1.9 s |
| No CSP violations | PASS | |

## Not done: needs a person or other devices (T056, rest of T059)

These rows of the quickstart need hardware, browsers or people that were not available in this
session. **T056 and T059 stay open** until they are run.

| What | Quickstart | Why not run here |
|---|---|---|
| Chrome, Safari, iOS Safari (HTTPS), Android Chrome (HTTPS) | §3–§7 | Only Firefox is installed. No devices |
| Plain HTTP over a LAN address | §6 last part | Needs a second machine (`localhost` and `127.0.0.1` are secure contexts) |
| Upgrade: new build, two reloads, one shell cache left | §6 row 4.7 | Not automated; it needs two builds |
| SC-001: 50 reload, restart and device-restart runs | §3 | Covered by unit tests only |
| SC-005: usability check with 5 people | §5 | Needs people |
| Screen-reader pass (Orca/NVDA, VoiceOver) | §8 | Needs assistive technology. Keyboard focus and live-region texts are covered by tests |
| Safari's 7-day storage eviction (R11) | – | An accepted risk, explained to the person by the FR-008 notice |

## As built: changes to the plan

- **Module split.** These were added for structure, lint rules and the entry-chunk budget:
  - `src/offline/context.ts` and `src/offline/hooks.ts`: hooks separate from the provider, for
    fast refresh;
  - `src/offline/resolve.ts`: conflict actions, which only lazy chunks import;
  - `src/offline/download.ts`;
  - `src/offline/reasons.ts`;
  - in `src/components/offline/`: `PendingList.tsx` (lazy), `PendingMark.tsx`,
    `ConflictPrompt.tsx`, `OfflineAnnouncer.tsx` and `OnlineOnly.tsx`.
- **`attempts` field.** A pending save also stores `attempts`, the count of consecutive
  backed-off attempts. The 1/2/4/8/15-minute backoff needs it (added to data-model.md).
- **The server is always tried first.** A save based on the stored version tries the server
  even when the connection state says offline. Skipping it made *Save* unable to recover after a
  failed save when the device could not store the text either. A spec 006 test (FR-014) found
  this.
- **PDF files excluded.** The precache leaves out every file whose name contains `pdf`, not just
  `pdfjs-*`. The viewer's own chunks (`pdf-*`, `pdf.worker-*`, `pdf_viewer-*`) would otherwise
  add about 2 MB.
- **`/me` waits for one check.** Sign-in now checks the deferred sign-out flag in IndexedDB
  before calling `/me`, a few milliseconds later than before. Tests that render pages outside
  `RequireAuth` wait for the confirmed account before simulating a lost connection.
- **Two tabs in tests.** T002's `newTab()` was not needed (see the note on the task in
  tasks.md).
