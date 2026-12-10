# Research: Mobile Screen Support

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-12-10

This feature only touches the web UI in `frontend/`. The server, API, storage and database stay
as they are. Every decision below reuses what the MVP already ships (React 19, shadcn/ui,
Tailwind v4, `@tanstack/react-virtual`, Vitest) and adds **no new dependency**.

## R1. Deciding when a screen is narrow

- **Decision**: Use the existing `useIsMobile()` hook (`frontend/src/hooks/use-mobile.ts`,
  `matchMedia("(max-width: 767px)")`) as the only source of truth for narrow screens. The
  file list, trash, toolbar and side menu all read the same hook.
- **Rationale**: The shadcn sidebar already switches to an overlay at this width, so the spec's
  768-pixel cutoff matches what users see today. The table and the list differ in DOM, ARIA
  roles and row heights, so CSS media queries alone cannot switch between them. One JavaScript
  check prevents a mismatch where the menu is an overlay but the list is still a table.
  `useSyncExternalStore` re-renders when the window crosses the cutoff, with no reload (FR-004).
- **Alternatives considered**: CSS-only (`md:` classes) to hide one of two rendered lists:
  doubles the DOM for 10,000-entry folders and breaks virtualization of the hidden one.
  Container queries: the list would switch at a different width from the menu.

## R2. Structure of the narrow file list

- **Decision**: Add a new component, `FileListNarrow`, next to the existing `FileList`. Move the
  shared pieces into `frontend/src/lib/file-sort.ts`: the comparator (folders first, numeric
  collation, tie-break by name) and the `SortState` type. Lift the sort state from `FileList`
  into `Files.tsx` so both lists are controlled by it. `Files.tsx` already owns the selection.
  `Files.tsx` picks the component from `useIsMobile()`.
- **Rationale**: FR-004 requires the folder, sort order and selection to survive a layout switch.
  Sort state lives inside `FileList` today and would be lost on unmount, so it moves up one level.
  A separate component keeps the desktop table untouched (SC-008 and FR-001: wide screens
  unchanged) and avoids one component full of `if (narrow)` branches.
- **Alternatives considered**: A `layout="list" | "table"` prop on `FileList`. The two layouts
  share little markup (column headers and a context menu vs. two-line rows, an actions button
  and checkboxes), so the branches would outnumber the shared lines.

## R3. Virtualization and row height when text size changes

- **Decision**: Keep `@tanstack/react-virtual` in the narrow list. Rows are sized in `rem`
  (minimum `3.5rem`, 56 px at default size). `estimateSize` returns 3.5 × the root font size,
  and `virtualizer.measureElement` measures real rows.
- **Rationale**: A 10,000-entry folder must still show quickly on a phone (SC-007), which needs
  virtualization. The rows contain text and follow the user's text size (FR-010), so a fixed
  pixel height would cause rows to overlap when text is enlarged. Measured rows fix this, at
  the cost of one layout read per visible row.
- **Alternatives considered**: A fixed 64 px row height (breaks at larger text sizes). No
  virtualization on phones (fails SC-007).

## R4. Long-press to start selection

- **Decision**: Write a small hook, `useLongPress`, on Pointer Events. A press held for 500 ms
  without moving more than 10 px fires `onLongPress`. Moving further, `pointerup`,
  `pointercancel` (which the browser sends when a touch turns into a scroll) or leaving the row
  cancels it. The `click` that follows a long press is swallowed so the item does not also
  open. On narrow screens, item rows set `onContextMenu={e => e.preventDefault()}` plus the
  Tailwind classes `select-none` and `[-webkit-touch-callout:none]`. These stop Android's
  context menu and iOS's text and link callout (spec edge case).
- **Rationale**: About 40 lines replace a gesture library (Principle I). Pointer Events work the
  same way in iOS Safari, Chrome and Firefox on Android. 500 ms matches the long-press delay
  of both platforms.
- **Accessible alternative**: Long-press does not work with a keyboard, and is awkward with a
  screen reader. Each item's actions menu therefore also offers **Select**, which starts
  selection mode with that item. Keyboard selection (Space and arrow keys) continues to work
  (FR-015).
- **Alternatives considered**: `use-long-press` or Hammer.js (an extra dependency for a few
  dozen lines). Relying on the `contextmenu` event as a long-press signal: iOS Safari does not
  fire it on touch.

## R5. Selection mode state

- **Decision**: Selection mode is not separate state. It is defined as *narrow screen and
  selection not empty*. Long-press, or the **Select** menu item, adds the item to the
  selection. Tapping the bar's close button clears it.
- **Rationale**: The spec ends selection mode when the last item is deselected, so the selection
  set already says everything. With no second flag, the two can never disagree. It also means a
  selection made on a wide screen shows up in selection mode after rotating to narrow, and the
  other way round (FR-004).
- **Alternatives considered**: A separate `selecting` boolean. That adds a state where the mode
  is on with nothing selected, which the spec rules out.

## R6. Closing overlays with the back gesture

- **Decision**: Add a hook, `useBackToClose(open, close)`. When `open` becomes true, it pushes
  one history entry for the same URL, with the current state plus a marker. A `popstate` event
  while open calls `close()`. If the overlay is closed any other way while its entry is still
  on top, the hook calls `history.back()` to remove the entry. The hook is used by the narrow
  side menu (FR-012) and by selection mode (FR-006).
- **Rationale**: On Android the system back gesture, and on iOS the edge swipe, otherwise leave
  the page, which goes against what the spec expects. The pushed entry has the same URL and
  copies React Router's state, so the router sees no change in location. The app uses no
  navigation blockers, so the copied history index has no effect.
- **Risk and check**: This interacts with the router's history handling. Quickstart scenario
  Q7 checks it on a real phone: back closes the overlay and stays on the page. A second back
  leaves the page. Choosing a menu entry leaves no extra history entry.
- **Alternatives considered**: Leave the back gesture alone. That fails FR-006 and FR-012.
  Encoding the overlay in the URL (`?menu=1`): it ends up in bookmarks and shared links, and
  needs routing changes.

## R7. Closing the side menu after choosing an entry

- **Decision**: In `AppLayout`, `NavItem` calls `setOpenMobile(false)` from `useSidebar()` on
  click when `isMobile` is true, including when the entry is the current page (FR-011).
  Tapping outside the menu and pressing Escape are already handled by the shadcn `Sheet`
  (Radix Dialog). On wide screens nothing changes (FR-013).
- **Rationale**: This is the pattern the shadcn sidebar documentation recommends, a one-line
  change in our own component. The copied `ui/sidebar.tsx` is not modified.
- **Alternatives considered**: Closing the menu from a route-change effect. That misses the
  current-page case, because tapping the current page does not change the route.

## R8. Sizes and text scaling

- **Decision**: Narrow rows use Tailwind classes that map to `rem`. Names are `text-base`
  (1 rem = 16 px), icons are `size-6` (24 px), rows have `min-h-14` (56 px) and actions buttons
  are `size-11` (44 px). The secondary line is `text-sm`, and checkboxes sit in a 44 px tap area.
  Toolbar buttons on narrow screens are `size-11` (44 px). The selection bar's buttons are at
  least 44 × 44 px: the close button is `size-11` and the actions are 56 px tall, in two rows so
  they fit at 360 px.
- **Rationale**: These are the spec's minimums (FR-008, FR-009). `rem` follows the browser's text
  size setting (FR-010): Chrome's and Firefox's text scaling on Android, and Safari's page text
  size (the "aA" menu) on iOS. The root font size is not set anywhere, so the user's setting
  applies.
- **Known limit**: iOS's system-wide Dynamic Type setting does not change web pages in Safari
  unless the page uses `font: -apple-system-body`. Applying that globally would change the
  desktop look (SC-008), so it is not done. Safari's own text size control covers FR-010 on iOS.
  The plan records this, and the spec's "browser or system" wording covers it.

## R9. Toolbar, dialogs and other pages on narrow screens

- **Decision**:
  - **Files toolbar**: on narrow screens the breadcrumb takes its own line. "New folder" and
    "Upload" shrink to icon buttons with accessible labels. While selection mode is on, the
    desktop selection buttons are replaced by a selection bar fixed to the bottom of the screen:
    the count, close, and the multi-item actions (Download as ZIP, Move, Copy, Move to trash,
    plus Rename when one item is selected). The bar uses the existing handlers in `Files.tsx`.
  - **Upload queue**: it already sits fixed at the bottom right. In selection mode it moves above
    the bar so the two do not overlap.
  - **Folder upload**: "Folder…" shows only when
    `"webkitdirectory" in HTMLInputElement.prototype` **and** the main pointer is not coarse
    (`matchMedia("(pointer: coarse)")`). Phone browsers either lack the attribute or open a
    plain file picker for it.
  - **Dialogs**: shadcn `Dialog` already limits width to `calc(100% - 2rem)`. Inputs use
    `text-base` below `md`, which is at least 16 px, so iOS does not zoom in on focus. Nothing
    to change, but Q6 checks it.
  - **Users and Settings**: their tables already sit in (Users) or move into (app passwords) an
    `overflow-x-auto` container, so only the table scrolls sideways and the page does not
    (FR-003). The headers' `flex-wrap` already stacks buttons under titles.
  - **Sign-in and setup**: these are single-column cards already. Q5 checks them at 360 px.
- **Rationale**: This is the smallest set of changes that meets FR-003 and the spec's dialog
  and folder-upload edge cases. Per the spec's assumptions, Users and Settings do not get a
  list layout.

## R10. Testing

- **Decision**:
  - **Component tests (Vitest, Testing Library, jsdom)**: these are the acceptance tests and are
    written first (Principle V). A test helper `setViewport("narrow" | "wide")` stubs
    `window.matchMedia` and `innerWidth`, generalizing the stub already in `Admin.test.tsx`.
    Suites:
    - `FileListNarrow`: rows, tap to open, actions menu, sort control, long-press with fake
      timers and pointer events, the click after a long press is swallowed, keyboard access.
    - `Files` narrow: the selection bar, and switching narrow ↔ wide keeps folder, sort and
      selection.
    - `TrashNarrow`: rows and restore/delete.
    - `AppLayout`: the menu closes on narrow and not on wide.
    - `useBackToClose`: with a memory router and `history` events.
    The existing `FileList.test.tsx` runs unchanged, which checks that the wide table did not
    change.
  - **Size and layout checks**: jsdom does no layout, so pixel sizes (SC-004), the absence of
    sideways scrolling at 360–767 px (SC-003) and the first render of a 10,000-entry folder
    (SC-007) are checked by hand following [quickstart.md](./quickstart.md): browser devtools
    device mode plus one real iPhone and one real Android phone. Component tests check that
    the narrow rows use the size classes from R8.
- **Rationale**: This follows the MVP's frontend testing approach (Vitest only) with no new
  dependency. Browser automation (Playwright) would automate the pixel checks, but adds a large
  dependency and browser downloads to the nix dev shell for a handful of measurements
  (Principle I). It can be reconsidered if the UI gains more responsive work.
- **Alternatives considered**: Playwright with device emulation (rejected for now, see above).
  Visual snapshot tests (fragile, and they also need a real browser).
