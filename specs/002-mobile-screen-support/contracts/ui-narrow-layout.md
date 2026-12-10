# UI Contract: Narrow Layout

**Feature**: [spec.md](../spec.md) | **Plan**: [plan.md](../plan.md) | **Date**: 2026-12-10

This is the user-facing contract for the web UI below 768 CSS pixels. Acceptance tests query by
the **roles and accessible names** given here, so these are fixed. Class names and markup
structure are not part of the contract. The HTTP API ([openapi.yaml](../../001-personal-cloud-mvp/contracts/openapi.yaml))
and WebDAV ([webdav.md](../../001-personal-cloud-mvp/contracts/webdav.md)) contracts are
unchanged.

## 1. Breakpoint

| Viewport width | Layout | Side menu |
|---|---|---|
| < 768 CSS px | narrow (this contract) | overlay sheet |
| ≥ 768 CSS px | wide: MVP layout, unchanged | docked, collapsible |

The switch happens live on resize or rotation, keeping folder, sort and selection (FR-004).

## 2. File list (narrow)

| Element | Role / name | Behavior |
|---|---|---|
| List container | `grid`, name "Files", `aria-multiselectable="true"` | Focusable. Same keyboard keys as wide (↑ ↓ Home End Enter Space Delete F2 Ctrl+A Escape), FR-015. |
| Item | `row`, `aria-selected` | Contains the two cells below. |
| Main cell | `gridcell` | Icon (≥ 24 px), name (≥ 16 px, ellipsis, full name in `title`), secondary line (size · date). The whole cell is the tap target. |
| Actions cell | `gridcell` holding a `button` named "Actions for {name}" | ≥ 44 × 44 px. Opens a `menu`. |
| Checkbox (selection mode only) | `checkbox` named "Select {name}", checked = selected | Shown in every row while selecting. Its tap area is the main cell. |
| Empty state | text "This folder is empty." | Unchanged. |

**Tap and press semantics**

| Gesture | Browse | Selecting |
|---|---|---|
| Tap main cell | folder: open. File: download | toggle selection |
| Long-press main cell (≥ 500 ms, ≤ 10 px move) | select item, enter Selecting | toggle selection |
| Tap actions button | open item menu | open item menu |
| Native long-press menu or text callout | suppressed | suppressed |

**Item menu** (`menu`; items are `menuitem`, in this order):
"Open" (folder) or "Download" (file) · "Download as ZIP" (folder only) · "Select" · separator ·
"Rename" · "Move to…" · "Copy to…" · separator · "Move to trash" (destructive).
The menu's label shows the item's full name.

## 3. Sort control (narrow)

A `button` named "Sort: {Name|Size|Modified}, {ascending|descending}". It sits in the toolbar
and opens a `menu` with `menuitemradio` items "Name", "Size", "Modified" and
"Ascending"/"Descending". Folders always sort first. It shares state with the wide column
headers.

## 4. Toolbar (narrow, Files page)

| Element | Role / name |
|---|---|
| Breadcrumbs | `navigation` "breadcrumb" (unchanged), on its own line |
| New folder | `button` "New folder" (icon only, label via `aria-label`) |
| Upload | `button` "Upload" (icon only). Menu items: "Files…", and "Folder…" only where folder picking works (research R9) |
| More actions | `button` "More actions" (unchanged) |
| Sort | see §3 |

## 5. Selection bar (narrow, Selecting only)

A `toolbar` named "Selection", fixed to the bottom edge, buttons ≥ 44 px:

| Control | Role / name | Enabled when |
|---|---|---|
| Close | `button` "Clear selection" | always. Clears the selection |
| Count | text "{n} selected" (live region, `aria-live="polite"`) | — |
| Download | `button` "Download" (single file) / "Download as ZIP" | ≥ 1 |
| Rename | `button` "Rename" | exactly 1 |
| Move | `button` "Move" | ≥ 1 |
| Copy | `button` "Copy" | ≥ 1 |
| Trash | `button` "Move to trash" | ≥ 1 |

These run the same handlers as the wide toolbar's selection buttons. After an action finishes,
the selection is cleared and Selecting ends. The upload queue panel sits above the bar while
it is shown.

## 6. Trash list (narrow)

| Element | Role / name | Behavior |
|---|---|---|
| List | `list` named "Trash" | — |
| Item | `listitem` | icon + name (≥ 16 px). Secondary lines: original location (truncated, full in `title`) and "Deleted permanently {date}" |
| Restore | `button` "Restore {name}" | ≥ 44 × 44 px. Same action as wide. |
| Delete | `button` "Delete {name} permanently" | ≥ 44 × 44 px. Same confirmation as wide. |
| Empty trash | `button` "Empty trash" (unchanged) | — |

## 7. Side menu (narrow)

| Event | Result |
|---|---|
| Tap the menu button (`button` "Toggle Sidebar", unchanged) | sheet opens, pushes one history entry |
| Tap a `link` in the menu (Files, Trash, Settings, Users) | sheet closes and the page shows. No extra history entry remains |
| Tap the link for the current page | sheet closes and the page stays |
| Tap outside, Escape, back gesture | sheet closes, page unchanged |

Wide screens: choosing a link never changes the expanded or collapsed state.

## 8. Other pages (narrow)

Settings, Users, Sign in and First-run setup do not scroll sideways at 360–767 px. A data table
on those pages may scroll sideways **inside** its own bordered container. Dialogs fit the screen
(at least 16 px from each edge), and their text inputs are at least 16 px so iOS does not zoom
on focus.

## 9. Size minimums (narrow)

| Thing | Minimum |
|---|---|
| Item name text | 16 CSS px (1 rem at default text size) |
| Item icon | 24 CSS px |
| Item row height, actions button, selection-bar buttons, trash buttons | 44 CSS px (tap area 44 × 44) |

All sizes are in `rem`, so they grow with the browser's text size setting (FR-010).
