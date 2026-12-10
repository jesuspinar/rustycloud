# Quickstart & Validation: Mobile Screen Support

How to run the web UI at phone sizes, and the checks that prove each user story and success
criterion. The UI contract (roles, names, sizes) is in
[contracts/ui-narrow-layout.md](./contracts/ui-narrow-layout.md). View state and transitions are
in [data-model.md](./data-model.md).

## 0. Prerequisites

- Everything from the [MVP quickstart §0–1](../001-personal-cloud-mvp/quickstart.md): `nix develop`,
  a built frontend and a running server with an account (`alice` below).
- A desktop Chrome or Firefox, for devtools device mode.
- One real iPhone (current iOS Safari) and one real Android phone (current Chrome), on the same
  network as the server. The server listens on `0.0.0.0:8080` by default, so open
  `http://<computer's LAN IP>:8080` on the phone. Sign-in over plain HTTP works, and the
  `Secure` cookie flag is omitted there (MVP research R6).

## 1. Run

```bash
nix develop
(cd frontend && npm ci && npm run build)
cargo run -- serve
```

For quicker UI iteration, run `npm run dev` in `frontend/` and open `http://<LAN IP>:5173`
(add `--host` so Vite listens beyond localhost: `npm run dev -- --host`).

**Test data**: the filesystem is the source of truth, so files placed under the data directory
appear immediately:

```bash
d=./data/users/alice/files
mkdir -p "$d/Photos/2026" "$d/Documents" "$d/Big"
for i in $(seq 1 12); do head -c $((i * 50000)) /dev/urandom > "$d/Photos/IMG_$(printf %04d $i).jpg"; done
echo hello > "$d/Documents/a-very-long-file-name-that-will-not-fit-on-a-phone-screen-at-all.txt"
for i in $(seq 1 10000); do : > "$d/Big/file-$i.txt"; done
```

## 2. Quality gates (must all pass, Constitution Principle V)

```bash
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test && cargo deny check
(cd frontend && npm run lint && npm test)
```

**Expect**: the new narrow-layout suites pass (research R10), and the existing
`tests/FileList.test.tsx` passes **unchanged**, which shows the wide table did not change.

## 3. Validation scenarios

Use devtools device mode at **390 × 844** unless stated otherwise, and repeat Q1–Q4 and Q7 on both
real phones.

### Q1. List view (Story 1, FR-001/002/005/007, SC-001)

1. Open Files. **Expect**: one-column rows, icon + name + "size · date" line, no table headers,
   no sideways scroll.
2. Tap `Photos`. **Expect**: the folder opens. Tap `IMG_0001.jpg`. **Expect**: it downloads.
3. Tap "Actions for IMG_0002.jpg" → Rename → `renamed.jpg`. Then its actions → Move to… →
   `/Documents`. Then actions on `IMG_0003.jpg` → Move to trash. **Expect**: each works as on
   desktop. Time steps 2–3 together: **under 1 minute** (SC-001).
4. Open the Sort control → Size, Descending. **Expect**: largest photo first. Folders stay first
   in `/`.
5. Open Trash. **Expect**: rows with name, original location and "Deleted permanently {date}".
   Restore `IMG_0003.jpg` works.

### Q2. Sizes (Story 2, FR-008/009/010, SC-004, SC-006)

1. In devtools, inspect any file row, its name, icon and actions button. **Expect**: row height ≥ 44 px,
   name font-size ≥ 16 px, icon ≥ 24 × 24 px, actions button ≥ 44 × 44 px. Check also a trash
   row's Restore/Delete buttons and the selection bar's buttons (Q3).
2. On a real phone, tap 20 consecutive items in `/Big` (back after each). **Expect**: ≥ 19 open
   the intended item (SC-006).
3. Raise the text size (Android Chrome: Settings → Accessibility → Text scaling 150%. iOS
   Safari: aA → larger text). **Expect**: list text grows, rows grow with it, and nothing
   overlaps.

### Q3. Selection mode (Story 3, FR-006, SC-002)

1. In `/Photos`, long-press `IMG_0004.jpg`. **Expect**: checkboxes appear on every row, a bottom
   bar shows "1 selected". No browser text-selection or link callout appears.
2. Tap 9 more photos. **Expect**: "10 selected". Tapping a row toggles it and does not download.
   Scrolling the list does not change the selection.
3. Bar → Move → `/Photos/2026`. **Expect**: all 10 moved, selection mode ends. Time steps 1–3:
   **under 45 seconds** (SC-002).
4. Long-press an item, then tap the bar's close button. **Expect**: selection mode ends, nothing
   changed. Repeat and leave via the back gesture (Q7), then by deselecting the only item.
5. Keyboard and screen-reader path: with an item's actions menu, choose **Select**. **Expect**:
   selection mode starts without a long-press.

### Q4. Side menu (Story 4, FR-011/012/013, SC-005)

1. Open the menu and tap Trash. **Expect**: the menu closes and Trash shows: **two taps**
   (SC-005). Repeat for Files, Settings and Users (as admin).
2. Open the menu while on Trash and tap Trash. **Expect**: the menu closes and the page is unchanged.
3. Open the menu and tap the dimmed area outside it. **Expect**: it closes, same page.
4. Switch devtools to 1280 × 800. Collapse the sidebar, choose entries. **Expect**: it stays collapsed.
   Expand it, choose entries. **Expect**: it stays expanded.

### Q5. Other pages at 360 px (FR-003, SC-003)

At **360 × 740**, then dragging the width up to 767, visit Settings, Users (as admin), Sign in
(signed out) and `/setup` on a fresh data directory. **Expect**: the page never scrolls
sideways (`document.documentElement.scrollWidth <= innerWidth` in the console). The Users and
app-password tables may scroll sideways inside their own bordered box.

### Q6. Dialogs and upload options (spec edge cases)

1. On a real iPhone, open Rename, New folder and Move to…. **Expect**: the dialog fits the
   screen, the field stays visible above the keyboard, and the page does not zoom in on focus.
2. Upload menu on both phones. **Expect**: "Files…" is shown and "Folder…" is not. On desktop,
   both are shown.

### Q7. Back gesture and history (research R6)

On both real phones:

1. From `/files/Photos`, open the menu, then use back. **Expect**: the menu closes and you stay on
   `/files/Photos`. Back again. **Expect**: you leave to the previous page (`/files`).
2. Open the menu and choose Trash, then use back once. **Expect**: you return to `/files/Photos`,
   showing that choosing an entry left no extra history entry.
3. Start selection mode, then use back. **Expect**: selection mode ends and you stay in the folder.

### Q8. Rotation and resize (FR-004)

In `/Photos`, sort by Size descending and select 2 items on the wide layout (1280 px). Shrink to
390 px. **Expect**: the list shows the same sort and selection mode with "2 selected". Rotate a
real phone with a selection active. **Expect**: same folder, sort and selection.

### Q9. Large folder (SC-007)

On a mid-range Android phone, open `/Big` (10,000 entries). **Expect**: the first rows appear in
**under 2 s** (devtools remote debugging or a stopwatch from tap to rows). Scrolling to the end
stays smooth, with no blank stretches longer than a moment.

### Q10. Wide layout unchanged (FR-001, FR-013, SC-008)

At 1280 × 800, compare Files, Trash and the sidebar with the `main` branch build side by side.
**Expect**: no visual or behavioral difference: column headers sort, right-click menu,
double-click opens, Ctrl/Shift-click selection, sizes as before.
