# Feature Specification: Personal Cloud MVP

**Feature Branch**: `001-personal-cloud-mvp`

**Created**: 2026-12-08

**Status**: Draft

**Input**: User description: "a simple alternative to nextcloud built in rust"

## Clarifications

### Session 2026-12-08

- Q: Besides files, should the first release include other Nextcloud capabilities (calendar,
  contacts, notes)? → A: Files only. Groupware features are out of scope for v1.
- Q: Who uses one rustycloud server? → A: Several accounts managed by one administrator (e.g. a
  household or small team). No self-service sign-up.
- Q: What kinds of sharing belong in the first release? → A: None. Sharing (links or between
  accounts) is deferred to a later feature.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Store and manage my files from a browser (Priority: P1)

A person signs in to their rustycloud server from a web browser to upload files, organize
them into folders, and download them again from any device. They can rename, move, and delete
files and folders. Anything deleted by mistake can be restored from a trash for a while.

**Why this priority**: Keeping files in one private, self-hosted place is the reason to use a
Nextcloud alternative at all. With only this story, rustycloud already replaces a basic
cloud drive.

**Independent Test**: Install rustycloud, sign in, upload a few files and folders, rename and
move them, delete one and restore it, then download everything and confirm the contents match
the originals byte for byte.

**Acceptance Scenarios**:

1. **Given** a signed-in user with an empty storage area, **When** they upload several files
   and a folder from the browser, **Then** the files and the folder structure appear in their
   file list and can be downloaded with identical contents.
2. **Given** a file in the user's storage, **When** they rename it or move it to another folder,
   **Then** it appears under its new name and location and no longer at the old one.
3. **Given** a file the user deleted, **When** they open the trash and restore it within the
   retention period, **Then** it reappears at its original location with its contents intact.
4. **Given** a user uploading a file with the same name as an existing file in that folder,
   **When** the upload starts, **Then** they choose whether to replace the existing file or keep
   both, and nothing is overwritten without their choice.
5. **Given** a visitor who is not signed in, **When** they try to open any file page or file
   address, **Then** they are sent to the sign-in page and no file content or names are exposed.

---

### User Story 2 - Use my files from the apps I already have (Priority: P2)

A user connects their computer's file manager, phone file app, or a third-party sync tool to
rustycloud using an open, widely supported file-access standard. Their files show up like a
network drive, and changes made in those apps appear in rustycloud and vice versa. For each
device they create a separate app password that they can revoke later without changing their
main password.

**Why this priority**: People want their files everywhere without a browser. Supporting an
open standard lets existing desktop, mobile and sync clients work without rustycloud having to
build its own (Constitution, Principle III).

**Independent Test**: Create an app password, connect a stock desktop file manager and one
third-party sync tool, create/edit/delete files from each, and confirm every change is visible
in the web interface and in the other client.

**Acceptance Scenarios**:

1. **Given** a user with an app password, **When** they connect a standards-compliant client,
   **Then** they can list, upload, download, rename, move and delete files and folders.
2. **Given** a file was changed from a connected client, **When** the user opens the web
   interface, **Then** they see the new contents and modification time.
3. **Given** two clients editing the same file, **When** the second client saves a change based
   on an outdated copy, **Then** the server rejects that save so the client can keep a conflict
   copy, and neither version is silently lost.
4. **Given** a user revokes an app password, **When** a device tries to connect with it,
   **Then** access is refused, and the user's other devices and main password keep working.

---

### User Story 3 - Run rustycloud for my household or small team (Priority: P3)

The person who installs rustycloud becomes its administrator. They create accounts for family
members or teammates, can set a storage limit per account, can reset a forgotten password, and
can disable or delete an account. Each user sees only their own files.

**Why this priority**: Many Nextcloud installs serve a household or small group. It comes after
Stories 1 and 2 because a server with only the administrator's account is already useful.

**Independent Test**: As administrator, create two accounts with a storage limit, sign in as
each, confirm neither can see the other's files, and confirm uploads stop at the limit with a
clear message.

**Acceptance Scenarios**:

1. **Given** a fresh install, **When** the operator completes first-run setup, **Then** an
   administrator account exists, and new accounts can only be created by the administrator.
2. **Given** two regular users, **When** one tries to reach the other's files by any route
   (web interface, file address, or connected client), **Then** access is denied.
3. **Given** a user at their storage limit, **When** they try to upload more, **Then** the upload
   is refused with a message that shows their usage and limit, and existing files are untouched.
4. **Given** the administrator disables an account, **When** that user or any of their devices
   tries to connect, **Then** access is refused, and their files stay on disk untouched.
5. **Given** a user forgot their password, **When** the administrator resets it, **Then** the
   user can sign in with the new password and all their existing sessions are ended.

---

### Edge Cases

- **Disk full**: An upload that runs out of disk space fails with a clear message, and no partial
  or corrupt file is left visible.
- **Interrupted upload**: A large upload interrupted by a dropped connection leaves no partial
  file under the target name. Existing files with that name are unchanged.
- **Changes made directly on disk**: Files the administrator adds, edits or removes directly in
  the storage directory, outside rustycloud, are reflected in rustycloud the next time that
  folder is viewed.
- **Unusual file names**: Names with spaces, accents, emoji, or characters that some operating
  systems disallow are stored and listed exactly as uploaded. Names the server cannot store
  (empty, `.` or `..`, containing `/` or a NUL character, or longer than 255 bytes) are rejected
  with an error that says which rule the name breaks, instead of being silently changed.
- **Path manipulation**: Requests that try to escape the user's storage area (e.g. `../`
  sequences, symbolic links pointing outside it) are refused and logged.
- **Repeated failed sign-ins**: After repeated failed sign-in attempts, further attempts from that
  source are slowed or blocked temporarily, and the attempts are recorded.
- **Very large folders**: A folder containing tens of thousands of files remains browsable.
- **Last administrator**: The administrator cannot disable, delete or demote the only remaining
  administrator account.
- **Deleting an account**: Deleting an account requires confirmation and removes that user's
  files, app passwords and trash. Until then, a disabled account's files remain on disk.
- **Trash retention**: Items in the trash are permanently removed after the retention period or
  when the user empties the trash. Trashed items still count toward storage limits.

## Requirements *(mandatory)*

### Functional Requirements

**Scope**

- **FR-001**: The first release MUST cover file storage, file organization, access from
  third-party clients, and administrator-managed accounts. Calendar, contacts, notes, sharing
  and other groupware features are out of scope.

**Files (Story 1)**

- **FR-002**: Users MUST be able to upload single files, multiple files, and whole folders from
  a web browser.
- **FR-003**: Users MUST be able to create, rename, move, copy and delete files and folders.
- **FR-004**: Users MUST be able to download individual files, and download a folder or a
  multi-file selection as a single archive.
- **FR-005**: The system MUST support individual files of at least 10 GB.
- **FR-006**: The system MUST store each user's files on the server's disk as ordinary files
  and folders with the names and structure the user sees.
- **FR-007**: Deleted items MUST go to a per-user trash, where users can restore them to their
  original location or delete them permanently. Items MUST be kept in the trash for 30 days.
- **FR-008**: The system MUST never overwrite an existing file through the web interface without
  the user's explicit choice (replace or keep both).
- **FR-009**: The file list MUST show name, size, and last-modified time, and MUST be sortable
  by each.

**Client access (Story 2)**

- **FR-010**: The system MUST expose each user's files through an open, widely supported
  file-access standard so that stock desktop file managers, mobile file apps and third-party
  sync tools can list, read, write, move and delete files.
- **FR-011**: Users MUST be able to create named app passwords for devices, see when each was
  last used, and revoke any of them individually.
- **FR-012**: The system MUST detect when a client saves a file based on an outdated copy and
  refuse that save rather than silently overwrite newer content.

**Accounts and administration (Story 3)**

- **FR-013**: The system MUST support multiple user accounts, created only by an administrator.
  There MUST be no self-service sign-up.
- **FR-014**: First-run setup MUST create the administrator account. There MUST be no default
  credentials.
- **FR-015**: Users MUST be able to change their own password. The administrator MUST be able to
  reset a user's password and disable, re-enable or delete an account. A password reset or
  disable MUST end that user's existing sessions.
- **FR-016**: The administrator MUST be able to set an optional storage limit per account and see
  each account's current usage. Uploads that would exceed the limit MUST be refused with a
  message showing usage and limit.
- **FR-017**: Each user MUST be able to access only their own files. The administrator role MUST
  NOT grant access to other users' files through the web interface or connected clients.

**Security**

- **FR-018**: Every page, file and client-access route MUST require authentication. The only
  exceptions are the sign-in page, first-run setup (protected by a one-time secret), a
  health-check endpoint, and the web app's static files, which are the same for every visitor.
  None of these may expose user data.
- **FR-019**: The system MUST limit repeated failed sign-in attempts and record them.
- **FR-020**: The system MUST NOT record passwords, app passwords, session tokens, the
  first-run setup secret or file contents in its logs.

**Operations**

- **FR-021**: An operator MUST be able to install and start rustycloud with a single program
  and one configuration file, with no other services to install.
- **FR-022**: The operator MUST be able to export all account and trash metadata in a
  documented, open format.
- **FR-023**: The system MUST NOT send any usage data or telemetry anywhere.

### Key Entities

- **User account**: A person who can sign in. Has a username, password, role (administrator or
  regular), optional storage limit, enabled/disabled state, and an area of storage that only
  they can access.
- **App password**: A revocable credential for one device or client, belonging to one user.
  Has a name, creation time and last-used time.
- **File / Folder**: An item in a user's storage area. Has a name, location, size, and
  modification time. It corresponds one-to-one with a file or directory on the server's disk.
- **Trash entry**: A deleted item kept for restoration. Records the original location, deletion
  time, and owner.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A person with basic command-line skills, starting from the published instructions,
  reaches a working sign-in page on their own hardware in under 15 minutes.
- **SC-002**: A first-time user can sign in, create a folder and upload a file into it in under
  2 minutes without reading documentation.
- **SC-003**: Transferring a 1 GB file over a local gigabit network, in either direction,
  completes in under 30 seconds.
- **SC-004**: A folder containing 10,000 files lists in the web interface in under 2 seconds.
- **SC-005**: On a device with 1 GB of RAM, 5 users transferring files at the same time complete
  their transfers without errors or the server stopping.
- **SC-006**: At least three common third-party clients work without extra plugins: the
  built-in file manager of at least one desktop operating system, one mobile file app, and one
  sync tool.
- **SC-007**: After rustycloud is stopped, 100% of user files, including items in the trash, can
  be opened directly from the server's disk with their original names and contents. Files
  outside the trash also keep their folder structure.
- **SC-008**: In a test of 100 concurrent conflicting edits from two clients, no version of any
  file is silently lost.
- **SC-009**: In an isolation test, no attempt by one regular user to read, list or modify
  another user's files succeeds, through any interface.

## Assumptions

- rustycloud is installed by one technically comfortable person on hardware they control: a
  home server, NAS, single-board computer or small VPS. Typical installs have 1–20 users.
- Encrypted connections (HTTPS) are expected in production. The install instructions will cover
  a recommended setup, but the specific mechanism is a planning decision.
- Desktop and mobile sync are provided by existing third-party clients that speak the open
  standard (FR-010). A dedicated rustycloud sync client or mobile app is out of scope for v1.
- The web interface is usable from phone browsers but is optimized for desktop. Its technology
  and visual direction are set in the constitution (Technology & Operational Constraints).
- Out of scope for v1: sharing of any kind (public links or between accounts), calendar,
  contacts, notes and other groupware, file version history, full-text search, in-browser
  document editing, chat or video calls, mounting external storage, server-side encryption of
  files at rest, two-factor authentication, single sign-on, and an app/plugin ecosystem.
- The interface is in English only for v1.
- Trash retention of 30 days and a 10 GB minimum file size limit are chosen defaults and may be
  made configurable later.
