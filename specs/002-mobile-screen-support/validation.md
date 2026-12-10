# Validation: Mobile Screen Support

**Feature**: [spec.md](./spec.md) | **Guide**: [quickstart.md](./quickstart.md) | **Date**: 2026-12-10

## T032: browser emulation (done)

Instead of clicking through devtools by hand, the quickstart checks ran as a script driving
headless **Chromium 158** over the DevTools protocol. The script used phone emulation (390 × 844,
touch input, `mobile: true`) and a 1280 × 800 desktop. It ran against a debug server with a
temporary data directory, seeded as in quickstart §1 (12 photos, a long file name, a
10,000-file folder). Taps and long-presses are real touch events (`Input.dispatchTouchEvent`),
not synthetic clicks. Q9 ran with **4× CPU throttling** as a stand-in for a mid-range phone.

| Check | Result | Measured |
|---|---|---|
| Q1 list layout at 390 px (FR-001, FR-002) | PASS | no column headers, 13 rows, no sideways scroll |
| Q2 sizes (FR-008, FR-009, SC-004) | PASS | row 61 px, name 16 px, icon 24 px, actions button 44 × 44 px, toolbar buttons 44 px |
| Q2 text scaling (FR-010) | PASS | root text 150% → name 24 px, row 91 px, no overlap |
| Q3 long-press starts selection (FR-006) | PASS | "1 selected", checkboxes on all 13 rows, one history entry pushed |
| Q3 selection-bar targets | PASS | close 44 px, actions 56 px |
| Q3 tap adds to selection | PASS | "2 selected" |
| Q7 back ends selection mode | PASS | bar gone, still on `/files/Photos` |
| Q4 menu closes after choosing (FR-011, SC-005) | PASS | sheet closed, on `/trash` |
| Q7 one back after a menu choice | PASS | returns to `/files/Photos`, so no extra entry |
| Q1/Q2 trash list | PASS | buttons 44 px, name 16 px, no sideways scroll, name and date wrap |
| Q5 no sideways scroll (FR-003, SC-003) | PASS | Files, Documents, Photos, Trash, Settings, Users × 360/390/412/600/767 px |
| Q5 sign-in page at 360 px | PASS | fits |
| Q9 10,000 entries, narrow (SC-007) | PASS | first rows **0.3–0.45 s** at 4× slowdown, 22 rows mounted, last row reachable |
| Q9 10,000 entries, wide (MVP SC-004) | PASS | 28 rows mounted, page itself does not scroll |
| Q10 wide layout keeps the table | PASS | 3 column headers, no narrow rows, no sort button |

Screenshots of the phone list, selection mode, menu, trash, Settings and Users at 360 px and
the desktop table were reviewed by eye. They were not committed.

### Bugs this found (fixed, each with a regression test first)

1. **Lists were never virtualized in a real browser, on desktop too (an MVP bug).** The app
   shell had only a minimum height (`min-h-svh`), so every container grew to its content and the
   10,000-row list mounted all 10,000 rows: about **10 s** to first rows at 4× slowdown. jsdom
   has no layout, and the MVP's SC-004 was measured server-side only (`perf-results.md`), so
   nothing caught it. Fix: the shell is exactly one viewport tall (`h-svh`) and page content
   scrolls inside it (`AppLayout.tsx`). Test: `tests/AppLayout.test.tsx` "app shell height".
   **Visible side effect on desktop:** the toolbar and breadcrumbs stay in place while the list
   scrolls, and the file list's border fills the height of the window.
2. **The trash's deletion date was cut off on phones** ("Deleted permanently Jan 9, …"). The
   name and date lines now wrap. Test: `tests/Trash.narrow.test.tsx` "wraps the name…". The
   trash box no longer stretches to the bottom of the window on either layout.

## T033: real devices (not done)

This needs a person with an iPhone (Safari) and an Android phone (Chrome) on the same network as
the server: quickstart Q1–Q4, Q6, Q7 and Q9. Emulation does not cover:

- iOS Safari's edge-swipe back and Android's system back gesture (Q7). Emulation used
  `history.back()`, which goes through the same `popstate` path.
- iOS's text callout and Android's context menu on long-press. Their suppression is covered by a
  unit test (`contextmenu` is `defaultPrevented`).
- The on-screen keyboard over dialogs, and iOS zoom-on-focus (Q6).
- Real-device scrolling smoothness in the 10,000-file folder (Q9).

Record the results below when done.

| Device / browser | Q1 | Q2 | Q3 | Q4 | Q6 | Q7 | Q9 | Notes |
|---|---|---|---|---|---|---|---|---|
| iPhone, Safari | | | | | | | | |
| Android, Chrome | | | | | | | | |
