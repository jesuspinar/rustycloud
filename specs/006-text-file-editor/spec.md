# Feature Specification: Text and Markdown Editor

**Feature Branch**: `006-text-file-editor`

**Created**: 2026-12-16

**Status**: Draft

**Input**: User description: "add a simple editor for .txt and .md files"

## User Scenarios & Testing *(mandatory)*

Today, opening a text file in the web interface downloads it. To fix a typo in a shopping list
or add a line to a notes file, a person has to download the file, edit it in another app, and
upload it again, choosing to replace the original. On a phone this is so awkward that people
don't do it. On a shared computer it leaves private notes in the downloads folder.

In this spec, the **editor** is a view inside the rustycloud web interface that shows one text
file over the file list and lets the person change and save it. An **editable file** is a file
whose name ends in `.txt` or `.md` (FR-002). **Opening** a file means the existing ways to open
an item, as defined in feature 004: clicking or double-clicking it, pressing Enter on it,
tapping it, or choosing *Open* from its menu. **Saving** writes the editor's text back to the
same file in the person's storage.

### User Story 1 - Open a text file and edit it (Priority: P1)

A person opens `shopping.txt`. Instead of downloading, the file's text appears in the editor
with its name shown, ready to type in. They add two lines and choose *Save* (or press
Ctrl+S / Cmd+S). The editor confirms the file is saved. When they close the editor, they are
back in the same folder, and the file's modification time and size in the list reflect the
change. If they close with unsaved changes, they are asked whether to discard them first. A
`.md` file opens the same way, showing the Markdown text as written.

**Why this priority**: This is the core of the request. On its own it removes the
download-edit-upload round trip for quick changes to notes and lists, on any device.

**Independent Test**: Upload `notes.txt` and `readme.md`. Open each: it is shown in the editor,
not downloaded. Change the text and save. Download the file: it contains exactly the edited
text. Open a ZIP file: it downloads as before.

**Acceptance Scenarios**:

1. **Given** a folder containing `notes.txt`, **When** the person opens it, **Then** the editor
   shows the file's full text with its name visible, the text can be edited straight away, and
   nothing is downloaded.
2. **Given** the editor shows a file, **When** the person changes the text and chooses *Save*
   or presses Ctrl+S (Cmd+S on Apple devices), **Then** the file in storage contains exactly the
   editor's text, the editor shows that the file is saved, and the person stays in the editor.
3. **Given** the editor has unsaved changes, **When** the person tries to close it (close button,
   Escape key, browser Back), reload the page, or leave the page, **Then** they are warned that
   changes will be lost and can either stay in the editor or discard the changes.
4. **Given** the editor has no unsaved changes, **When** the person closes it, **Then** it closes
   without a prompt and they return to the same folder with the same scroll position and
   selection, and keyboard focus is on the file they edited.
5. **Given** the person opened a file and made no changes, **When** they close the editor,
   **Then** the file in storage, its modification time and its contents are unchanged.
6. **Given** the editor shows a file, **When** the person reloads the page (with no unsaved
   changes) or opens the page address in another tab of the same signed-in browser, **Then**
   the same file is shown in the editor.
7. **Given** the editor is open, **When** the person chooses *Download*, **Then** the file as
   it is stored (not including unsaved changes) is saved to their device, exactly as a normal
   download.
8. **Given** a file that is not editable and not viewable (feature 004), **When** the person
   opens it, **Then** it downloads exactly as it does today.

---

### User Story 2 - Never lose someone else's changes (Priority: P2)

A person keeps `todo.md` open in the editor on their laptop. Meanwhile, their phone's sync app
uploads a newer version of the same file. When they choose *Save* on the laptop, rustycloud
does not silently overwrite the phone's version. It tells them the file was changed elsewhere
since they opened it and lets them choose: save their text as a separate copy next to the
original, replace the newer version anyway, or discard their text and load the newer version.

**Why this priority**: An editor that silently overwrites newer content would break the
project's promise that no version is silently lost (feature 001, FR-012). It matters as soon
as a person uses more than one device or tab, but Story 1 is usable without it on a single
device.

**Independent Test**: Open `todo.md` in the editor in one tab. In a second tab (or through
WebDAV), change and save the same file. Edit and save in the first tab: the save is refused
with the three choices. Try each choice and confirm that both texts survive unless the person
explicitly chose to replace or discard.

**Acceptance Scenarios**:

1. **Given** the person opened a file in the editor and it has since been changed by another
   tab, device or client, **When** they save, **Then** the save is refused, the file in
   storage keeps the other change, and the editor keeps the person's text and explains what
   happened.
2. **Given** a refused save, **When** the person chooses *Save as copy*, **Then** their text is
   saved as a new file in the same folder, with a name that keeps the extension and does not
   collide with an existing file, and the original file is untouched.
3. **Given** a refused save, **When** the person chooses *Replace*, **Then** the file in
   storage contains their text.
4. **Given** a refused save, **When** the person chooses *Discard and reload*, **Then** the
   editor shows the newer stored text and has no unsaved changes.
5. **Given** the file was deleted, moved or renamed elsewhere while open, **When** the person
   saves, **Then** the save does not recreate or overwrite anything silently. The editor says the
   file is no longer at that location and offers *Save as copy* in the original folder (if it
   still exists) or copying the text.

---

### User Story 3 - Create a new text or Markdown file (Priority: P2)

A person in their `Notes` folder chooses *New text file*, types the name `meeting 2026-12-16.md`,
and the editor opens on the new, empty file so they can start writing straight away.

**Why this priority**: Writing a new note is as common as editing one, and today it means
creating a file elsewhere and uploading it. It builds on Story 1's editor and is independent of
Story 2.

**Independent Test**: In an empty folder, choose *New text file* and enter `ideas.md`. The editor
opens on an empty `ideas.md`, which appears in the folder. Type text, save, close: the file
contains the text. Try to create `ideas.md` again: the name is refused.

**Acceptance Scenarios**:

1. **Given** a folder the person is viewing, **When** they choose *New text file*, **Then** they
   are asked for a name, pre-filled with a default name ending in `.txt` that does not collide
   with an existing item.
2. **Given** the name prompt, **When** the person enters a name ending in `.txt` or `.md` that is
   not taken, **Then** an empty file with that name is created in the current folder and opened
   in the editor.
3. **Given** the name prompt, **When** the person enters a name with no extension, **Then**
   `.txt` is added to the name.
4. **Given** the name prompt, **When** the person enters a name that already exists in the
   folder, or a name ending in another extension, **Then** the name is refused with a plain
   explanation and nothing is created or overwritten.

---

### User Story 4 - Preview Markdown formatting (Priority: P3)

A person writing `trip-plan.md` wants to check that their headings, lists and links look right.
They switch the editor to *Preview* and see the Markdown formatted (headings, bold text, lists,
links, code blocks, tables), then switch back to *Edit* to continue writing. On a wide screen
they can show the text and the preview side by side.

**Why this priority**: Markdown is readable as plain text, so editing works without a preview.
The preview is a convenience for checking the result, and builds on Story 1.

**Independent Test**: Open a `.md` file that contains headings, a bulleted list, a link, a code
block and a table. Switch to *Preview*: each is shown formatted. Edit the text without saving
and switch to *Preview* again: the preview reflects the unsaved text. Open a `.txt` file: no
preview control is offered.

**Acceptance Scenarios**:

1. **Given** a `.md` file in the editor, **When** the person chooses *Preview*, **Then** the
   current text (including unsaved changes) is shown formatted according to common Markdown
   (CommonMark plus tables, task lists and strikethrough).
2. **Given** the preview is shown, **When** the person chooses *Edit*, **Then** the text is shown
   again with the cursor where it was, and no changes are lost.
3. **Given** a wide screen, **When** the person chooses the side-by-side layout, **Then** the
   text and the preview are shown together, and the preview follows the text as they type.
4. **Given** a `.txt` file in the editor, **Then** no preview control is shown.
5. **Given** a preview containing a link, **When** the person clicks it, **Then** it opens
   outside the rustycloud page (for example in a new tab), and the editor and its unsaved text
   stay as they were.

---

### Edge Cases

- **File larger than 5 MB**: not opened in the editor; opening it downloads it, as today. The
  item menu offers no *Edit* for it.
- **File that is not valid UTF-8 text** (for example a Windows-1252 file, or a binary file
  renamed to `.txt`): the editor does not show garbled text or allow saving. It shows a plain
  message that the file cannot be edited here, with *Download*.
- **Line endings, trailing newline and byte-order mark**: saving keeps the file's existing line
  ending style (Windows or Unix), whether it ends with a newline, and any UTF-8 byte-order mark.
  A file saved without changes is byte-for-byte identical.
- **Empty file**: opens in the editor with an empty text area and can be saved.
- **Very long lines** (a single 100,000-character line): the editor stays responsive. Long lines
  wrap by default so no horizontal scrolling is needed.
- **Storage limit reached** (feature 001, FR-016): a save that would exceed the account's limit
  is refused with a plain message. The editor keeps the text so the person can free space and
  save again, or copy the text.
- **The session expires while editing**: unsaved text is not lost. The editor tells the person
  to sign in again. Once they have, they can save the same text without retyping it.
- **Network loss during save**: the editor says the save failed, keeps the text and unsaved
  state, and lets the person retry. A failed or interrupted save never leaves the stored file
  partly written or empty.
- **Same file open in two tabs of the same browser**: covered by Story 2. The second save is
  refused.
- **The editor address is opened by someone not signed in, or signed in to a different
  account**: the file is not shown. They get the sign-in page or the same "not found" response
  as any other inaccessible file.
- **Markdown containing raw HTML, scripts, or `javascript:` links**: in the preview, raw HTML is
  shown as text, not interpreted. Scripts never run, and unsafe link types are not clickable.
- **Markdown with images** (`![photo](holiday.jpg)` or an external URL): the preview does not
  load them. It shows the image's description text in their place, so viewing a preview never
  contacts another site.
- **Upper-case or mixed-case extensions** (`NOTES.TXT`, `Readme.Md`): treated as editable.
- **Files without an extension** (`README`, `LICENSE`) and other text types (`.log`, `.csv`,
  `.json`, `.markdown`): not editable in this feature; they keep their current behavior.
- **Items in the Trash**: not opened in the editor; Trash behavior is unchanged.
- **Narrow screens and touch devices**: the editor fills the screen, the on-screen keyboard does
  not hide the text being typed or the *Save* control, and the browser's Back gesture follows
  the unsaved-changes rule. This follows the mobile layout from feature 002.
- **Third-party clients** (WebDAV and others) are not affected, except that their saves and the
  editor's saves are protected against overwriting each other (Story 2).

## Requirements *(mandatory)*

### Functional Requirements

**Opening and closing**

- **FR-001**: Opening an editable file in the web interface MUST show it in the editor instead
  of downloading it, provided it meets FR-003. Files that are neither editable nor viewable
  (feature 004) MUST download as today.
- **FR-002**: Editable files MUST be those whose names end in `.txt` or `.md`, compared
  case-insensitively. Whether a file is editable MUST be decided from its name.
- **FR-003**: Editable files larger than 5 MB, or whose contents are not valid UTF-8 text, MUST
  NOT be editable in the editor. Files over the size limit MUST download when opened. Files
  that are not valid UTF-8 MUST show a plain message with *Download*.
- **FR-004**: Every place that offers *Download* for a single file MUST still offer it for
  editable files, so they can always be downloaded without opening the editor.
- **FR-005**: The editor MUST show the file's name, whether there are unsaved changes, and offer
  *Save*, *Download* and *Close*.
- **FR-006**: The editor MUST close with its *Close* control, the Escape key, and the browser's
  Back button or Back gesture. After closing, the folder MUST be shown with the same scroll
  position and selection as before opening, with keyboard focus on the edited file.
- **FR-007**: The editor MUST have its own page address, so that reloading the page or opening
  the address in another tab of the same signed-in browser shows the same file in the editor.

**Editing and saving**

- **FR-008**: The editor MUST show the file's full text as plain, editable text and MUST support
  the usual text editing of the person's browser and device: typing, selection, copy, cut,
  paste, undo and redo. Long lines MUST wrap.
- **FR-009**: Saving MUST happen only when the person asks for it: with the *Save* control or
  Ctrl+S (Cmd+S on Apple devices). The editor MUST NOT save automatically.
- **FR-010**: After a successful save, the stored file MUST contain exactly the editor's text,
  and the editor MUST show that there are no unsaved changes. The file's modification time and
  size MUST be updated, and the person's storage usage MUST reflect the new size.
- **FR-011**: Saving MUST preserve the file's existing line ending style, the presence or
  absence of a final newline, and any UTF-8 byte-order mark. Opening and closing a file
  without changes MUST NOT modify it in any way.
- **FR-012**: A save MUST either fully succeed or leave the stored file exactly as it was. An
  interrupted or failed save MUST NEVER leave a partly written or empty file.
- **FR-013**: When the editor has unsaved changes, closing it, reloading, leaving the page or
  signing out MUST first warn the person and let them stay or discard the changes.
- **FR-014**: When a save fails (network loss, expired session, storage limit, server error),
  the editor MUST say why in plain language, keep the person's text and unsaved state, and let
  them try again. After the person signs in again following an expired session, they MUST be
  able to save the same text without retyping it.

**Protecting newer changes**

- **FR-015**: A save MUST be refused when the stored file has changed since the editor loaded
  it, whether by another tab, device, or third-party client. The newer stored content MUST
  remain intact.
- **FR-016**: After a refused save, the editor MUST offer: *Save as copy* (save the text as a new
  file in the same folder, with a unique name that keeps the extension), *Replace* (overwrite
  the newer content after this explicit choice), and *Discard and reload* (load the newer
  content).
- **FR-017**: If the file no longer exists at its location when the person saves, the editor
  MUST NOT silently recreate it. It MUST explain that the file is gone and offer *Save as copy*
  in the original folder if that folder still exists.

**Creating files**

- **FR-018**: The person MUST be able to create a new text file in the folder they are viewing,
  by giving it a name. The name MUST be pre-filled with a default ending in `.txt` that does not
  collide with an existing item. A name without an extension MUST get `.txt` added.
- **FR-019**: Creating a file MUST refuse names that already exist in the folder, names with an
  extension other than `.txt` or `.md`, and names that are invalid for files in rustycloud. It
  MUST NEVER overwrite an existing item (feature 001, FR-008).
- **FR-020**: After creation, the new empty file MUST appear in the folder and open in the
  editor.

**Markdown preview**

- **FR-021**: For `.md` files, the editor MUST offer a *Preview* that shows the current text,
  including unsaved changes, formatted as CommonMark with tables, task lists and strikethrough.
  On wide screens it MUST also offer the text and preview side by side, with the preview
  updating as the person types. `.txt` files MUST NOT offer a preview.
- **FR-022**: Switching between editing and preview MUST NOT lose text, unsaved changes, or the
  cursor position.
- **FR-023**: Links in the preview MUST only open on an explicit click, and MUST open outside the
  rustycloud page without giving the destination any access to it. Images in Markdown MUST NOT
  be loaded; their description text is shown instead.

**Security and privacy**

- **FR-024**: Opening, editing, creating and saving MUST require the same signed-in access as
  uploading and downloading. A person MUST only be able to open, change or create files in
  their own storage. All file locations MUST be confined to that storage, including the name
  given for a new file or a copy. Path traversal attempts MUST be refused and covered by tests.
- **FR-025**: Nothing in an edited file's contents may run as code in the rustycloud page, in
  the editor or the Markdown preview: raw HTML MUST be shown as text, and scripts, event
  handlers and `javascript:` or similar link targets MUST NOT run. This MUST be covered by
  tests.
- **FR-026**: Editing a file MUST NOT leave a copy in the device's downloads folder, and MUST NOT
  store the file's text anywhere other than the person's storage and the open page.
  Amended by feature 007, FR-028: pending saves and offline copies may be kept in the
  browser's storage.
- **FR-027**: File contents MUST NOT be written to server logs.

**Accessibility and devices**

- **FR-028**: All editor functions MUST be usable with a keyboard alone. Assistive technology
  MUST announce the file name, the saved/unsaved state, and the outcome of each save.
- **FR-029**: The editor MUST work on narrow and touch screens as defined in feature 002. It
  MUST fill the screen, keep the text being typed and the *Save* control visible above the
  on-screen keyboard, and keep all controls at least 44×44 CSS pixels.
- **FR-030**: The editor and preview MUST follow the active light or dark appearance (feature
  003) and meet its contrast requirements.

### Key Entities

- **Editable file**: A file in the person's storage whose name ends in `.txt` or `.md`
  (FR-002), up to 5 MB, containing UTF-8 text. It is stored as an ordinary file. Nothing extra
  is stored about it.
- **Editor session**: The open file, the text being edited, whether it has unsaved changes, and
  which stored version of the file it was loaded from (used to detect changes made elsewhere).
  It lives only in the open page. It is not stored on the server and is not part of the account
  export.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A person can fix a typo in a stored text file in 3 interactions (open, edit, save),
  compared with at least 5 today (download, open in another app, edit, save, upload and choose
  replace).
- **SC-002**: On a local network, a 1 MB text file is shown in the editor ready to edit within 1
  second of being opened, and saving it completes within 1 second.
- **SC-003**: Typing in a 5 MB file shows each character without perceptible delay, under 50 ms
  per keystroke, on a mid-range phone and laptop.
- **SC-004**: In a test of 100 conflicting saves between the editor and a second tab or WebDAV
  client, no version is silently lost. Every refused save keeps both texts unless the person
  explicitly chooses *Replace* or *Discard and reload*.
- **SC-005**: In a test interrupting 50 saves at random points (network cut, server stop), the
  stored file is always either the complete old version or the complete new version. It is
  never partial or empty.
- **SC-006**: Opening and closing 100 varied text files without changes (Windows and Unix line
  endings, with and without final newline or byte-order mark) leaves all 100 byte-for-byte
  identical.
- **SC-007**: 100% of a test set of malicious Markdown files (raw HTML with scripts, event
  handlers, `javascript:` links, external images) fail to run any code, load any external
  content, or access the person's session when opened and previewed.
- **SC-008**: In a usability check with 5 people who have not seen the editor, all 5 can create
  a Markdown file, write a few lines, preview it, save it and close the editor without help, on
  both a laptop and a phone.
- **SC-009**: All editor functions are completed using only the keyboard in an accessibility
  check. All editor controls meet the contrast requirements of feature 003 in both appearances.

## Assumptions

- "Simple editor" means plain-text editing with an optional Markdown preview. Syntax
  highlighting, formatting toolbars, find-and-replace beyond what the browser offers, spell
  checking beyond the browser's own, autosave, version history, real-time collaborative
  editing, and printing are out of scope.
- Opening an editable file goes straight to editing, with no separate read-only step. This is
  safe because nothing changes until the person saves (FR-009).
- Only `.txt` and `.md` are in scope, as requested. Other text formats (`.markdown`, `.log`,
  `.csv`, `.json`, source code, files without an extension) keep their current behavior and may
  be added later.
- The 5 MB limit covers notes, lists and documents comfortably while keeping the editor fast on
  phones and the server within its 1 GB budget (Principle II). Larger text files are usually
  logs or data exports, which people rarely edit by hand.
- Only UTF-8 text (including plain ASCII) is edited. Converting other encodings risks silently
  corrupting files, which conflicts with storing files as the person put them (Principle III).
- Saving replaces the file in place as an ordinary file (Principle III). No previous version is
  kept, because file version history is out of scope (feature 001). Protection against lost
  work comes from the unsaved-changes warning and conflict detection (Story 2).
- Conflict detection reuses the existing behavior that refuses saves based on an outdated copy
  (feature 001, FR-012). The *Save as copy* name follows the same "keep both" naming used for
  uploads.
- Markdown images are not loaded in the preview, to avoid contacting other sites and to keep the
  preview simple. Showing images from the person's own storage may be added later.
- Text files are not part of the image/PDF viewer's next/previous sequence (feature 004). The
  editor shows one file at a time.
- Sharing is still out of scope (feature 001), so only the owner can edit their files.
- Supported browsers are the current versions of the major desktop and mobile browsers, as in
  features 002, 003 and 004.
- Builds on the existing upload, download, conflict detection and storage-limit capabilities,
  the mobile layout (feature 002), the appearance support (feature 003), and the open-file
  behavior and viewer layout (feature 004).
