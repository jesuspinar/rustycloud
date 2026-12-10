# Quickstart & Validation: Dark Mode Support

How to run the web UI and the checks that prove each user story and success criterion. The
storage format, markup, UI and contrast contract is in
[contracts/appearance.md](./contracts/appearance.md). State and transitions are in
[data-model.md](./data-model.md).

## 0. Prerequisites

- Everything from the [MVP quickstart §0–1](../001-personal-cloud-mvp/quickstart.md): `nix develop`,
  a built frontend and a running server with an account (`alice` below).
- Desktop Chrome or Firefox (devtools can emulate `prefers-color-scheme`).
- One real iPhone (current iOS Safari) and one real Android phone (current Chrome) on the same
  network, as in the [feature 002 quickstart §0](../002-mobile-screen-support/quickstart.md).

## 1. Run

```bash
nix develop
(cd frontend && npm ci && npm run build)
cargo run -- serve
```

Check the "no flash" items (§4) against the **built and embedded** UI, not `npm run dev`.
The dev server injects styles from JavaScript, so it can flash for reasons that do not exist
in production.

## 2. Quality gates (must all pass, Constitution Principle V)

```bash
(cd frontend && npm run lint && npm test)
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cargo deny check advisories
```

The frontend suite includes the appearance resolution table (both implementations), Settings
section tests, the `index.html` markup check and the token contrast test (research R8).

## 3. User Story 1: follows the device (P1)

Devtools: *Rendering → Emulate CSS media feature prefers-color-scheme* (Chrome), or
`about:config` `ui.systemUsesDarkTheme` / the devtools toggle (Firefox). Use a fresh profile or
clear site data first, so no choice is stored.

| # | Steps | Expected |
|---|-------|----------|
| 1.1 | Device dark; open `/login`, sign in, visit Files, Trash, Settings, Admin, a bad URL | Every page is dark (SC-001) |
| 1.2 | Device light; repeat 1.1 | Every page is light |
| 1.3 | On Files, start uploading a large file, open the rename dialog and type a name; switch device to dark | Page turns dark within 1 s; upload continues; dialog stays open with the typed text (SC-003) |
| 1.4 | Real phones: set system dark mode (or a schedule), open rustycloud, then toggle system mode with the page open | Page follows within 1 s; mobile address bar color matches |

## 4. No flash on load (FR-008, SC-004)

| # | Steps | Expected |
|---|-------|----------|
| 4.1 | Device light, choice *Dark*. Devtools *Performance* → record a reload with screenshots, or throttle the network to "Slow 4G" and reload | No captured frame shows a light background |
| 4.2 | Repeat the reload 20 times on a real phone, with the opposite device mode from the choice | 0 of 20 show the wrong appearance |
| 4.3 | Devtools *Console* during load | No CSP violation messages |

## 5. User Story 2: choice in Settings (P2)

| # | Steps | Expected |
|---|-------|----------|
| 5.1 | Open Settings | Appearance section with *Match device* (selected), *Light*, *Dark* |
| 5.2 | Device dark; choose *Light* | Whole UI turns light at once, no save button (SC-002) |
| 5.3 | Reload; sign out; close and reopen the browser | Still light, including `/login` |
| 5.4 | Toggle the device mode | Stays light |
| 5.5 | Choose *Match device* | Follows the device again, including later toggles |
| 5.6 | Two tabs open; change the choice in tab A | Tab B changes appearance and its Settings radio updates without a reload |
| 5.7 | Firefox private window (or storage disabled in site settings); choose *Dark* | Applies for the page; no error; a new window falls back to *Match device* |
| 5.8 | Devtools → *Application → Local Storage* | Key `rustycloud.appearance` holds `system`, `light` or `dark`. Nothing appearance-related in cookies or network requests (FR-014) |
| 5.9 | Set the key to `purple` by hand and reload | Behaves as *Match device* |
| 5.10 | Keyboard: Tab to the radio group, arrow keys between options | Selection moves and applies; focus is clearly visible |

## 6. User Story 3: readable dark appearance (P3)

In dark, at desktop width and at 360 px wide (devtools device mode), go through:

- Files: list and narrow list, folder and file icons, selection bar, sort menu, context menu and
  item actions menu, breadcrumbs, drop zone highlight, upload queue (in progress, done, error,
  skipped), conflict dialog, rename/new-folder prompt, move/copy dialog.
- Trash: list, restore, empty-trash confirmation.
- Settings: password form with a validation error and the success notice, app passwords list,
  create dialog and the shown token, Appearance section.
- Admin: user list, create user, storage limit editing, errors.
- Sidebar: open/closed, usage meter at normal and ≥ 90 % (warning).
- Login, Setup and Not found pages.

For each: no light surfaces, no dark-on-dark text, warnings stand out (FR-010), and the
focused element is visible while tabbing. For a sample of text, run the devtools contrast
checker (CSS Overview or Lighthouse accessibility). The token-level check is automated in
`tests/contrast.test.ts` (SC-005).

Also repeat the focus and input-border checks in **light**: research R7 darkens those tokens
there too.

## 7. No server impact (SC-006)

| # | Steps | Expected |
|---|-------|----------|
| 7.1 | `curl -sI http://localhost:8080/theme-init.js` | `200`, `content-type: text/javascript`, `cache-control: no-cache`, the usual security headers |
| 7.2 | Compare idle RSS and a cold page load (devtools *Network*, disable cache) with the previous release | Within noise; one extra request of about 1.5 KB |
