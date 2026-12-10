# Feature Specification: Image and PDF Viewer

**Feature Branch**: `004-file-preview-viewer`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "Support for viewing images and PDF documents"

## Clarifications

### Session 2026-12-10

- Q: Should HEIC/HEIF photos (the iPhone default) be viewable? → A: No. Exclude HEIC/HEIF
  completely: no conversion and no viewing, in any browser; these files download when opened.
  (Converting them to JPEG on upload was considered and rejected.)
- Q: Must PDFs open inside rustycloud's own viewer on every device, including phones whose
  browsers cannot show PDFs in a page? → A: Yes. A PDF reader built into rustycloud is used on
  every supported browser and device, with the same controls everywhere; the browser's own PDF
  display is not used.
- Q: When someone opens a very large image, should the viewer load it straight away or warn
  first? → A: Images larger than 25 MB ask first, showing the size and offering *View anyway*
  or *Download*; smaller images open directly. PDFs are not affected.

## User Scenarios & Testing *(mandatory)*

Today, opening any file in the web interface downloads it. To look at a holiday photo or check a
scanned invoice, a person has to download it, find it in their device's downloads, and open it
in another app. On a phone this leaves a trail of copies in the downloads folder, and on a
shared computer it leaves private files behind.

In this spec, the **viewer** is a view inside the rustycloud web interface that shows one file
at a time over the file list. A **viewable file** is a file of a supported image or PDF type
(FR-002). **Opening** a file means the existing ways to open an item: clicking or double-clicking
it, pressing Enter on it, tapping it on a touch screen, or choosing *Open* from its menu.

### User Story 1 - Open an image or PDF to look at it (Priority: P1)

A person browsing their files opens a photo. Instead of downloading, the photo appears in the
viewer, scaled to fit the screen, with its name shown. They close the viewer and are back in the
same folder, at the same scroll position, with the same selection. They open a PDF invoice;
its pages appear in the viewer, sized to the width of the screen, and they scroll through all
of them while a page indicator shows "page 2 of 5". If they want the file itself, a Download
button in the viewer saves it exactly as the old Open did. Files of other types (a ZIP, a
spreadsheet) still download when opened, as before.

**Why this priority**: This is the core of the request. On its own it removes the
download-then-open round trip for the two most common things people want to look at, and stops
private files piling up in device downloads folders.

**Independent Test**: Upload a JPEG, a PNG and a multi-page PDF. Open each one: it is shown in
the viewer, not downloaded. Close the viewer: the folder is unchanged. Open a ZIP file: it
downloads as before.

**Acceptance Scenarios**:

1. **Given** a folder containing a photo, **When** the person opens the photo, **Then** the
   viewer shows the whole photo scaled to fit the available space without distortion, with the
   file name visible, and nothing is downloaded.
2. **Given** a folder containing a 5-page PDF, **When** the person opens it, **Then** the viewer
   shows its pages in order, sized to fit the viewer's width, they can scroll through all five
   pages, and a page indicator shows the current page and the total.
3. **Given** the viewer is open, **When** the person chooses *Download*, **Then** the file is
   saved to their device with the same name and identical contents as a normal download.
4. **Given** the viewer is open, **When** the person closes it (close button, Escape key, or the
   browser's Back button), **Then** they return to the same folder with the same scroll position
   and selection, and keyboard focus is on the file they were viewing.
5. **Given** a file that is not viewable, **When** the person opens it, **Then** it downloads
   exactly as it does today.
6. **Given** a photo taken with a phone held in portrait orientation, **When** it is opened,
   **Then** it is shown upright, as the camera recorded it.
7. **Given** the viewer is open on a file, **When** the person reloads the page or copies the
   page address into another tab of the same signed-in browser, **Then** the same file is shown
   in the viewer.

---

### User Story 2 - Step through the photos and documents in a folder (Priority: P2)

A person has a folder of 200 holiday photos. They open the first one and press the right arrow
key (or swipe left on their phone) to see the next, and keep going through the folder without
returning to the list. Folders and files that cannot be viewed are skipped. The order is the
same as the file list's current sort order, and the viewer shows where they are, for example
"12 of 200".

**Why this priority**: Looking through a set of photos is the most common reason to view images,
and opening and closing each one individually is slow. It builds on Story 1 and is not needed
for viewing a single file.

**Independent Test**: In a folder with five images, one PDF, one ZIP and one subfolder, sorted
by name, open the first image and go forward until the end: the viewer shows the five images
and the PDF in name order, skips the ZIP and the subfolder, and shows the position each time.
Go back to the start the same way.

**Acceptance Scenarios**:

1. **Given** the viewer shows a file that has a next viewable file in the folder, **When** the
   person presses the right arrow key, clicks the *Next* control, or swipes left on a touch
   screen, **Then** the viewer shows the next viewable file in the file list's current sort
   order.
2. **Given** the viewer shows a file that has a previous viewable file, **When** the person
   presses the left arrow key, clicks *Previous*, or swipes right, **Then** the viewer shows the
   previous viewable file.
3. **Given** the viewer shows the last viewable file in the folder, **When** the person views
   it, **Then** the *Next* control is unavailable and pressing the right arrow key does nothing;
   the same holds for *Previous* on the first file.
4. **Given** the folder contains folders and non-viewable files between viewable ones, **When**
   the person steps through, **Then** those items are skipped and the position indicator counts
   only viewable files.
5. **Given** the person stepped from file A to file D in the viewer, **When** they close the
   viewer, **Then** the folder is shown with focus on file D.

---

### User Story 3 - Zoom in to see detail (Priority: P3)

A person wants to read the small print on a scanned receipt or check whether a photo is in
focus. In the viewer they zoom in on an image up to its actual size and beyond, and drag (or
move with one finger) to look around it; on a phone they pinch to zoom. For a PDF they zoom in
and out, return to fit-width, and jump straight to a page by number.

**Why this priority**: Fit-to-screen already serves most viewing. Zooming matters for scans,
small text and photo detail, and is essential on phones, but it refines Stories 1 and 2 rather
than enabling them.

**Independent Test**: Open a 4000×3000 photo and zoom to actual size: one image pixel matches
one screen pixel and the person can pan to every corner. Pinch-zoom it on a phone. Open a
20-page PDF, zoom to 200%, jump to page 15, and return to fit-width.

**Acceptance Scenarios**:

1. **Given** an image is shown fitted to the screen, **When** the person uses the zoom controls,
   the mouse wheel with the zoom modifier, a double-click/double-tap, or a pinch gesture,
   **Then** the image zooms in around the pointer or gesture point, up to at least four times
   its actual size.
2. **Given** an image is zoomed in beyond the visible area, **When** the person drags it or
   moves one finger across it, **Then** the visible part moves and every edge of the image can
   be reached.
3. **Given** an image is zoomed in, **When** the person chooses *Fit* (or double-clicks /
   double-taps again), **Then** the whole image is shown fitted to the screen again.
4. **Given** a PDF is open, **When** the person zooms in or out, **Then** the pages are redrawn
   sharply at the new size (not a blurred enlargement), from 50% to at least 400%.
5. **Given** a 20-page PDF is open, **When** the person enters page number 15, **Then** the
   viewer shows the top of page 15 and the page indicator reads "15 of 20".
6. **Given** a zoomed-in image, **When** the person steps to the next file (Story 2), **Then**
   the next file is shown fitted to the screen.

---

### Edge Cases

- **A file has a viewable name but damaged or different contents** (for example a renamed text
  file called `photo.jpg`, or a truncated upload): the viewer shows a clear message that the
  file cannot be displayed, with a *Download* button. It does not show a broken-image icon or
  an endless loading state.
- **An image type the person's browser cannot display** (see FR-002): handled the same way as a
  damaged file, with the message saying the format cannot be shown in this browser.
- **Password-protected PDF**: the viewer asks for the document password, displays the PDF if
  it is correct, and lets the person try again or download if it is not. The password is never
  stored or sent to the server.
- **Very large images** (over 25 MB, for example a 150 MB panorama): the viewer asks before
  loading, offering *View anyway* or *Download* (FR-010a). If the person chooses *View anyway*
  and the browser still cannot display it, the normal "cannot be displayed" message appears.
- **Very large PDFs** (for example 500 pages, 200 MB): the viewer shows a loading indicator
  within a moment, shows the first page before the whole file has arrived, and stays
  responsive.
- **The file is deleted, moved or renamed elsewhere while it is open** (another device, a
  WebDAV client): the content already shown stays on screen; if it can no longer be loaded, the
  viewer says the file is no longer available. Stepping to next/previous uses the folder as it
  is now.
- **The session expires while the viewer is open**: the person is sent to sign in as on any
  other page, and after signing in returns to the same file in the viewer.
- **The viewer address is opened by someone not signed in, or signed in to a different
  account**: the file is not shown; they get the sign-in page or the same "not found" response
  as any other inaccessible file.
- **SVG images or PDFs that contain scripts, forms or links**: scripts and other active content
  never run. Links in a PDF may be followed only by an explicit click and open outside the
  rustycloud page, so the viewer and the person's session are never replaced.
- **Animated GIF or WebP**: the animation plays.
- **Transparent images** (PNG, SVG with no background): the image is shown on a backdrop that
  keeps transparent areas visibly distinct, so a black logo on a transparent background is not
  invisible.
- **Very small images** (an icon of 16×16 pixels): shown at actual size by default, not blown up
  to fill the screen.
- **Folder with a single viewable file**: *Next* and *Previous* are not shown or are unavailable.
- **Items in the Trash**: not opened in the viewer; Trash behavior is unchanged.
- **HEIC/HEIF photos**: not viewable in any browser; opening one downloads it, as today.
- **Narrow screens and touch devices**: the viewer fills the screen, all controls are reachable
  with a thumb, and the browser's Back gesture closes it, consistent with the mobile layout
  from feature 002.
- **Third-party clients** (WebDAV and others) are not affected.

## Requirements *(mandatory)*

### Functional Requirements

**Opening and closing**

- **FR-001**: Opening a viewable file in the web interface MUST show it in the viewer instead of
  downloading it. Opening any other file MUST download it as today.
- **FR-002**: Viewable files MUST include: JPEG, PNG, GIF (including animation), WebP
  (including animation), AVIF, BMP and SVG images, and PDF documents. A file is treated as
  viewable based on its name's extension, case-insensitively. Image types MAY be shown only
  when the person's browser can display them; otherwise the edge case for unsupported formats
  applies.
- **FR-003**: Every place that offers *Open* or *Download* for a single file (item menu, context
  menu, selection bar) MUST still offer *Download* for viewable files, so a viewable file can
  always be downloaded without opening the viewer.
- **FR-004**: The viewer MUST show the file's name and offer *Download* and *Close*. *Download*
  MUST save the file with its original name and identical contents.
- **FR-005**: The viewer MUST close with its *Close* control, the Escape key, and the browser's
  Back button or Back gesture. After closing, the folder MUST be shown with the same scroll
  position and selection as before opening, with keyboard focus on the last file viewed.
- **FR-006**: The viewer MUST have its own page address, so that reloading the page or opening
  the address in another tab of the same signed-in browser shows the same file in the viewer.

**Showing images**

- **FR-007**: Images MUST be shown whole, scaled down to fit the available space while keeping
  their proportions. Images smaller than the available space MUST be shown at actual size, not
  enlarged.
- **FR-008**: Images MUST be shown upright according to the orientation recorded by the camera.
- **FR-009**: Images MUST be shown in their original colors in both the light and dark
  appearance (feature 003), on a backdrop that keeps transparent areas visibly distinct from
  the image.
- **FR-010**: Animated GIF and WebP images MUST play their animation.
- **FR-010a**: When an image file is larger than 25 MB, the viewer MUST NOT start loading it
  automatically. Instead it MUST show the file name and size with two choices, *View anyway*
  and *Download*. This applies equally when the image is reached by moving to the next or
  previous file. Images of 25 MB or less MUST load without this step. PDFs are not subject to
  this limit.

**Showing PDFs**

- **FR-011**: PDFs MUST be shown as pages in reading order, fitted to the viewer's width by
  default, with vertical scrolling through all pages. PDFs MUST be shown by rustycloud's own
  built-in reader, with the same controls and behavior (FR-011 to FR-015, FR-020) on every
  supported browser and device, including those that cannot display PDFs inside a page on
  their own. The browser's own PDF display MUST NOT be used.
- **FR-012**: The viewer MUST show the current page number and the total page count while a PDF
  is open, and MUST let the person go to a page by entering its number.
- **FR-013**: The first page of a PDF MUST be displayed before the entire file has been
  received, and pages far from the visible area MAY be drawn only when the person scrolls near
  them.
- **FR-014**: Text in PDFs that contain text (not scanned images) MUST be selectable and
  copyable.
- **FR-015**: For password-protected PDFs, the viewer MUST ask for the document password, MUST
  allow retrying after a wrong password, and MUST NOT store or transmit the password.

**Moving between files**

- **FR-016**: While the viewer is open, the person MUST be able to move to the next and previous
  viewable file in the same folder, in the file list's current sort order, using on-screen
  controls, the left and right arrow keys, and horizontal swipes on touch screens. Folders and
  non-viewable files MUST be skipped.
- **FR-017**: The viewer MUST show the current file's position among the folder's viewable
  files (for example "12 of 200"). Moving past the first or last viewable file MUST NOT be
  possible and MUST NOT wrap around.
- **FR-018**: Moving to another file MUST NOT add a new entry to the browser history for each
  step; a single Back MUST close the viewer.

**Zooming**

- **FR-019**: Images MUST support zooming from fit-to-screen up to at least four times actual
  size, using on-screen controls, the mouse wheel with the platform zoom modifier,
  double-click/double-tap, and pinch gestures; and panning by dragging or one-finger movement
  when zoomed in. A *Fit* action MUST return to the fitted view.
- **FR-020**: PDFs MUST support zoom levels from 50% to at least 400%, plus *Fit width*, and
  pages MUST be redrawn sharply at each zoom level.
- **FR-021**: Moving to another file MUST reset the zoom to the default for that file.

**Errors and loading**

- **FR-022**: While a file is loading, the viewer MUST show a loading indicator within
  0.5 seconds of opening.
- **FR-023**: When a file cannot be displayed (damaged contents, contents that do not match the
  name, a format the browser cannot show, or the file is no longer available), the viewer MUST
  show a message saying so in plain language, with *Download* offered where the file still
  exists. It MUST NOT show an indefinite loading state.

**Security and privacy**

- **FR-024**: Viewing MUST require the same signed-in access as downloading. A person MUST only
  be able to view files in their own storage, and the viewer's address MUST NOT grant access to
  anyone else.
- **FR-025**: Content of a viewed file MUST NEVER run as code with the person's session or
  within the rustycloud page: scripts in SVG images and scripts, actions or forms in PDFs MUST
  NOT execute, and no viewed file may read or change the rustycloud page, its stored data, or
  the person's session. This MUST hold for files whose contents are crafted to look like a
  different type than their name suggests, and MUST be covered by tests.
- **FR-026**: Links inside a PDF MUST only be followed on an explicit click, and MUST open
  outside the rustycloud page (for example in a new tab) without giving the destination any
  access to the rustycloud page.
- **FR-027**: Viewing a file MUST NOT leave a copy in the device's downloads folder, and MUST
  NOT change the file, its modification time, or the person's storage usage.
- **FR-028**: File contents and document passwords MUST NOT be written to server logs.

**Accessibility and devices**

- **FR-029**: All viewer functions MUST be usable with a keyboard alone, the viewer MUST keep
  keyboard focus inside it while open, and assistive technology MUST announce the file name,
  the position in the folder and, for PDFs, the current page.
- **FR-030**: The viewer MUST work on narrow and touch screens as defined in feature 002, filling
  the screen with all controls reachable and at least 44×44 CSS pixels in size.
- **FR-031**: The viewer's controls MUST follow the active light or dark appearance (feature
  003) and meet its contrast requirements.
### Key Entities

- **Viewable file**: A file in the person's storage whose name ends with a supported image or
  PDF extension (FR-002). Nothing new is stored about it; whether a file is viewable is decided
  from its name each time.
- **Viewer state**: Which file is shown, its zoom level and, for PDFs, the current page. Lives
  only in the open page and its address; not stored on the server and not part of the account
  export.
- **Folder sequence**: The ordered list of viewable files in the current folder, following the
  file list's current sort order. Used for next/previous and the position indicator.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A person can go from the file list to seeing a photo or the first page of a PDF in
  1 interaction (opening the file), compared with at least 3 today (open, find the download,
  open it in another app).
- **SC-002**: On a local network, a 10 MB photo is fully visible within 2 seconds of being
  opened, and the first page of a 50 MB, 300-page PDF is readable within 3 seconds.
- **SC-003**: Stepping to the next photo in a folder of 200 photos (each about 5 MB) shows it
  within 1 second on a local network, measured across 20 consecutive steps.
- **SC-004**: In a usability check with 5 people who have not seen the viewer, all 5 can open a
  photo, step to the next one, zoom in, download it and close the viewer without help.
- **SC-005**: 100% of a test set of malicious files (SVGs with scripts, PDFs with scripts or
  actions, HTML and script files renamed to image and PDF extensions) fail to run any code or
  access the person's session when opened in the viewer.
- **SC-006**: Viewing files adds no data to the device's downloads folder in 100% of tested
  browsers.
- **SC-007**: With 5 people viewing photos and PDFs at the same time on a device with 1 GB of
  RAM, the server stays within the project's resource budget and other transfers are not
  noticeably slowed.
- **SC-008**: All viewer functions are completed using only the keyboard in an accessibility
  check, and all viewer controls meet the contrast requirements of feature 003 in both
  appearances.
## Assumptions

- "Viewing" means looking at files inside the web interface. Editing, annotating, rotating and
  saving changes, printing from the viewer, PDF text search, slideshows, and video, audio,
  text or office-document previews are out of scope; people can download a file to use a
  full-featured app.
- Thumbnails in the file list are out of scope for this feature; the list keeps its current
  file-type icons.
- HEIC/HEIF (the default on many iPhones), TIFF and camera RAW files are out of scope and keep
  downloading when opened, in every browser, even those that could display HEIC. Showing them
  consistently would require converting files on the server, which conflicts with keeping the
  server small and usable on 1 GB devices (Principles I and II) and, if done on upload, with
  storing files exactly as uploaded (Principle III). Converting HEIC to JPEG on upload was
  considered and rejected (see Clarifications).
- Files are displayed from their original contents; the server does not create resized copies,
  previews or caches. Very large images are therefore transferred in full when viewed.
- Viewability is decided by file extension, which the web interface already has from the
  folder listing. Files without an extension, or with a misleading one, are handled by the error and security
  requirements rather than by inspecting contents in advance.
- Sharing is still out of scope (feature 001), so there is no public viewer for people without
  an account. A future share-link feature is expected to reuse the viewer under the same
  security rules.
- Trash items are not viewable; restoring a file first is an acceptable workaround.
- Supported browsers are the current versions of the major desktop and mobile browsers, as in
  features 002 and 003. Mobile browsers that cannot display PDFs inside a page on their own
  are covered by the built-in reader (FR-011). The larger download of the web interface and
  the larger executable that this brings are an accepted cost; the plan must justify the
  added component under Principle I.
- Builds on the existing download capability, which already supports reading part of a file,
  and on the mobile layout (feature 002) and appearance support (feature 003).
