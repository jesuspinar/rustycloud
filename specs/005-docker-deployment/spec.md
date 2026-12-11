# Feature Specification: Docker Deployment

**Feature Branch**: `005-docker-deployment`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "support deploy in docker"

## Clarifications

### Session 2026-12-11

- Q: Where should the operator change compose settings: in a separate `.env` file next to the compose file, or by editing the compose file itself? → A: Every editable value is a variable with a safe default in the compose file; a documented `.env.example` lists them, and the operator copies it to `.env` and sets only what they change. The compose file is never hand-edited.
- Q: Which settings should the `.env` file let the operator change? → A: The practical set: domain (required), certificate-notice email (optional), host data folder (default: named volume), image version tag (default: latest stable), user and group ID (default: fixed unprivileged ID), and log level and format (default: `info` / `text`).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Start rustycloud from a container image (Priority: P1)

A self-hoster who already runs other services in Docker (on a home server, NAS or VPS) wants to
run rustycloud the same way: pull one official image, start one container with a data volume
and a published port, open the setup page, and finish first-run setup. They do not want to
install a binary, write a systemd unit or build anything.

**Why this priority**: This is the whole feature in its smallest useful form. Many NAS systems
and home servers only offer a container runtime, so without this those people cannot run
rustycloud at all.

**Independent Test**: On a clean machine with only Docker installed, start a container from
the published image with one command, read the setup token with one documented command,
complete setup in the browser, upload a file, and see it under the data volume on the host.

**Acceptance Scenarios**:

1. **Given** a machine with Docker and no rustycloud, **When** the operator runs the documented
   single `docker run` command, **Then** the container starts, reports itself healthy, and the
   web UI answers on the published port.
2. **Given** a freshly started container with an empty data volume, **When** the operator runs
   the documented command to read the setup token, **Then** they get the one-time token, and
   the token does not appear in the container's logs.
3. **Given** setup is complete and a user uploads `photos/cat.jpg`, **When** the operator lists
   the data volume on the host, **Then** the file is at `users/<name>/files/photos/cat.jpg` as
   an ordinary file with the same content.
4. **Given** a running container, **When** the operator stops and removes it and starts a new
   one with the same data volume, **Then** all accounts, files, app passwords and trash
   contents are still there, and setup is not asked for again.
5. **Given** a running container, **When** a WebDAV client connects to `/dav/` on the published
   port with an app password, **Then** it works exactly as with a native install.

---

### User Story 2 - Deploy with a compose file behind HTTPS (Priority: P2)

An operator wants a repeatable, version-controlled deployment: a compose file they copy from
the documentation, edit one or two values in (their domain name), and bring up with one
command. It runs rustycloud together with an HTTPS reverse proxy that obtains a certificate
automatically, so the result is safe to expose to the internet.

**Why this priority**: Exposing rustycloud to the internet requires HTTPS (Principle IV). A
ready-made, secure compose example turns US1 into a production deployment and matches what
the existing install guide offers for systemd.

**Independent Test**: Copy the documented compose example to a server with a public domain
name, set the domain, run one command, and sign in over HTTPS from another device. Check that
rustycloud itself is not reachable from outside except through the proxy.

**Acceptance Scenarios**:

1. **Given** the example compose file, unedited, and a `.env` file with the operator's domain
   set, **When** they bring it up, **Then** rustycloud is served over HTTPS at that domain with a valid certificate, and
   session cookies are marked `Secure`.
2. **Given** the compose deployment, **When** someone tries to reach rustycloud's own port
   directly from outside the host, **Then** the connection is refused: only the proxy is
   published.
3. **Given** the compose deployment, **When** a client fails to sign in repeatedly, **Then**
   sign-in throttling applies to the real client address, not to the proxy's address.
4. **Given** the compose deployment, **When** the operator wants to change a setting such as
   the log level, **Then** they change it in the `.env` file and recreate the containers,
   without editing the compose file or rebuilding the image.
5. **Given** an operator's `.env` file and a newer version of the compose example, **When** they
   replace the compose file with the new one, **Then** their settings still apply with no merge
   or re-editing.

---

### User Story 3 - Upgrade by pulling a newer image (Priority: P2)

An operator running rustycloud in a container wants to upgrade by pulling a newer image and
recreating the container, with no manual migration steps, and to be able to pin a specific
version so upgrades only happen when they choose.

**Why this priority**: Principle II requires effortless upgrades. A container deployment that
cannot be upgraded safely is a trap that pushes people back to old, insecure versions.

**Independent Test**: Run a container from an older release tag with some data, switch to a
newer tag, recreate the container, and verify all data is present and the new version runs.

**Acceptance Scenarios**:

1. **Given** a container running release N with existing data, **When** the operator switches to
   the image for release N+1 and recreates the container, **Then** data migrations apply
   automatically and all accounts and files are intact.
2. **Given** the published images, **When** the operator looks for a specific version, **Then**
   each release is available under its exact version tag, and a moving tag points to the latest
   stable release.
3. **Given** a running container, **When** the operator stops it (for example during an
   upgrade), **Then** in-flight requests are allowed to finish for up to 10 seconds and the
   container exits cleanly, with no interrupted write leaving a corrupt file or database.

---

### User Story 4 - Run administrative commands in the container (Priority: P3)

An administrator locked out of their account, or wanting a metadata export, needs to run
rustycloud's existing command-line tools (`admin reset-password`, `export`) against the data of
a running container, without stopping it.

**Why this priority**: These commands already exist for native installs and are the recovery
path for a locked-out administrator. They are rarely needed, but without them a container
deployment has no way back in.

**Independent Test**: With a container running, reset a user's password and produce an export
using the documented container commands, then sign in with the new password.

**Acceptance Scenarios**:

1. **Given** a running container, **When** the administrator runs the documented
   reset-password command and enters a new password, **Then** the password changes and that
   user's sessions end, without restarting the container.
2. **Given** a running container, **When** the administrator runs the documented export command,
   **Then** they receive the export as a file on the host, in the same format as a native
   install produces.

---

### Edge Cases

- The host directory mounted as the data volume is owned by a user the container process cannot
  write to: the container MUST exit with a clear message naming the directory and the problem,
  not start half-working.
- The operator forgets to mount a data volume: the documentation and startup log MUST make it
  clear that data will be lost when the container is removed.
- Files written by rustycloud into a host-mounted directory must be readable and manageable by
  the host user who owns that directory, so the data stays usable without rustycloud
  (Principle III).
- Two containers are started against the same data volume at once: the second MUST refuse to
  start rather than corrupt the database.
- The host is an aarch64 single-board computer: the same image name MUST work without the
  operator choosing an architecture.
- The container runtime runs the container with a read-only root filesystem or with all
  optional privileges dropped: rustycloud MUST still run, writing only to its data volume.
- The operator sets `RUSTYCLOUD_LISTEN` to something other than the default inside the
  container: the health check and documentation MUST still work or say what to change.
- The image is started on a host with little memory (1 GB device): it must behave as the native
  binary does.

## Requirements *(mandatory)*

### Functional Requirements

**Image**

- **FR-001**: The project MUST provide an official container image that runs the rustycloud
  server with the web interface included, needing no other containers or services to work.
- **FR-002**: The image MUST be available for Linux on x86_64 and aarch64 under a single name,
  with the right architecture chosen automatically by the container runtime.
- **FR-003**: Each release MUST be published as an image tagged with its exact version, and a
  moving tag MUST point to the latest stable release. The image MUST be buildable from a
  checkout of the repository with one documented command.
- **FR-004**: The image MUST contain only what rustycloud needs to run, so its download is small
  and it carries as little third-party software as possible to keep patched.
- **FR-005**: The image MUST report the same version as the release it is tagged with.

**Running**

- **FR-006**: With no configuration beyond a data volume and a published port, the container MUST
  start the server listening on all interfaces inside the container on port 8080, and store
  everything under one well-known data directory meant to be mounted as a volume.
- **FR-007**: All existing settings MUST be configurable in the container through the existing
  environment variables or a mounted settings file, with the same precedence as a native
  install. No setting may require rebuilding the image.
- **FR-008**: The container process MUST NOT run as root. It MUST work with a read-only root
  filesystem and with all optional Linux capabilities dropped, writing only to its data
  directory.
- **FR-009**: Operators MUST be able to choose which user and group ID the process runs as, so
  files in a host-mounted data directory belong to a host account of their choice.
- **FR-010**: If the data directory is missing, not writable, or already in use by another running
  instance, the container MUST exit with a non-zero status and a log message saying which
  directory and what is wrong.
- **FR-011**: The image MUST declare a health check based on the existing public health endpoint,
  so the runtime can report the container as healthy or unhealthy.
- **FR-012**: On a stop request from the runtime, the server MUST stop accepting new requests,
  let in-flight requests finish for up to 10 seconds, and exit cleanly.
- **FR-013**: Logs MUST go to the container's standard output so the runtime's log tools show
  them, in either the text or the structured format. The first-run setup token MUST NOT appear in
  the logs; the log line MUST instead show the command that reads it inside the container.

**Upgrades and administration**

- **FR-014**: Starting a newer image against an existing data directory MUST apply data migrations
  automatically, as a native upgrade does.
- **FR-015**: The existing `export` and `admin reset-password` commands MUST be runnable against a
  running container's data using the runtime's standard "run a command in a container" facility,
  with the documentation giving the exact commands.

**Documentation and examples**

- **FR-016**: The documentation MUST include a single-command quick start (US1), including how to
  read the setup token.
- **FR-017**: The repository MUST include an example compose file that runs rustycloud behind an
  HTTPS reverse proxy with automatic certificates, publishes only the proxy's ports, and sets
  the public URL and trusted proxy settings so `Secure` cookies and sign-in throttling work
  correctly.
- **FR-017a**: Every value an operator may need to change in the compose example MUST be a
  variable with a safe default, read from a `.env` file next to the compose file. Operators MUST
  NOT need to edit the compose file itself. The repository MUST include a `.env.example` that
  lists every variable with a one-line explanation and its default, and marks which ones are
  required (at least the domain name). A required variable left unset MUST make the deployment
  fail to start with a message naming the variable, not start with a placeholder domain.
- **FR-017b**: The `.env.example` MUST offer exactly these variables:

  | Setting | Required | Default |
  |---|---|---|
  | Domain name people use to reach rustycloud (also sets the public URL) | Yes | none |
  | Email address for certificate expiry notices | No | unset (certificates still issued) |
  | Host folder for rustycloud's data | No | a named volume managed by the runtime |
  | rustycloud image version tag | No | the moving latest-stable tag |
  | User and group ID the server runs as | No | the image's fixed unprivileged ID |
  | Log level | No | `info` |
  | Log format | No | `text` |

  Other existing settings stay available through the runtime's standard environment mechanism
  but are not listed in `.env.example`, to keep the quick start short.
- **FR-018**: The documentation MUST cover upgrading, pinning a version, backing up the data
  volume, running the admin commands, and choosing the user and group ID for host-mounted
  directories.
- **FR-019**: The documentation MUST warn that running without a persistent data volume loses all
  data when the container is removed, and that exposing the plain HTTP port to the internet
  sends passwords unencrypted.

### Key Entities

- **Container image**: The packaged, runnable form of one rustycloud release for one or more
  architectures. Identified by a name and a tag (exact version, or the moving latest-stable tag).
- **Data volume**: The one persistent location holding the database, setup token and every user's
  files. Its layout is identical to a native install's data directory, so data can move between
  a container and a native install by copying the directory.
- **Compose example**: A ready-to-copy deployment description that runs rustycloud and an HTTPS
  reverse proxy together with the settings needed for them to cooperate securely. It is used
  unedited; all operator choices come from the environment file.
- **Environment file (`.env`)**: The operator's own settings for the compose deployment, copied
  from `.env.example`. It holds only the values they change (from the set in FR-017b) and
  survives replacing the compose file during upgrades.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A person with basic command-line skills and Docker already installed goes from
  nothing to a completed first-run setup in under 5 minutes using only the quick start.
- **SC-002**: The compose example brings up an HTTPS deployment on a fresh server with a domain
  name in under 15 minutes, setting no more than two values in the `.env` file (the domain, and
  optionally the certificate email) and editing the compose file not at all.
- **SC-003**: Upgrading to the next release by switching the image tag and recreating the
  container preserves 100% of accounts, files, app passwords and trash items, with no manual
  steps.
- **SC-004**: The compressed image download for one architecture is under 30 MB.
- **SC-005**: The containerized server idles under 64 MB of resident memory with one active user
  and stays usable on a 1 GB RAM device, the same budget as a native install.
- **SC-006**: A data directory created by a container can be used by a native install, and the
  reverse, with no conversion, and all files are readable on the host by the chosen user.
- **SC-007**: A container stop completes within 10 seconds in 100% of trials during an active
  upload, with no corrupted database and no partially written file left in the user's visible
  file tree.
- **SC-008**: The image passes a container vulnerability scan with no known high or critical
  issues at release time.

## Assumptions

- "Docker" includes compatible runtimes (Podman, containerd-based NAS UIs); the image and
  examples use the common, standard container image and compose formats, and are validated
  with Docker.
- Images are published to a public container registry associated with the project's existing
  source repository, next to the existing release binaries, which remain available. The
  systemd install path stays supported and unchanged.
- HTTPS in the compose example is handled by the same reverse proxy the existing install guide
  recommends, so there is one HTTPS story across both guides. rustycloud itself does not gain
  built-in TLS in this feature.
- Container orchestration platforms (Kubernetes, Helm charts, Swarm) are out of scope. Operators
  may use the image there, but no manifests are provided or tested.
- Only Linux containers on x86_64 and aarch64 are supported, matching the constitution's
  platform list. 32-bit ARM is out of scope.
- The default user and group ID is a fixed, documented unprivileged ID. Matching a host user is
  the operator's choice through the runtime's standard user option (FR-009), or the user and
  group ID variable in `.env` for the compose deployment (FR-017b); the image does not change
  file ownership on startup.
- No new runtime behavior is added to rustycloud beyond what the container needs (clear
  data-directory errors, the setup-token log hint, single-instance protection if it does not
  already exist). No feature becomes container-only.
- Publishing images is part of the release process; automated build pipelines are a means to
  that end and are decided in the plan.
