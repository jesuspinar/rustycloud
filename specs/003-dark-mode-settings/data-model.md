# Data Model: Dark Mode Support

**Feature**: 003-dark-mode-settings | **Date**: 2026-12-10

This feature adds no server-side data, database tables, API fields or export content. All state
lives in the browser.

## Appearance choice

What the person picked for this browser.

| Field | Values | Default | Where it lives |
|-------|--------|---------|----------------|
| `choice` | `"system"` (shown as *Match device*), `"light"`, `"dark"` | `"system"` | `localStorage["rustycloud.appearance"]`, with an in-memory fallback |

**Validation**:
- Read: any value other than the three above (absent, empty, damaged, from a future version) is
  treated as `"system"`. A read that throws is also treated as `"system"`.
- Write: only the three values are ever written. If the write throws, the value is kept in
  memory for this page only (spec edge case: private browsing).
- Choosing *Match device* writes `"system"` instead of removing the key, so the stored state is
  always explicit after the first choice.

**Scope**: one per browser profile and origin. Not linked to any account. Not sent to the
server (FR-014).

## Device setting

Read-only input from the browser: whether `(prefers-color-scheme: dark)` matches.

| Field | Values | Notes |
|-------|--------|-------|
| `deviceDark` | `true`, `false` | `false` when the browser reports no preference or `matchMedia` is unavailable (FR-004) |

May change at any time. A `change` event is delivered to listeners.

## Resolved appearance (derived)

`appearance = choice === "system" ? (deviceDark ? "dark" : "light") : choice`

It is never stored. It is recomputed on load, on choice change, on device change (only while
`choice === "system"`), and on a `storage` event from another tab.

### Effects of applying an appearance

| Appearance | `<html>` class `dark` | `<html>` `style.colorScheme` | `<meta name="theme-color">` content |
|------------|----------------------|-----------------------------|-------------------------------------|
| light | absent | `light` | `#ffffff` |
| dark | present | `dark` | `#0a0a0a` |

The `color-scheme` CSS rules in `index.css` give the same values. The inline style set by the
script just makes the value correct before the stylesheet has been parsed.

## State transitions

```text
                 choose Light / Dark / Match device (Settings, this tab)
                 storage event (another tab)
        ┌──────────────────────────────────────────────────┐
        ▼                                                  │
   [choice = system] ──device change──▶ re-resolve, apply  │
   [choice = light ] ──device change──▶ (ignored)          │
   [choice = dark  ] ──device change──▶ (ignored)          │
        └──────────────────────────────────────────────────┘
```

Every transition ends with *resolve → apply*. Applying is idempotent.
