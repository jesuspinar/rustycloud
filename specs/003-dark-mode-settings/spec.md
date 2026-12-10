# Feature Specification: Dark Mode Support

**Feature Branch**: `003-dark-mode-settings`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "Device dark mode support in settings"

## User Scenarios & Testing *(mandatory)*

Today the web interface always shows a light appearance. People who set their phone or computer
to dark mode, or whose device switches to dark automatically in the evening, get a bright white
page that does not match the rest of their device. There is no way to change this.

In this spec, the **appearance** is either *light* or *dark*. The **device setting** is the
light or dark preference that the person's operating system or browser reports. The
**appearance choice** is what the person picks in Settings: *Match device*, *Light* or *Dark*.

### User Story 1 - The interface follows the device's dark mode (Priority: P1)

A person whose phone or computer is set to dark mode opens rustycloud. Without changing
anything, every page shows the dark appearance: the sign-in page, the file list, Trash,
Settings and Admin. When their device switches between light and dark (by hand or on a
schedule), an open rustycloud page switches with it, without a reload and without losing what
they were doing.

**Why this priority**: This is the core of the request and works for everyone with no action
needed. It alone delivers most of the value: rustycloud stops being the one bright window on a
dark device.

**Independent Test**: Set the device to dark mode and open rustycloud in a fresh browser
profile; every page appears dark. Switch the device to light while a page is open; the page
turns light within a moment and any open dialog, upload or typed text is kept.

**Acceptance Scenarios**:

1. **Given** the device setting is dark and the person has never made an appearance choice,
   **When** they open any rustycloud page, **Then** the page shows the dark appearance.
2. **Given** the device setting is light and the person has never made an appearance choice,
   **When** they open any rustycloud page, **Then** the page shows the light appearance.
3. **Given** a rustycloud page is open with an upload in progress and a dialog open, **When**
   the device setting changes from light to dark, **Then** the page switches to dark within one
   second, the upload continues and the dialog stays open with its contents.
4. **Given** the device setting is dark, **When** a page loads, **Then** the light appearance
   is never shown first, not even briefly.

---

### User Story 2 - Choose light or dark in Settings (Priority: P2)

A person wants rustycloud to look different from the rest of their device: for example, their
laptop is dark but they prefer reading file names on a light background. In Settings they find
an Appearance section with three options: *Match device* (selected by default), *Light* and
*Dark*. Picking one changes the appearance right away, with no save button. The choice is
remembered on that browser the next time they open rustycloud, including on the sign-in page
after they sign out.

**Why this priority**: It covers people whose preference differs from their device, and
devices that do not report a preference. It builds on Story 1, which already makes the
default useful.

**Independent Test**: With the device in dark mode, open Settings, choose *Light*; the page
turns light at once. Reload, sign out, and close and reopen the browser; rustycloud stays
light. Choose *Match device*; the page turns dark again.

**Acceptance Scenarios**:

1. **Given** the person is on the Settings page, **When** they view it, **Then** they see an
   Appearance section with the options *Match device*, *Light* and *Dark*, and exactly one is
   shown as selected.
2. **Given** *Match device* is selected and the device setting is dark, **When** the person
   chooses *Light*, **Then** the whole interface shows the light appearance immediately.
3. **Given** the person chose *Dark*, **When** they reload the page, sign out, or close and
   reopen the browser, **Then** every page, including the sign-in page, shows the dark
   appearance.
4. **Given** the person chose *Light*, **When** the device setting changes to dark, **Then**
   rustycloud stays light.
5. **Given** the person chose *Dark*, **When** they choose *Match device*, **Then** the
   appearance follows the device setting again, including later changes to it.
6. **Given** two rustycloud tabs are open in the same browser, **When** the person changes the
   appearance choice in one tab, **Then** the other tab shows the new appearance without being
   reloaded.

---

### User Story 3 - Everything is readable in the dark appearance (Priority: P3)

A person uses rustycloud in the dark appearance for everyday work: browsing folders, uploading,
renaming, using menus, dialogs, the storage usage meter, error messages and the Admin page. All
of it is readable and nothing is left with a white background or dark-on-dark text. Their
photos and other file previews keep their real colors.

**Why this priority**: Stories 1 and 2 switch the appearance; this story makes sure the dark
appearance is complete and comfortable rather than half-finished. It is a quality bar on the
other two rather than a separate capability.

**Independent Test**: In the dark appearance, walk through every page and open every kind of
menu, dialog, notice and progress indicator; check each against the contrast requirement and
confirm none shows a light surface.

**Acceptance Scenarios**:

1. **Given** the dark appearance is active, **When** the person opens any page, menu, dialog,
   notice, form or progress indicator, **Then** it uses dark surfaces and its text and icons
   meet the contrast requirement in FR-009.
2. **Given** the dark appearance is active, **When** a form shows a validation error or the
   storage meter shows a near-full warning, **Then** the warning stands out as clearly as it
   does in the light appearance.
3. **Given** the dark appearance is active on a phone, **When** the page is shown, **Then** the
   browser's own interface areas that a site can color (such as the address bar on mobile
   browsers) match the dark appearance.
4. **Given** the dark appearance is active, **When** the person tabs through the page with a
   keyboard, **Then** the focused element is clearly visible.

---

### Edge Cases

- The browser or device does not report a light/dark preference: *Match device* shows the
  light appearance.
- The browser does not allow the site to store the choice (for example some private browsing
  modes): the chosen appearance applies until the page is closed, then rustycloud falls back to
  *Match device*. No error is shown.
- A stored choice is missing, damaged or has an unknown value: rustycloud treats it as
  *Match device*.
- The person signs out or another person signs in on the same browser: the appearance choice
  stays, because it belongs to the browser, not to the account.
- The same person uses rustycloud on a phone and a laptop: each browser keeps its own choice;
  choosing *Dark* on the laptop does not change the phone.
- The first-run setup, sign-in and "page not found" pages are shown before or without signing
  in: they follow the same appearance rules as the rest of the interface.
- Third-party clients (WebDAV and others) are not affected; they have their own appearance.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The web interface MUST offer two appearances, light and dark, covering every page,
  menu, dialog, notice and form, on both wide and narrow screens.
- **FR-002**: The Settings page MUST include an Appearance section offering exactly three
  choices: *Match device*, *Light* and *Dark*, with the current choice shown as selected.
- **FR-003**: When no choice has been made, the system MUST behave as if *Match device* were
  chosen.
- **FR-004**: With *Match device*, the interface MUST show the appearance matching the device
  setting, and the light appearance when the device reports none.
- **FR-005**: With *Match device*, the interface MUST follow a change of the device setting
  within one second, without reloading the page and without losing open dialogs, typed input,
  selections or transfers in progress.
- **FR-006**: Changing the choice in Settings MUST take effect immediately, with no separate
  save step, and MUST NOT require a reload.
- **FR-007**: The choice MUST be remembered on that browser across reloads, sign-outs and
  browser restarts, and MUST apply on pages shown before sign-in.
- **FR-008**: When a page loads, the interface MUST show the correct appearance from the first
  visible frame; it MUST NOT briefly show the other appearance.
- **FR-009**: In both appearances, normal text MUST have a contrast ratio of at least 4.5:1
  against its background, and large text, icons, input borders and focus indicators at least
  3:1 (WCAG 2.1 level AA).
- **FR-010**: Warnings and errors (form errors, near-full storage, failed uploads) MUST remain
  visually distinct from normal content in the dark appearance.
- **FR-011**: The dark appearance MUST NOT alter the colors of user content: images shown from
  the person's files keep their original colors, and file-type icons stay recognizable.
- **FR-012**: Changing the choice in one tab MUST update other open rustycloud tabs in the same
  browser without a reload.
- **FR-013**: Where the browser supports it, the interface MUST tell the browser which
  appearance is active so that browser-drawn elements (scrollbars, form controls, mobile
  address bar) match it.
- **FR-014**: The appearance choice MUST be stored only in the person's browser. It MUST NOT
  require signing in, MUST NOT be sent to the server, and MUST NOT be part of the account
  export.

### Key Entities

- **Appearance choice**: The person's selection for one browser: *Match device*, *Light* or
  *Dark*. Kept in that browser only; not tied to an account. Absent means *Match device*.
- **Device setting**: The light or dark preference reported by the person's device or browser.
  Read-only to rustycloud; may change at any time; may be absent.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A person with a dark-mode device sees the dark appearance on 100% of pages on
  first visit, with zero setup steps.
- **SC-002**: A person can change the appearance from any page in at most 3 interactions
  (open Settings, choose an option), and the change is visible in under 1 second.
- **SC-003**: When the device switches between light and dark, an open page follows within
  1 second in 100% of tested browsers that report the device setting.
- **SC-004**: Across 20 consecutive page loads with a non-default appearance, the wrong
  appearance is visible in 0 of them.
- **SC-005**: 100% of text, icons and focus indicators audited across all pages, menus and
  dialogs meet the contrast ratios in FR-009 in both appearances.
- **SC-006**: Server memory use and page load time are unchanged within measurement noise
  compared with the release before this feature.

## Assumptions

- "Device dark mode support" means honoring the light/dark preference the operating system or
  browser already reports, plus a manual override in Settings. Per-user custom colors, accent
  colors, high-contrast themes and scheduled switching inside rustycloud are out of scope;
  devices already handle scheduling.
- The choice is per browser rather than per account, because different devices are often used
  in different lighting and the sign-in page must honor it before anyone signs in. This also
  keeps the feature entirely within the web interface with no new stored account data.
- The existing interface design already defines a dark color set that is not yet switched on;
  this feature completes and activates it rather than designing a new look.
- Supported browsers are the current versions of the major desktop and mobile browsers, which
  all report the device's light/dark preference.
- Any page added later, such as public share-link pages, is expected to follow the same rules;
  none exist today.
- Builds on the mobile layout from feature 002; the Appearance section must work on narrow
  screens like the rest of Settings.
