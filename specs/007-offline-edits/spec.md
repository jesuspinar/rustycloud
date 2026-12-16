# Feature Specification: Offline Editing for Text Files

**Feature Branch**: `007-offline-edits`

**Created**: 2026-12-16

**Status**: Draft

**Input**: User description: "offline support for edits"

## User Scenarios & Testing *(mandatory)*

Feature 006 added an editor for `.txt` and `.md` files. Today it needs a working connection to
the rustycloud server at the moment the person chooses *Save*. On a train, in a basement, on
flaky hotel Wi-Fi, or while the home server restarts, the save fails. The person has to keep
the tab open and retry until the connection returns. If the tab is closed, the battery runs
out, or the browser restarts in the meantime, the edit is lost.

Terms used in this spec:

- **Editor**, **editable file**, **opening** and **saving** mean what they mean in feature 006.
- **Offline** means the person's browser cannot reach their rustycloud server: the device has no
  network, the network does not reach the server, or the server is down or restarting.
- **Pending save** is a save the person asked for while offline. It is kept on their device
  until it has been uploaded to the server, or the person discards it.
- **Uploading a pending save** writes its text to the file in the person's storage, with the
  same rules as a normal save in feature 006 (all or nothing, no silent overwriting).
- **This device** means one browser profile on one device. Pending saves are not shared between
  browsers or devices.

### User Story 1 - Save while offline, upload later (Priority: P1)

A person is editing `trip-plan.md` on a train when the connection drops. They keep typing and
press Ctrl+S. Instead of an error, the editor says the change is saved on this device and will
be uploaded when the connection returns. They close the laptop. That evening, at home, they open
rustycloud again: the change is uploaded within seconds, without them doing anything, and the
editor and file list show the file as saved.

**Why this priority**: This is the core of the request. It turns "save failed, keep the tab open
and retry" into "save now, it will get there", and it removes the main way edits are lost
today: closing or losing the tab before the connection returns.

**Independent Test**: Open `notes.txt` in the editor. Cut the connection to the server. Change the
text and save: the editor shows the change as saved on this device. Close the browser
completely, restore the connection, and open rustycloud again: within 30 seconds the stored
file contains exactly the saved text, without any action from the person.

**Acceptance Scenarios**:

1. **Given** a file open in the editor and the person is offline, **When** they save, **Then** the
   editor keeps the text as a pending save on this device, says clearly that it is saved on this
   device but not yet uploaded, and shows no unsaved changes.
2. **Given** a pending save, **When** the connection to the server returns while rustycloud is
   open in any tab on this device, **Then** the pending save is uploaded without any action from
   the person, and the editor and file list show the file as saved.
3. **Given** a pending save, **When** the person reloads the page, closes the tab or browser, or
   restarts the device before the connection returns, **Then** the pending save is still there
   the next time they open rustycloud on this device, and is uploaded once the connection
   returns.
4. **Given** a pending save for a file, **When** the person opens that file in the editor on the
   same device, **Then** the editor shows the pending text (not the older stored text) and says
   that it is not yet uploaded.
5. **Given** a pending save for a file, **When** the person edits it again and saves while still
   offline, **Then** the newer text replaces the earlier pending save, and only the newest text
   is uploaded.
6. **Given** the connection drops in the middle of a save, **When** the save cannot complete,
   **Then** the text becomes a pending save, and the stored file is either fully the old version
   or fully the new one, never partly written.
7. **Given** the person is online, **When** they save, **Then** the save behaves exactly as in
   feature 006, and nothing is kept on the device afterwards.

---

### User Story 2 - Changes made elsewhere while offline (Priority: P2)

While the person was on the train, their phone's sync app uploaded a newer version of
`trip-plan.md`. When the laptop comes back online, rustycloud does not overwrite the phone's
version. The pending save waits, and the person is told the file was changed elsewhere. They get
the same choices as in feature 006: save their text as a separate copy, replace the newer
version anyway, or discard their text.

**Why this priority**: Uploading pending saves without this check would silently overwrite newer
work, breaking the promise that no version is silently lost (feature 001, FR-012; feature 006,
Story 2). Offline periods make conflicts more likely, because they can last hours or days. Story
1 is already useful on a single device without it.

**Independent Test**: Open `todo.md` on device A, go offline, change and save it. On device B (or
through WebDAV), change and save the same file. Bring device A back online: the pending save is
not uploaded, the person is told about the conflict, and each of the three choices behaves as
described below.

**Acceptance Scenarios**:

1. **Given** a pending save for a file that was changed elsewhere after the editor loaded it,
   **When** the connection returns, **Then** the pending save is not uploaded, the newer stored
   version stays intact, and the pending save is marked as a conflict.
2. **Given** a pending save marked as a conflict, **When** the person opens rustycloud on this
   device, **Then** they are told, without having to look for it, which files have conflicts,
   and can resolve each one.
3. **Given** a conflict, **When** the person chooses *Save as copy*, *Replace* or *Discard*,
   **Then** the result is the same as for a refused save in feature 006 (FR-016), and the pending
   save is removed from the device once the choice has succeeded.
4. **Given** a pending save for a file that was deleted, moved or renamed elsewhere, **When** the
   connection returns, **Then** nothing is recreated or overwritten silently. The person is told
   the file is gone and offered *Save as copy* in the original folder (if it still exists),
   *Download* of their text, or *Discard*.
5. **Given** a conflict, **When** the person does nothing about it, **Then** the pending save is
   kept on the device and the person is reminded each time they open rustycloud there, until
   they resolve it.

---

### User Story 3 - See and manage changes not yet uploaded (Priority: P2)

Back online at a café whose network blocks the home server, a person wants to know what has not
reached their server yet. A visible indicator shows that two files have changes waiting. Opening
it lists the files, when each was saved, and why each is waiting (offline, conflict, storage
full, signed out). From there they can open a file in the editor, download their text, or discard
a pending save. When they sign out with changes still waiting, they are warned first.

**Why this priority**: Pending saves are only trustworthy if the person can see them. On a shared
or borrowed computer, they also need to know what is left on the device. Story 1 works without
the list, but the person has to remember which files they changed.

**Independent Test**: Go offline and save changes to two files. The indicator shows two files
waiting. Open the list: both are shown with their save time and reason. Download one and
discard the other. Try to sign out: a warning names the remaining file and lets the person
cancel, or sign out and discard it.

**Acceptance Scenarios**:

1. **Given** at least one pending save on this device, **When** the person is anywhere in the web
   interface, **Then** an indicator shows how many files have changes not yet uploaded, and
   whether the person is currently offline.
2. **Given** the indicator, **When** the person opens it, **Then** they see each file with pending
   changes: its name and folder, when it was saved, and why it is still waiting.
3. **Given** the list, **When** the person chooses a file, **Then** they can open it in the editor
   (showing the pending text), download the pending text as a file, or discard the pending save
   after confirming.
4. **Given** pending saves on this device, **When** the person signs out, **Then** they are warned
   which files have changes not yet uploaded, and can cancel, or sign out and remove those
   changes from the device.
5. **Given** no pending saves, **Then** no indicator is shown, and the interface looks as it does
   today.

---

### User Story 4 - Open and edit files while offline (Priority: P3)

A person opens rustycloud on their laptop on a plane. Even without a connection, the web
interface opens and lists the text files they recently opened in the editor on this device as
available offline. They open one, change it and save it as a pending save. Folders and other
files cannot be browsed until the connection returns.

**Why this priority**: Stories 1–3 cover edits started while online and interrupted by a lost
connection, which is the common case. Starting work while already offline is valuable but needs
the interface and recently opened files to be kept on the device, which is a larger step.

**Independent Test**: Online, open `a.txt` and `b.md` in the editor, then close them. Go offline and
reload rustycloud: the interface opens and lists `a.txt` and `b.md` as available offline. Open
`a.txt`: it shows the text as it was when last opened, marked as an offline copy. Change and save
it: it becomes a pending save. Open the editor address of a file never opened on this device: a
plain message says it is not available offline.

**Acceptance Scenarios**:

1. **Given** the person has signed in on this device before and is offline, **When** they open
   rustycloud, **Then** the web interface opens instead of a browser error page, says it is
   offline, and lists the files available offline on this device (offline copies and files with
   pending saves).
2. **Given** an editable file with an offline copy on this device (FR-021), **When** the person
   opens it while offline, **Then** it opens in the editor with the text from when it was last
   loaded, marked as an offline copy that may be out of date.
3. **Given** an offline copy, **When** the person changes and saves it, **Then** it becomes a
   pending save, and is uploaded with the conflict protection of Story 2.
4. **Given** a file not kept on this device, **When** the person tries to open it while offline,
   **Then** a plain message says it is not available offline. Nothing else happens.
5. **Given** the person is offline, **Then** actions that need the server (upload, download of
   stored files, rename, move, delete, create folder) are shown as unavailable, with a short
   reason, instead of failing after an attempt.

---

### Edge Cases

- **Connection flickers** (drops and returns several times during a save or an upload): each
  pending save is uploaded exactly once. The stored file never ends up with text from two
  different saves mixed, and the person never sees duplicate copies.
- **Several pending saves for different files**: each is uploaded on its own. A conflict or
  failure in one does not hold up the others.
- **Same file saved offline in two tabs of the same browser**: the tabs share the same pending
  save. A tab whose text was not based on the current pending save is refused with the
  conflict choices of Story 2, instead of silently replacing the other tab's pending save.
- **Same file saved offline on two different devices**: whichever uploads first succeeds. The
  other is a conflict (Story 2).
- **Session expires while offline**: pending saves stay on the device. When the connection
  returns, the person is asked to sign in again. After signing in to the same account, uploads
  continue without retyping anything.
- **A different account signs in on the same browser**: pending saves of the first account are
  never uploaded to, shown to, or opened by the second account. They stay with the first account
  until it signs in again on this device, where they are uploaded or discarded as usual.
- **Server storage limit reached** (feature 001, FR-016): the pending save is not uploaded and
  stays on the device, marked as waiting for space. The person can free space and it uploads
  automatically, or download or discard it.
- **Device storage full or refused by the browser** (for example a private browsing window, or the
  browser's storage limit): the editor says the change could not be kept on this device, keeps
  the text in the open page, and behaves as feature 006 does for a failed save (FR-014). It
  never claims a change is safe on the device when it is not.
- **The browser clears site data** (by the person, by the browser's own clean-up, or by a
  private window closing): pending saves are lost. The person is told up front, the first time
  they make a pending save, that clearing site data or closing a private window removes pending
  changes.
- **File larger than 5 MB or not valid UTF-8**: cannot be edited (feature 006, FR-003), so it
  never becomes a pending save or an offline copy.
- **File grew beyond the 5 MB limit through edits made offline**: the save is refused with the
  same message as in feature 006. Nothing is kept on the device.
- **The server is reachable but returns errors** (for example during an upgrade): treated like
  offline for uploading, retried later. The person is not shown repeated error messages.
- **The server is replaced or reset** (the file the pending save was based on no longer matches
  anything): treated as a conflict or a missing file (Story 2), never as a silent overwrite.
- **Narrow screens and touch devices**: the indicator, list and conflict choices follow the
  mobile layout from feature 002, with controls at least 44×44 CSS pixels.
- **Third-party clients** (WebDAV and others) are not affected. Their saves count as "changed
  elsewhere" for conflict detection, as in feature 006.

## Requirements *(mandatory)*

### Functional Requirements

**Saving while offline**

- **FR-001**: When the person saves in the editor and the server cannot be reached, or the
  connection is lost before the save is confirmed, the editor MUST keep the text as a pending save
  on this device instead of reporting a failure.
- **FR-002**: Only saves the person asked for (feature 006, FR-009) become pending saves. The
  editor MUST NOT keep unsaved text on the device on its own.
- **FR-003**: The editor MUST make the difference clear between "saved" (in the person's storage
  on the server) and "saved on this device, not yet uploaded". The file list MUST mark files that
  have a pending save on this device.
- **FR-004**: A pending save MUST survive reloading the page, closing the tab or the browser, and
  restarting the device, as long as the browser keeps the site's data.
- **FR-005**: There MUST be at most one pending save per file per account on a device. Saving a
  file that already has a pending save MUST replace it with the newer text, provided the text was
  based on that pending save. Otherwise the save MUST be treated as a conflict (Story 2).
- **FR-006**: When the person opens a file that has a pending save on this device, the editor MUST
  show the pending text and say that it is not yet uploaded.
- **FR-007**: If the device cannot keep a pending save (storage full, storage not allowed), the
  editor MUST say so and fall back to the behavior of feature 006 for a failed save. It MUST
  NEVER report a change as kept when it was not.
- **FR-008**: The first time a person makes a pending save on a device, they MUST be told that the
  change is kept only in this browser and is lost if the site's data is cleared.

**Uploading pending saves**

- **FR-009**: Pending saves MUST be uploaded without any action from the person when the server
  becomes reachable while rustycloud is open in any tab on this device, and each time rustycloud
  is opened on this device.
- **FR-010**: Uploading a pending save MUST follow the rules of a normal save (feature 006,
  FR-010 to FR-012): it fully succeeds or leaves the stored file unchanged, keeps line endings,
  final newline and byte-order mark, and updates the modification time, size and storage usage.
- **FR-011**: Each pending save MUST be applied to the stored file at most once, even if the
  connection drops during the upload and the upload is retried.
- **FR-012**: After a pending save has been uploaded and confirmed, it MUST be removed from the
  device, and the editor and file list MUST show the file as saved.
- **FR-013**: When an upload fails for a reason that may go away (offline, server error, expired
  session, storage limit), the pending save MUST stay on the device and be retried later,
  without repeated error messages. The reason MUST be shown in the pending list (FR-018).

**Protecting newer changes**

- **FR-014**: A pending save MUST NOT be uploaded if the stored file has changed since the text
  was loaded, whether by another tab, device or third-party client. The newer stored content
  MUST remain intact, and the pending save MUST be marked as a conflict.
- **FR-015**: For a conflict, the person MUST be offered the same choices as feature 006, FR-016
  (*Save as copy*, *Replace*, *Discard*). If the file no longer exists at its location, they MUST
  be offered *Save as copy* in the original folder (if it still exists), *Download* and
  *Discard*, and nothing MUST be recreated silently (feature 006, FR-017).
- **FR-016**: Conflicts MUST be brought to the person's attention when they open rustycloud on
  this device, without them having to look for them, until each is resolved.

**Seeing and managing pending saves**

- **FR-017**: While there is at least one pending save on this device for the signed-in account,
  the web interface MUST show an indicator with the number of files waiting and whether the
  person is currently offline. With no pending saves, no indicator is shown.
- **FR-018**: The indicator MUST open a list of the files with pending saves, each with its name,
  folder, when it was saved, and why it is waiting (offline, conflict, file missing, storage
  limit, sign-in needed).
- **FR-019**: From the list, the person MUST be able to open a file in the editor, download the
  pending text as a file, and discard a pending save after confirming.
- **FR-020**: Signing out with pending saves on the device MUST warn the person, naming the files,
  and let them cancel, or sign out and remove those pending saves from the device.

**Opening files while offline**

- **FR-021**: Each time an editable file is loaded in the editor while online, the device MUST
  keep an offline copy of its text and the stored version it came from, replacing any earlier
  copy of that file. Up to the 50 most recently opened files, and at most 50 MB of offline
  copies in total, MUST be kept per account. When a limit is passed, the least recently opened
  copies MUST be removed first. Pending saves MUST NOT count towards these limits and MUST NEVER
  be removed to make room.
- **FR-022**: If the person has signed in on this device before, the web interface MUST open
  while offline. It MUST show that it is offline, list the files available offline (offline
  copies and pending saves), and open them in the editor. Opening one of them MUST show its text
  marked as possibly out of date.
- **FR-023**: Saving an offline copy MUST create a pending save based on the stored version the
  copy came from, so that conflict protection (FR-014) applies when it is uploaded.
- **FR-024**: While offline, opening a file that has no offline copy or pending save, browsing
  folders, and actions that need the server (upload, download of stored files, rename, move,
  delete, create file or folder) MUST be shown as unavailable with a short reason, rather than
  failing after an attempt.

**Security and privacy**

- **FR-025**: Pending saves and offline copies MUST be tied to the account that made them. They
  MUST NEVER be uploaded to, shown to, or opened by another account that signs in on the same
  browser.
- **FR-026**: Keeping pending saves and offline copies MUST work on any device the person signs in
  on, without a separate opt-in. Pending saves MUST be kept with no time limit, until they are
  uploaded, discarded by the person, or removed at sign-out (FR-020). They MUST NEVER be deleted
  automatically.
- **FR-027**: Signing out MUST remove all of the account's offline copies from the device, without
  a separate prompt (the stored files are unaffected). File text MUST NOT be kept on the device in
  any case other than pending saves and offline copies under FR-021 and FR-026.
- **FR-028**: This feature replaces feature 006, FR-026 for pending saves and offline copies only:
  file text MAY be kept in the browser's storage on the person's device under FR-021 and FR-025
  to FR-027. It MUST still never be placed in the device's downloads folder unless the person
  chooses *Download*, and MUST NOT be written to server logs.
- **FR-029**: Uploading a pending save MUST require the same signed-in access as a normal save.
  A pending save MUST NOT be uploaded with an expired session. The person signs in again first.
  Opening the interface offline (FR-022) MUST NOT be treated as signed-in access to the server.

**Accessibility and devices**

- **FR-030**: The saved/pending state, the offline state, the indicator, the pending list, the
  list of files available offline and the conflict choices MUST be usable with a keyboard alone.
  Assistive technology MUST announce changes to the saved/pending and online/offline state, and
  the outcome of each upload.
- **FR-031**: The indicator, the lists and the conflict choices MUST work on narrow and touch
  screens as defined in feature 002, and follow the light and dark appearances of feature 003.

### Key Entities

- **Pending save**: The text the person saved while offline, kept on this device. It records the
  account, the file's location, the stored version of the file the text was based on (used to
  detect changes made elsewhere), when it was saved, and why it is waiting. It exists only until
  it is uploaded or discarded. It is never stored on the server and is not part of the account
  export.
- **Offline copy**: The text of a file as it was last loaded in the editor on this device while
  online, with the account, the file's location, the stored version it came from, and when it
  was last opened. It is a copy for reading offline and is never uploaded unless the person
  saves it, which turns it into a pending save. Copies are limited in number and size (FR-021)
  and removed at sign-out.
- **Connection state**: Whether this device can currently reach the person's rustycloud server, as
  shown to the person.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In a test of 50 saves made while offline, each followed by a page reload, browser
  restart or device restart, none is lost: all 50 are stored on the server after the connection
  returns, with no action from the person other than opening rustycloud.
- **SC-002**: When the connection returns with rustycloud open, pending saves for 10 files of up to
  1 MB each are uploaded within 30 seconds on a local network.
- **SC-003**: In a test of 100 offline saves that conflict with changes made on another device or
  through WebDAV, no version is silently lost: every conflict keeps both texts unless the person
  explicitly chooses *Replace* or *Discard*.
- **SC-004**: In a test that cuts the connection at random points during 50 uploads, every stored
  file ends up as either the complete old version or the complete newest pending text, each
  pending save is applied once, and no duplicate copies appear.
- **SC-005**: In a usability check with 5 people, all 5 can tell correctly, for a given file,
  whether their last change is on the server or only on their device, and can find and resolve
  a conflict without help.
- **SC-006**: After signing out and choosing to remove pending changes, a check of the browser's
  storage for that site finds none of the account's file text (pending saves or offline copies),
  in 100% of test runs.
- **SC-007**: A second account signing in on the same browser never sees, opens or uploads the
  first account's pending saves or offline copies, in 100% of test runs.
- **SC-008**: Saving while offline takes the person the same number of steps as saving online
  (one action), compared with repeating the save until the connection returns today.
- **SC-009**: With no connection at all, a person who signed in on this device before can open
  rustycloud, open a recently edited file, change it and save it within 1 minute, and the
  interface is shown within 3 seconds of opening it.

## Assumptions

- "Edits" means edits made in the text editor of feature 006 (`.txt` and `.md` files up to 5 MB).
  Offline access to other file types, browsing folders offline, offline uploads, and offline
  rename, move, delete or folder creation are out of scope.
- Files become available offline automatically by being opened in the editor while online. There
  is no "make available offline" control. The 50-file and 50 MB limits for offline copies
  (FR-021) cover a person's working set of notes while staying well within browser storage on
  phones. They may be made configurable later.
- Creating a new text file while offline (feature 006, Story 3) is out of scope. Creating a file
  needs the server to check the name. It may be added later.
- Opening the web interface without a connection (Story 4, FR-022) works only when rustycloud is
  reached over HTTPS or on the same machine (`localhost`), because browsers allow a site to keep
  itself available offline only there. Over plain HTTP, Stories 1–3 still work while a
  rustycloud tab is open, and the interface says that opening it offline needs HTTPS.
- Pending saves are uploaded while rustycloud is open in a tab on the device. Uploading in the
  background after every rustycloud tab has been closed is not required, because browsers do
  not support it consistently. The next time rustycloud is opened, uploads resume (FR-009).
- Conflict detection and the three conflict choices reuse the behavior of feature 006, Story 2,
  and the "keep both" naming used for uploads (feature 001).
- Pending saves are per browser profile on one device. They are not synchronized between devices
  through anything other than the person's server.
- The server does not need to know that a save was made offline. From its point of view, an
  uploaded pending save is an ordinary save based on an older version, which is why conflict
  detection protects it.
- No autosave is added: feature 006, FR-009 still applies. Only explicit saves are kept.
- The browser's own storage is assumed to be private to the person's browser profile, as their
  sign-in session already is. Protecting a device that others can unlock is the person's
  responsibility, helped by the sign-out warning (FR-020) and the removal of offline copies at
  sign-out (FR-027). No per-device opt-in and no expiry of pending saves are used: losing work
  without warning is a worse outcome than text staying on a device the person signed in to.
- Supported browsers are the current versions of the major desktop and mobile browsers, as in
  features 002 to 006.
- Builds on the editor and conflict handling (feature 006), the mobile layout (feature 002), the
  appearance support (feature 003), and the sign-in, storage limit and conflict rules of
  feature 001.
