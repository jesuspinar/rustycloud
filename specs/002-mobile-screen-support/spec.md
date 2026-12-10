# Feature Specification: Mobile Screen Support

**Feature Branch**: `002-mobile-screen-support`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "lets add more features - Mobile screen support - Switch from table view to list view - Make the text and icons for the items larger - The side menu closes after selecting an item"

## User Scenarios & Testing *(mandatory)*

Today the web interface is designed for desktop screens. On a phone, the file list is a
three-column table with small text and icons. Item actions are only reachable by right-clicking,
and items open by double-clicking. Neither works well with a finger. The side menu covers the
page on a phone and stays open after a page is chosen.

In this spec, a **narrow screen** is a browser viewport narrower than 768 CSS pixels: phones in
either orientation and small tablets in portrait. Screens at least that wide keep today's
desktop layout unchanged.

### User Story 1 - Browse and manage files as a list on a phone (Priority: P1)

A user opens rustycloud in their phone's browser. Their files show as a single-column list.
Each item takes one row: an icon, the name, and a short line underneath with the size and
last-modified date. They tap a folder to open it and tap a file to download it. Each item has
its own actions button, which opens the same actions available on desktop: download as ZIP for
folders, rename, move, copy and move to trash. They can change the sort order from a control
above the list, because a list has no column headers to tap.

**Why this priority**: This is the core of mobile support. Without it, the main screen of the
product cannot be used on a phone. On its own it already gives a usable mobile file manager.

**Independent Test**: On a 390-pixel-wide screen, open a folder with files and subfolders.
Confirm that the list layout appears. Open a subfolder by tapping it, download a file by tapping
it, then rename, move and trash an item using only its actions button. No step may need a mouse,
a keyboard, horizontal scrolling or zooming.

**Acceptance Scenarios**:

1. **Given** a signed-in user on a narrow screen, **When** they open any folder, **Then** its
   contents show as a single-column list. Each item shows its icon and full name (shortened with
   an ellipsis only when it doesn't fit), plus a second line with the size (files only) and the
   last-modified date. The page does not scroll sideways.
2. **Given** the list on a narrow screen, **When** the user taps a folder, **Then** that folder
   opens. **When** they tap a file, **Then** the file downloads, as a desktop double-click does.
3. **Given** an item in the list, **When** the user taps its actions button, **Then** a menu
   opens with every action the desktop right-click menu offers for that item, and each action
   works as it does on desktop.
4. **Given** the list on a narrow screen, **When** the user picks a different sort option (name,
   size or modified date, ascending or descending), **Then** the list reorders. As on desktop,
   folders stay first.
5. **Given** the trash on a narrow screen, **When** the user opens it, **Then** trashed items
   also show as a list. Each item shows its name, original location and the date it will be
   deleted permanently, with restore and delete-permanently actions reachable by tapping.
6. **Given** a screen at least 768 pixels wide, **When** the user opens a folder or the trash,
   **Then** the existing table layout appears, unchanged.

---

### User Story 2 - Readable, easy-to-tap items (Priority: P2)

On a phone, item names and icons are large enough to read at arm's length without zooming. Each
item is a tall enough target that the user rarely taps the wrong one.

**Why this priority**: The list from Story 1 still works with small text. Larger text and touch
targets make it comfortable and cut down on mistaps, especially before a destructive action like
moving to trash.

**Independent Test**: On a 390-pixel-wide screen, measure an item row, its name text, its icon
and its actions button against the minimum sizes in FR-008 and FR-009. Tap through 20 items in a
row and confirm each tap lands on the intended item.

**Acceptance Scenarios**:

1. **Given** the file or trash list on a narrow screen, **When** it is shown, **Then** item names
   use at least the browser's default body text size (16 CSS pixels). Item icons are at least 24
   CSS pixels.
2. **Given** an item on a narrow screen, **When** the user taps anywhere on its row other than
   the actions button, **Then** the tap counts as a tap on that item. Each row, and each actions
   button, is at least 44 × 44 CSS pixels.
3. **Given** a user who has raised their browser or system text size, **When** they view the
   list, **Then** the text scales up with it and stays readable without overlapping.

---

### User Story 3 - Select several items on a phone (Priority: P3)

A user wants to move this week's photos into another folder. They long-press the first photo,
and the list switches to selection mode: a checkbox shows on every item, and a bar shows the
number selected and the actions for the selection. They tap the other photos to add them,
choose "Move to…" from the bar, and pick the destination. Afterwards, selection mode ends.

**Why this priority**: Without it, the list from Story 1 handles everything one item at a time.
That works, but it's slow for tidying many files from a phone. This builds on Story 1 and adds
the bulk actions desktop users already have with Ctrl- and Shift-click.

**Independent Test**: On a narrow screen, long-press an item, tap four more, then move all five
to another folder in one action, and confirm that all five arrived. Repeat with move to trash.
Confirm that leaving selection mode without acting leaves every item unchanged.

**Acceptance Scenarios**:

1. **Given** the file list on a narrow screen, **When** the user long-presses an item, **Then**
   selection mode starts with that item selected. Every item shows a checkbox, and a bar shows
   the number selected and the actions available for the selection.
2. **Given** selection mode, **When** the user taps an item, **Then** it is added to or removed
   from the selection instead of opening.
3. **Given** a selection of several items, **When** the user chooses an action from the bar,
   **Then** it applies to every selected item, exactly as the same action on a desktop
   multi-item selection would, and selection mode ends when the action finishes.
4. **Given** selection mode, **When** the user deselects the last item, taps the bar's close
   button, or uses the browser's back gesture, **Then** selection mode ends with nothing changed.
5. **Given** a screen at least 768 pixels wide, **When** the user works with the file list,
   **Then** selection works as before (click, Ctrl-click, Shift-click and keyboard), with no
   checkboxes or long-press behavior added.

---

### User Story 4 - Side menu closes after choosing a page (Priority: P4)

On a phone, the user opens the side menu, taps "Trash", and the menu closes on its own, showing
the trash. They don't need a second tap to dismiss it.

**Why this priority**: It's a small fix with a big effect on how the app feels. Without it,
every page change takes an extra tap. Everything still works without it, so it ranks after the
list layout and sizing.

**Independent Test**: On a narrow screen, open the side menu and choose each entry in turn
(Files, Trash, Settings and, for administrators, Users). After each choice, confirm that the
menu has closed and the chosen page shows.

**Acceptance Scenarios**:

1. **Given** the side menu is open on a narrow screen, **When** the user taps any navigation
   entry, **Then** the menu closes and the chosen page shows.
2. **Given** the side menu is open on a narrow screen, **When** the user taps the entry for the
   page they are already on, **Then** the menu closes and the page stays as it was.
3. **Given** the side menu is open on a narrow screen, **When** the user taps outside it or uses
   the browser's back gesture, **Then** the menu closes without changing page.
4. **Given** a screen at least 768 pixels wide, **When** the user chooses a navigation entry,
   **Then** the side menu stays in whatever state (expanded or collapsed) it was in before.

---

### Edge Cases

- **Rotating or resizing across 768 pixels**: the layout switches between list and table without
  a reload. The current folder, the sort order and any selection are kept.
- **Very long names**: the name is shortened with an ellipsis in the row, and the full name can
  be read without leaving the list, for example in the actions menu's title.
- **Large folders**: a folder with 10,000 entries still shows its first items within 2 seconds
  on a phone and scrolls smoothly (the same target as SC-004 of the MVP).
- **Empty folder or empty trash**: the existing empty-state messages show and fit the screen.
- **Folder upload**: many phone browsers cannot pick a whole folder. Where the browser does not
  support it, the "Folder…" upload option is hidden or explains that it is not supported, rather
  than doing nothing.
- **Dialogs** (rename, move, copy, conflicts, confirmations): these fit within a narrow screen
  and stay usable when the on-screen keyboard is open.
- **Keyboard and screen-reader users on a narrow screen**: every item and its actions button can
  still be reached and used with a keyboard, and the list announces itself as a list of files
  with each item's name.
- **Selection mode and other gestures**: a long-press does not also open the browser's own
  text-selection or link menu. Scrolling a list in selection mode does not change the selection.
  If the folder's contents change while items are selected (for example after a refresh),
  items that no longer exist are dropped from the selection.
- **The side menu while a dialog or upload is in progress**: choosing a page from the menu closes
  the menu as usual. Uploads continue as they do today when changing page.

## Requirements *(mandatory)*

### Functional Requirements

**Layout**

- **FR-001**: On a narrow screen, the file list and the trash list MUST show items as a
  single-column list instead of a table. On wider screens the current table layouts MUST stay
  unchanged.
- **FR-002**: Each item in the file list MUST show its icon, its name, and a secondary line with
  its size (files only) and last-modified date. Each item in the trash list MUST show its name,
  its original location, and the date it will be deleted permanently.
- **FR-003**: On a narrow screen, every signed-in page (Files, Trash, Settings, Users) and the
  sign-in and first-run setup pages MUST fit the screen width without the page itself scrolling
  sideways at widths down to 360 CSS pixels.
- **FR-004**: Switching between narrow and wide layouts (rotation or window resize) MUST happen
  without reloading, and MUST keep the current folder, sort order and selection.

**Interaction on narrow screens**

- **FR-005**: Outside selection mode, tapping an item MUST open it: folders are entered, files
  are downloaded. Each item MUST have a visible actions button that opens every action available
  for it on desktop.
- **FR-006**: Long-pressing an item in the file list MUST start a selection mode. In it, every
  item shows a checkbox, tapping an item toggles its selection, and a bar shows the number of
  selected items and the actions desktop offers for a multi-item selection. An action applies to
  all selected items and ends selection mode when it finishes. Selection mode MUST also end when
  the last item is deselected, when the bar's close button is tapped, or on the browser's back
  gesture, without changing anything.
- **FR-007**: The list MUST offer a sort control with the same options as the desktop columns
  (name, size, modified date, each ascending or descending). Folders MUST stay listed before
  files.

**Sizing**

- **FR-008**: On a narrow screen, item names MUST be at least 16 CSS pixels and item icons at
  least 24 CSS pixels.
- **FR-009**: On a narrow screen, every item row and every item actions button MUST be a tap
  target of at least 44 × 44 CSS pixels.
- **FR-010**: Text sizes MUST follow the user's browser or system text-size setting, so that
  larger settings make the list text larger.

**Side menu**

- **FR-011**: On a narrow screen, choosing any entry in the side menu MUST close the menu,
  including when the entry is the current page.
- **FR-012**: On a narrow screen, the side menu MUST also close when the user taps outside it or
  goes back.
- **FR-013**: On wider screens, choosing an entry MUST NOT change whether the side menu is
  expanded or collapsed.

**Unchanged behavior**

- **FR-014**: The mobile layout MUST NOT add, remove or change any file operation, permission or
  server behavior. It only changes how existing actions are presented and reached.
- **FR-015**: On a narrow screen, all existing keyboard and screen-reader access to the file list
  MUST keep working (moving between items, opening, renaming and deleting by keyboard).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: On a 390-pixel-wide phone screen, a user can open a subfolder, download a file,
  rename a file and move an item to the trash, using touch only, in under 1 minute in total and
  without zooming or scrolling sideways.
- **SC-002**: On a phone, a user can move 10 items from one folder to another in one action, in
  under 45 seconds, using touch only.
- **SC-003**: At every width from 360 to 767 CSS pixels, no signed-in page scrolls sideways.
- **SC-004**: Every item row and actions button measures at least 44 × 44 CSS pixels, item names
  at least 16 CSS pixels and icons at least 24 CSS pixels on narrow screens (100% of rows
  checked).
- **SC-005**: Reaching any page from the side menu takes exactly two taps on a narrow screen
  (open menu, choose page), down from three today.
- **SC-006**: In a test of 20 consecutive taps on items in the list, at least 19 land on the
  intended item.
- **SC-007**: A folder of 10,000 entries shows its first items in under 2 seconds on a mid-range
  phone and scrolls without visible stutter.
- **SC-008**: On screens at least 768 pixels wide, the file list, trash and side menu look and
  behave exactly as before this feature (no visual or behavioral change found in a side-by-side
  check).

## Assumptions

- "Mobile screen support" means the existing web interface used in a phone's browser. A native
  mobile app is out of scope, as in the MVP. Phones can also keep using WebDAV apps.
- The narrow-screen cutoff is 768 CSS pixels, the same width at which the side menu already
  turns into an overlay today. Below it the list layout is used automatically. There is no
  manual switch between table and list views.
- Larger text and icons apply to narrow screens only. Desktop sizes stay as they are.
- On a phone, a tap opens an item, replacing the desktop double-click, and a long-press starts
  multi-item selection (decided 2026-12-10). Desktop click-to-select and double-click-to-open
  stay unchanged. Selection mode applies to the file list only. The trash keeps per-item
  restore and delete on phones.
- The Users (admin) and Settings pages need to fit narrow screens (FR-003) but do not get a
  redesigned list layout in this feature. Their tables or forms may wrap or stack.
- Supported phone browsers are current Safari on iOS and current Chrome and Firefox on Android,
  matching the MVP's current-browser target.
- No server, API, storage or data changes are needed. This feature only touches the web
  interface.
- The minimum sizes (16 px text, 24 px icons, 44 px tap targets) follow widely used mobile and
  accessibility guidelines.
