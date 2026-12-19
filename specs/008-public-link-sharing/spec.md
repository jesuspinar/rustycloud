# Feature Specification: Public Link Sharing

**Feature Branch**: `008-public-link-sharing`

**Created**: 2026-12-19

**Status**: Draft

**Input**: User description: "add public link sharing for files and folders"

## Clarifications

### Session 2026-12-19

- Q: Should links expire by default? → A: No. A new link has no expiry date unless the owner
  sets one. Forgotten links are found through the *Shared links* list (Story 2).
- Q: Is visitor upload part of this feature? → A: Yes, as an opt-in "view and upload" mode on
  folder links: visitors can see the folder and add files to it. A drop-box mode where
  visitors cannot see the folder was considered and not chosen.

## User Scenarios & Testing *(mandatory)*

Today a person who wants to give someone a file from rustycloud has to download it and send
it another way: an email attachment, a chat app, a USB stick. Large files and whole folders
often do not fit. Feature 001 left sharing out of the first release on purpose. This feature
adds the most common kind: a link that anyone can open, without an account.

Terms used in this spec:

- **Owner** is the signed-in rustycloud user who creates a link.
- **Shared item** is the file or folder a link points to. For a folder, it includes everything
  inside it, at any depth.
- **Share link** (or **link**) is a web address that gives access to one shared item without
  signing in. One item can have several links, each with its own settings.
- **Visitor** is anyone who opens a share link. Visitors have no account and are not signed in.
  The owner opening their own link is also a visitor.
- **Share page** is what a visitor sees when they open a link.
- **Active** link: one that has not been revoked, has not expired, and whose shared item and
  owner account are still available. Only active links give access.
- **Within rustycloud** means through the web interface or a connected client using the
  file-access standard from feature 001 (FR-010). Changes made directly on the server's disk
  are **outside rustycloud**.

### User Story 1 - Share a file or folder with a link (Priority: P1)

Ana wants to send her brother 2 GB of holiday photos. In rustycloud she opens the actions for
the `Holiday 2026` folder and chooses *Share link*. rustycloud creates a link and she copies
it with one click. She pastes it into a chat. Her brother opens it on his phone: he sees the
folder's name and its photos, opens a few in the viewer, and downloads the whole folder as one
archive. He never creates an account or signs in. A week later Ana chooses *Stop sharing* on
the folder, and the link stops working immediately.

**Why this priority**: This is the whole request. With only this story, people can hand out
files and folders of any size straight from their own server, and take them back.

**Independent Test**: Create a link for a file and a link for a folder with subfolders. In a
private browser window with no rustycloud session, open each link: the file can be viewed and
downloaded, and the folder can be browsed and downloaded as one archive, with identical
contents. Try to reach anything outside the shared folder through the link: every attempt
fails. Revoke both links: the next request through either one shows the "not available" page.

**Acceptance Scenarios**:

1. **Given** a signed-in owner and a file or folder in their storage, **When** they choose
   *Share link* for it, **Then** a new active link is created and shown with a one-click copy
   action, and the item is marked as shared in the file list.
2. **Given** an active link to a file, **When** a visitor opens it, **Then** the share page
   shows the file's name, size and last-modified time and offers *Download*. If the file is
   viewable (feature 004), the page also shows it in the viewer.
3. **Given** an active link to a folder, **When** a visitor opens it, **Then** the share page
   lists the folder's contents with name, size and last-modified time. The visitor can open
   subfolders, view viewable files, download single files, and download the folder or any
   subfolder as one archive.
4. **Given** a visitor on a folder's share page, **When** they try to go above the shared
   folder, or ask for a path that leads outside it, **Then** the request is refused and nothing
   about the owner's other files is revealed.
5. **Given** a visitor on any share page, **When** they look at the page and its address,
   **Then** neither shows the owner's username, the shared item's location in the owner's
   storage, or any item outside the shared item.
6. **Given** an active link, **When** the owner chooses *Stop sharing* for that link, **Then**
   the next request through it, including one from a share page that is already open, gets the
   "not available" page. A download already in progress may finish, but cannot be resumed.
7. **Given** a link that is not active, or an address that was never a link, **When** anyone
   opens it, **Then** they see the same "This link is not available" page, which does not say
   whether the link existed, expired or was revoked.
8. **Given** a visitor on a share page, **When** they use it, **Then** they cannot rename,
   move, delete or change anything. They can add files only through a folder link that allows
   uploads (Story 4).

---

### User Story 2 - See and manage all my links (Priority: P2)

Some months later Ana does not remember what she has shared. She opens *Shared links* in
rustycloud and sees every link she created: what it points to, when it was created, when it
was last opened, and whether it is active, expired or limited by a password. She revokes the
ones she no longer needs, and copies one again to send to a friend.

**Why this priority**: A link is only safe if the owner can find it again. Story 1 lets the
owner revoke a link from the item. This story makes forgotten links visible, which matters
more the longer the feature is in use.

**Independent Test**: Create links for three items, open one of them as a visitor, revoke one,
and let one expire. The *Shared links* list shows all three with the correct state, and the
opened link shows a last-opened time. Copy one link from the list and open it: it works.

**Acceptance Scenarios**:

1. **Given** an owner with links, **When** they open *Shared links*, **Then** they see each of
   their links with the shared item's name and location, creation time, last-opened time
   (or "never"), state (active, expired, item unavailable), any limits set on it, and whether
   it allows uploads.
2. **Given** a link in the list, **When** the owner chooses *Copy link*, **Then** the same link
   address is copied again.
3. **Given** a link in the list, **When** the owner chooses *Go to item*, **Then** the file list
   opens at the shared item.
4. **Given** a link in the list, **When** the owner revokes it, **Then** it stops working at
   once and disappears from the list.
5. **Given** an item with links, **When** the owner opens its share settings from the file
   list, **Then** they see only the links for that item, can create another one, and can revoke
   any of them.
6. **Given** an owner signed in on a phone, **When** they open *Shared links*, **Then** the
   list and its actions work on a narrow screen (feature 002).

---

### User Story 3 - Limit a link with an expiry date or a password (Priority: P2)

Ana shares her tax documents with her accountant. She sets the link to expire at the end of
the month and protects it with a password, which she tells the accountant by phone. The
accountant opens the link, enters the password once, and downloads the files. After the end
of the month the link no longer works, even with the password.

**Why this priority**: A link is a key that can be forwarded. Expiry and passwords let owners
share sensitive files without that key working forever or for anyone who sees it.

**Independent Test**: Create a link with an expiry date tomorrow and a password. As a visitor,
open it: the page asks for the password and shows nothing else. A wrong password is refused;
the right one unlocks it. Move the clock past the expiry date: the link shows the "not
available" page, even after entering the password.

**Acceptance Scenarios**:

1. **Given** an owner creating or editing a link, **When** they set an expiry date, **Then** the
   link stops working at the end of that day, and the owner's link list shows the exact date
   and time it expires.
2. **Given** an owner creating or editing a link, **When** they set a password, **Then**
   visitors must enter it before they see anything about the shared item, including its name.
3. **Given** a password-protected link, **When** a visitor enters the right password, **Then**
   they can use the share page in that browser without entering it again until they close the
   browser, or for at most 24 hours.
4. **Given** a password-protected link, **When** a visitor enters wrong passwords repeatedly,
   **Then** further attempts from that source are slowed or blocked for a while, as for
   sign-in (feature 001 FR-019).
5. **Given** a link, **When** the owner changes or removes its password or expiry date, **Then**
   the change applies to the next request. Visitors who unlocked the link with an old password
   must enter the new one.
6. **Given** an expired link, **When** the owner moves its expiry date into the future, **Then**
   the link works again with the same address.
7. **Given** a new link, **When** the owner creates it without setting an expiry date, **Then**
   it has no expiry date and works until it is revoked or becomes unavailable.

---

### User Story 4 - Let visitors upload into a shared folder (Priority: P3)

Ana's choir collects recordings from last weekend's concert. She shares the `Concert 2026`
folder with a link and turns on *Allow uploads*. rustycloud warns her that anyone with the link
can add files, and that they count toward her storage. Choir members open the link, see the
recordings already there, and drag in their own files and folders. Two people upload a file
called `finale.mp4`: both are kept, the second under a new name. Nobody can delete or replace
what others added. When the collection is done, Ana turns uploads off and the link is read-only
again.

**Why this priority**: Collecting files from people without accounts is the other half of
sharing, but most shares only send files out. Stories 1–3 are useful without it.

**Independent Test**: Create a folder link with uploads allowed. As a visitor, upload a file, a
folder with subfolders, and a file with the same name as an existing one: all appear in the
owner's storage with identical contents, the clash is kept under a new name, and nothing
existing changes. Try to delete, rename or overwrite through the link: every attempt is
refused. Turn uploads off: the upload action disappears and further uploads are refused.

**Acceptance Scenarios**:

1. **Given** an owner creating or editing a folder link, **When** they turn on *Allow uploads*,
   **Then** rustycloud first warns that anyone with the link can add files that count toward
   the owner's storage, and the owner confirms.
2. **Given** a folder link with uploads allowed, **When** a visitor uploads files, several
   files, or whole folders into the shared folder or any subfolder, **Then** they appear there
   for the owner and for every visitor, with identical contents.
3. **Given** a visitor uploading a file or folder whose name already exists at that place,
   **When** the upload finishes, **Then** the existing item is unchanged and the upload is kept
   under a new, unused name, which the visitor is shown.
4. **Given** a folder link with uploads allowed, **When** a visitor tries to delete, rename,
   move or replace any item, including one they uploaded, **Then** the attempt is refused.
5. **Given** an upload that would go over the owner's storage limit or fill the disk, **When** a
   visitor starts it, **Then** it is refused with a message that the folder has no room left,
   without showing the owner's usage or limit, and no partial file is left.
6. **Given** a link to a single file, **When** the owner edits its settings, **Then** there is no
   option to allow uploads.
7. **Given** a folder link with uploads allowed, **When** the owner turns uploads off, **Then**
   the next upload through that link is refused and the share page no longer offers uploading.

---

### User Story 5 - Operator turns public links off (Priority: P3)

Sam runs rustycloud for a small team that must not publish files outside it. In the
configuration they turn public links off. The *Share link* action disappears for everyone,
existing links stop working, and nothing about sharing is reachable without signing in.
Turning links back on later restores existing links that are still within their expiry date.

**Why this priority**: Most installs want sharing, so it is on by default. Some operators need
to remove the only public way into their server's files, and that has to be one setting.

**Independent Test**: With links in place, turn public links off in the configuration and
restart. Every existing link shows the "not available" page, and no user can create a link.
Turn the setting back on: links that have not expired work again.

**Acceptance Scenarios**:

1. **Given** public links are turned off, **When** a user looks at the actions for a file or
   folder, **Then** there is no *Share link* action, and *Shared links* says that the operator
   has turned sharing off.
2. **Given** public links are turned off, **When** anyone opens any existing link, **Then** they
   see the "not available" page.

---

### Edge Cases

- **Renamed or moved shared item**: The link follows the item when it is renamed or moved
  within rustycloud, and keeps working with the same address. The share page shows the new
  name.
- **Changed contents**: A link points to an item, not a copy of it. When the owner changes a
  shared file within rustycloud (editor, replacing upload, connected client), visitors get the
  new contents. A visitor who is downloading while the file changes gets one complete version
  or an error, never a mix of both.
- **Deleted shared item**: Moving a shared item to the trash ends all its links for good.
  Restoring it from the trash does not bring them back. Before deleting, the confirmation says
  how many active links will stop working. A file or folder created later at the same location
  is never served by an old link.
- **Item deleted inside a shared folder**: It simply disappears from the share page.
- **Items changed outside rustycloud**: If the shared item is no longer at its known location
  when a link is opened, the link stops working for good. The operator has full access to the
  disk; a change made there that leaves a different file at the same location cannot always be
  told apart from an edit (see Assumptions).
- **Symbolic links inside a shared folder**: Items that point outside the shared folder are not
  listed, viewed or included in archives, even if they point to the owner's own files.
- **Sharing the whole storage area**: The owner cannot create a link for the top level of their
  storage. They can share any folder inside it.
- **Items in the trash**: Cannot be shared.
- **Nested links**: A file inside a shared folder can also have its own link. Revoking one link
  does not affect the other.
- **Owner account disabled**: All of the owner's links stop working while the account is
  disabled and work again if it is re-enabled, unless they expired in the meantime.
- **Owner account deleted**: All of the owner's links are deleted with the account.
- **Owner's password reset or sessions ended**: Links keep working; they do not depend on the
  owner being signed in.
- **Guessing addresses**: Many requests for links that do not exist, from one source, are slowed
  or blocked like repeated failed sign-ins, and are recorded without the attempted addresses.
- **Large files and interrupted downloads**: Visitors can download files of any size the server
  supports (at least 10 GB, feature 001) and resume an interrupted download of a single file.
- **Very large shared folders**: A shared folder with tens of thousands of items stays
  browsable for visitors.
- **Viewable files with active content**: SVG images and PDFs on share pages follow the same
  rules as in the viewer (feature 004): scripts and other active content never run.
- **Visitor already signed in to rustycloud**: The share page behaves the same and does not use
  or reveal the visitor's own account.
- **Leaving a share page**: When a visitor follows a link inside a shared PDF or other file to
  another site, the share link address is not passed on to that site.
- **Interrupted visitor upload**: Leaves no partial file under the target name (feature 001).
- **Uploaded names the server cannot store**: Refused with the same rules and messages as for
  owners (feature 001). Names containing `/`, `..` or similar can never place a file outside
  the shared folder.
- **Uploads into a folder that is then unshared**: An upload already in progress may finish;
  the next one is refused.
- **Uploaded files with active content**: An uploaded HTML, SVG or PDF file never runs scripts
  on a share page or in the owner's viewer (feature 004 rules).
- **Who uploaded what**: Visitors are anonymous, so uploads are not attributed to a person. The
  owner sees them as ordinary files in their storage.
- **Appearance**: Share pages follow the visitor's system light or dark setting (feature 003),
  and work on phones (feature 002).

## Requirements *(mandatory)*

### Functional Requirements

**Creating and using links (Story 1)**

- **FR-001**: Signed-in users MUST be able to create a share link for any file or folder in
  their own storage, except the top level of their storage and items in the trash.
- **FR-002**: An item MUST be able to have several links at once, each with its own settings.
- **FR-003**: After creating a link, the owner MUST be able to copy its full address with one
  action.
- **FR-004**: Link addresses MUST be impossible to guess in practice: each MUST contain a secret
  of at least 128 bits from a cryptographically secure random source, not derived from names,
  locations, ids or times. The address MUST NOT contain the owner's username or the item's
  location.
- **FR-005**: Anyone with the address of an active link MUST be able to use it without an
  account or signing in.
- **FR-006**: The share page for a file MUST show its name, size and last-modified time and
  offer a download. Viewable files (feature 004) MUST also be shown in the viewer.
- **FR-007**: The share page for a folder MUST list its contents with name, size and
  last-modified time, sortable by each. Visitors MUST be able to open subfolders, view viewable
  files, download single files, and download the shared folder or any subfolder as one archive.
- **FR-008**: A link MUST give access only to its shared item. Every request through a link
  MUST be confined to the shared item, including requests with `..`, encoded characters, or
  symbolic links. Attempts to leave it MUST be refused and recorded. This MUST be covered by
  tests.
- **FR-009**: Share pages and their responses MUST NOT reveal the owner's username, the shared
  item's location in the owner's storage, or anything outside the shared item.
- **FR-010**: Visitors MUST NOT be able to rename, move, delete, edit or replace anything
  through a link. They MUST NOT be able to add anything, except through a folder link that
  allows uploads (FR-025).
- **FR-011**: Visitors MUST be able to resume an interrupted download of a single file.
- **FR-012**: Unknown, revoked, expired and unavailable links MUST all get the same "not
  available" page, which does not say which of these applies.
- **FR-013**: The owner MUST be able to revoke a link from the shared item's share settings.
  Revocation MUST take effect on the next request through that link.

**Managing links (Story 2)**

- **FR-014**: Users MUST be able to see all their own links in one list, showing for each the
  shared item's name and location, creation time, last-opened time, state, expiry date and
  whether it has a password or allows uploads. They MUST be able to copy, revoke and go to the
  item from there.
- **FR-015**: Items that have at least one active link MUST be marked as shared in the file
  list.
- **FR-016**: Users MUST be able to see and manage only their own links. The administrator role
  MUST NOT grant access to other users' links or the items behind them (feature 001 FR-017).

**Limits (Story 3)**

- **FR-017**: Owners MUST be able to set, change and remove an expiry date on a link. A link
  MUST stop working at the end of its expiry date.
- **FR-018**: Owners MUST be able to set, change and remove a password on a link. A
  password-protected link MUST reveal nothing about the shared item, including its name, until
  the right password is entered.
- **FR-019**: After the right password is entered, the visitor MUST stay unlocked for that link
  in that browser until the browser is closed or for at most 24 hours, whichever is first.
  Changing or removing the password MUST end all existing unlocks for that link.
- **FR-020**: Link passwords MUST be stored as for account passwords (memory-hard hashing) and
  MUST NOT be shown again after they are set.
- **FR-021**: New links MUST have no expiry date unless the owner sets one.

**Lifecycle**

- **FR-022**: A link MUST follow its shared item when it is renamed or moved within rustycloud.
- **FR-023**: Moving a shared item to the trash MUST end all its links permanently, and the
  delete confirmation MUST say how many active links will stop working. A link MUST NEVER serve
  a different item that later appears at the shared item's location.
- **FR-024**: Disabling an account MUST stop all its links while it is disabled. Deleting an
  account MUST delete all its links.

**Visitor upload (Story 4)**

- **FR-025**: Owners MUST be able to turn uploads on and off for each folder link. Uploads MUST
  be off for new links, and MUST NOT be available for links to single files. Turning them on
  MUST first show a warning that anyone with the link can add files that count toward the
  owner's storage.
- **FR-026**: Through a folder link that allows uploads, visitors MUST be able to upload files,
  several files and whole folders into the shared folder or any subfolder, with the same file
  size and name rules as owners (feature 001). Uploads MUST be visible to the owner and to all
  visitors of the link.
- **FR-027**: A visitor upload MUST NEVER change or replace an existing item. When the name is
  taken, the upload MUST be kept under a new, unused name, and the visitor MUST be shown that
  name.
- **FR-028**: Visitor uploads MUST count toward the owner's storage limit. An upload that would
  exceed it, or that runs out of disk space, MUST be refused with a message that does not show
  the owner's usage or limit, and MUST leave no partial file.

**Operator control (Story 5)**

- **FR-029**: The operator MUST be able to turn public links off for the whole server in the
  configuration. Public links are on by default. While they are off, no links can be created,
  every existing link MUST get the "not available" page, and the link settings are kept.

**Security and privacy**

- **FR-030**: Repeated requests for links that are not active, and repeated wrong link
  passwords, from one source MUST be slowed or blocked like failed sign-ins (feature 001
  FR-019) and recorded.
- **FR-031**: Link addresses, the secrets in them, and link passwords MUST NOT be written to
  logs. Creating and revoking links MUST be recorded without the secret.
- **FR-032**: Share pages MUST NOT pass the link address to other sites through referrer
  information, and MUST ask search engines not to index them.
- **FR-033**: Share pages MUST NOT run scripts or active content from shared files (feature 004
  rules).

**Data ownership**

- **FR-034**: The operator's metadata export (feature 001 FR-022) MUST include each link's
  owner, shared item, creation time, expiry date, whether it has a password, and whether it allows
  uploads. It MUST NOT include link passwords.

### Key Entities

- **Share link**: A way into one shared item without an account. Belongs to one owner and
  points to one file or folder. Has a secret address, creation time, last-opened time, optional
  expiry date, optional password, an upload setting (folder links only), and a state (active,
  expired, item unavailable). Revoked links are removed.
- **Shared item**: An existing file or folder (feature 001) that has one or more links. Its
  links follow it through renames and moves within rustycloud.
- **Visitor unlock**: The record that one browser entered the right password for one link.
  Lasts until the browser is closed or 24 hours have passed, and ends when the link's password
  changes.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An owner can create a link for a file and copy it in under 15 seconds from the
  file list, without reading documentation.
- **SC-002**: In a test with at least 5 people who have never used rustycloud, every one of
  them opens a folder link on a phone and downloads a file from it at the first attempt, without
  help.
- **SC-003**: After a link is revoked, expires, or its item is trashed, 100% of later requests
  through it get the "not available" page, with no delay.
- **SC-004**: In a security test of at least 200 attempts to reach items outside a shared item
  through its link (path tricks, encodings, symbolic links, nested links), none succeeds and
  none reveals a name, size or location outside the shared item.
- **SC-005**: An automated run of 1,000 wrong passwords against one link, or 1,000 made-up link
  addresses, from one source is slowed or blocked within its first 10 failures.
- **SC-006**: A shared folder of 10,000 files lists for a visitor in under 2 seconds.
- **SC-007**: On a device with 1 GB of RAM, 5 visitors downloading a 1 GB file through links at
  the same time all finish without errors, while the owner keeps using rustycloud.
- **SC-008**: After a test run that creates, opens, unlocks and revokes links, a search of all
  logs finds no link address, link secret or link password.
- **SC-009**: In an upload test through a folder link, 100 files including name clashes, a 1 GB
  file and a folder tree all arrive with identical contents, every clash is kept under a new
  name, and no existing file is changed.
- **SC-010**: In a test of at least 100 attempts to delete, rename, move or replace items through
  a folder link that allows uploads, none succeeds.
- **SC-011**: All share page functions can be completed using only the keyboard and on a
  360-pixel-wide phone screen, in both light and dark appearance.

## Assumptions

- Visitors use a web browser. Opening a link from a file manager or sync client (as a mounted
  folder) is out of scope. A single file's download address works with command-line download
  tools when the link has no password.
- Sharing between rustycloud accounts (one user giving another access inside rustycloud) is out
  of scope. Visitors with an account are treated like any other visitor.
- Visitors can view images and PDFs (feature 004). Text files and other types are offered as
  downloads; showing text files or the editor (feature 006) on share pages is out of scope.
- Owners can copy a link again at any time (Story 2), so the server keeps link addresses in a
  form it can show again, instead of only a one-way hash. The secret still never appears in
  logs, and its protection at rest is a planning decision under Principle IV.
- Share pages never show the owner's name. Showing a name or a message chosen by the owner is
  out of scope.
- Visitor uploads are anonymous and are not attributed to anyone. Upload-only "drop box" links
  (where visitors cannot see the folder), notifications about new uploads, and limits on upload
  size or count per link are out of scope. The owner's storage limit (feature 001 FR-016) is
  the only cap; on an account without one, uploads are limited by free disk space, and the
  warning when enabling uploads (FR-025) says so.
- Owners are not notified when a link is opened; the last-opened time in their list is the only
  record shown to them. Per-visitor logs, download counters and download limits are out of
  scope.
- Changes made directly on the server's disk are made by the operator, who already has full
  access to every file. Detecting that a file at a shared location was replaced outside
  rustycloud is best-effort (Edge Cases). Within rustycloud, the rules above are strict.
- The administrator can stop all sharing (Story 5) or disable an account to stop its links,
  but cannot list or revoke individual users' links in this feature.
- Encrypted connections (HTTPS) are expected in production, as in feature 001. Over plain HTTP,
  a link address can be read by anyone watching the network; the install guidance already
  covers this.
- Builds on the file list and actions (feature 001), the mobile layout (002), appearance
  support (003), the viewer (004), and the existing archive and partial download support.
