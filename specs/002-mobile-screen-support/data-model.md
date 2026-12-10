# Data Model: Mobile Screen Support

**Feature**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md) | **Date**: 2026-12-10

This feature stores **no data**. It adds no database tables, files on disk, API fields or export
fields, and the MVP's [data model](../001-personal-cloud-mvp/data-model.md) and
[export schema](../001-personal-cloud-mvp/contracts/export.schema.json) are unchanged.

What follows is the **client-side view state** in the browser. It lives in React state and the
URL, and is lost on reload, as it is today.

## View state

| State | Owner | Type | Source of truth | Notes |
|---|---|---|---|---|
| **Layout** | read wherever needed | `"narrow" \| "wide"` | `useIsMobile()`: viewport < 768 CSS px | Derived, never stored (research R1). |
| **Current folder** | router | path string | URL (`/files/...`) | Unchanged from the MVP. |
| **Sort** | `Files.tsx` (moved up from `FileList`) | `SortState = { key: "name" \| "size" \| "modified"; dir: 1 \| -1 }` | React state | Default `{ key: "name", dir: 1 }`. Shared by both lists (research R2). Reset to the default only on reload, not on layout change or folder change (same as today's per-mount behavior, now kept across layout switches). |
| **Selection** | `Files.tsx` (unchanged) | `Set<string>` of entry names | React state | Cleared on folder change and after an action. Pruned to existing names after each reload (existing code). |
| **Selection mode** | — | boolean | Derived: `layout === "narrow" && selection.size > 0` | No state of its own (research R5). |
| **Side menu open (narrow)** | shadcn `SidebarProvider` | `openMobile: boolean` | React state | Closed by choosing an entry, tapping outside, Escape or back. |
| **Side menu expanded (wide)** | shadcn `SidebarProvider` | `open: boolean` + cookie | Existing | Not touched by this feature (FR-013). |
| **Overlay history entry** | `useBackToClose` | marker in `history.state` | Browser history | At most one entry per open overlay (research R6). |
| **Long-press gesture** | `useLongPress` (per row) | `{ timer, startX, startY, fired }` | refs | Transient. Never re-renders. |

## Fields shown per item (narrow layout)

Taken from the existing API types (`Entry`, `TrashEntry` in `frontend/src/api/types.ts`), with no
new fields:

| List | Primary line | Secondary line | Actions |
|---|---|---|---|
| Files | icon (folder/file) + `name` | `formatBytes(size)` · `formatDate(modified)` for files; `formatDate(modified)` for folders | actions button: Open/Download, Download as ZIP (folders), Select, Rename, Move to…, Copy to…, Move to trash |
| Trash | icon + `name` | `original_path` (truncated, full path in `title`) · "Deleted permanently " + `formatDate(expires_at)` | Restore, Delete permanently (existing buttons, 44 px targets) |

## State transitions

### Selection mode (narrow layout only)

```text
              long-press item / "Select" in item menu
   ┌────────┐ ────────────────────────────────────────▶ ┌───────────┐
   │ Browse │                                           │ Selecting │ ◀─┐ tap item: toggle
   └────────┘ ◀──────────────────────────────────────── └───────────┘ ──┘ (stays while ≥ 1 selected)
       ▲        last item deselected │ close button │ back gesture │
       │        action finished      │ folder change │
       │
   tap item: open (folder) / download (file)
```

- In **Browse**, a tap opens the item. In **Selecting**, a tap toggles the item.
- The actions button opens the per-item menu in both states. In **Selecting**, its actions apply
  to that item only, as the desktop context menu does for an item outside the selection.
- Crossing to the wide layout while **Selecting** keeps the selection, which shows as the
  desktop's highlighted rows. Crossing back shows **Selecting** again.

### Side menu (narrow layout only)

```text
   ┌────────┐  menu button  ┌──────┐
   │ Closed │ ────────────▶ │ Open │
   └────────┘ ◀──────────── └──────┘
        choose any entry (incl. current page) │ tap outside │ Escape │ back gesture
```

## Validation rules

- Long-press fires only after ≥ 500 ms held with ≤ 10 px of movement. Otherwise the gesture is a
  tap or a scroll (research R4).
- The click that follows a fired long-press is not treated as a tap.
- Selection holds names present in the current listing only (existing pruning on reload).
