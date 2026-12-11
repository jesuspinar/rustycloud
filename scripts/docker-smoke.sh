#!/usr/bin/env bash
# Checks the rustycloud container image and the compose example through their public interfaces
# (HTTP and the CLI). Needs Docker Engine >= 24 and Docker Compose >= 2.23; not run by cargo test.
#
#   scripts/docker-smoke.sh <image-tarball> [step] [native-data-dir]
#
# <image-tarball>    the output of `nix build .#docker-image` (usually ./result)
# [step]             all (default), image, run, compose, stop or admin
# [native-data-dir]  optional, for the `stop` step: a data directory created by the previous
#                    release's native binary, to check it migrates in a container (SC-003, SC-006)
#
# Steps follow specs/005-docker-deployment/quickstart.md.
set -euo pipefail

TARBALL=${1:?usage: scripts/docker-smoke.sh <image-tarball> [all|image|run|compose|stop|admin] [native-data-dir]}
STEP=${2:-all}
NATIVE_DATA=${3:-}
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' "$REPO/Cargo.toml" | head -n1)
IMAGE="ghcr.io/jesuspinar/rustycloud:$VERSION"
PREFIX="rc-smoke-$$"
WORK=$(mktemp -d)
ADMIN=smokeadmin
ADMIN_PASSWORD='smoke-password-1'

# ---------------------------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------------------------

log() { printf '\n== %s\n' "$*"; }
pass() { printf '   ok: %s\n' "$*"; }
fail() {
    printf '   FAIL: %s\n' "$*" >&2
    exit 1
}

cleanup() {
    set +e
    docker ps -aq --filter "name=$PREFIX" | xargs -r docker rm -f >/dev/null 2>&1
    docker volume ls -q --filter "name=$PREFIX" | xargs -r docker volume rm -f >/dev/null 2>&1
    if [[ -f "$WORK/compose/compose.yaml" ]]; then
        (cd "$WORK/compose" && docker compose down -v >/dev/null 2>&1)
    fi
    # Bind-mounted folders hold files owned by the container's user: remove them as root in a
    # throwaway container, so no sudo is needed on the host.
    docker run --rm -v "$WORK:/w" alpine:3 sh -c 'rm -rf /w/* /w/.[!.]*' >/dev/null 2>&1
    rm -rf "$WORK"
}
trap cleanup EXIT

# A free TCP port on the host.
free_port() {
    local port
    while :; do
        port=$((20000 + RANDOM % 20000))
        if ! (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
            echo "$port"
            return
        fi
    done
}

# Waits until a container reports "healthy" (or fails after $2 seconds, default 60).
wait_healthy() {
    local name=$1 limit=${2:-60} status
    for ((i = 0; i < limit; i++)); do
        status=$(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || echo missing)
        [[ $status == healthy ]] && return 0
        [[ $(docker inspect -f '{{.State.Running}}' "$name" 2>/dev/null) == true ]] || {
            docker logs "$name" >&2 || true
            fail "$name stopped before it became healthy"
        }
        sleep 1
    done
    docker logs "$name" >&2 || true
    fail "$name not healthy after ${limit}s (status: $status)"
}

# Starts a container from the image: start <name> <docker run options...>
start() {
    local name=$1
    shift
    docker run -d --name "$name" --stop-timeout 15 "$@" "$IMAGE" >/dev/null
}

# Whether text matches an extended regex: has <text> <regex>. Matching captured text instead of
# piping into `grep -q` avoids SIGPIPE failures under `set -o pipefail`.
has() { grep -qE -- "$2" <<<"$1"; }

# Runs a command that must fail; prints its combined output. expect_failure <cmd...>
expect_failure() {
    local out
    if out=$("$@" 2>&1); then
        printf '%s\n' "$out" >&2
        fail "expected failure: $*"
    fi
    printf '%s\n' "$out"
}

# Completes first-run setup over HTTP and signs in. Writes the session cookie jar to $WORK/$1.jar.
# setup_and_login <container> <base-url>
setup_and_login() {
    local name=$1 base=$2 token jar="$WORK/$1.jar"
    token=$(docker exec "$name" rustycloud setup-token)
    [[ ${#token} -eq 43 ]] || fail "setup token has length ${#token}, expected 43"
    curl -fsS -X POST "$base/api/v1/setup" -H 'Content-Type: application/json' \
        -d "{\"token\":\"$token\",\"username\":\"$ADMIN\",\"password\":\"$ADMIN_PASSWORD\"}" \
        -c "$jar" -o /dev/null || fail "first-run setup over HTTP failed"
    login "$base" "$jar" "$ADMIN_PASSWORD"
    echo "$token"
}

# Signs in and stores the cookies: login <base-url> <cookie-jar> <password>
login() {
    curl -fsS -X POST "$1/api/v1/session" -H 'Content-Type: application/json' \
        -d "{\"username\":\"$ADMIN\",\"password\":\"$3\"}" -c "$2" -o /dev/null
}

# Requests from curl carry no Origin / Sec-Fetch-Site header, so the API's cross-site check
# treats them as non-browser requests and needs no extra header.

# Uploads a file: upload <base-url> <cookie-jar> <remote path> <local file>
upload() {
    curl -fsS -X PUT "$1/api/v1/content/$3" -b "$2" --data-binary "@$4" -o /dev/null
}

# Lists a folder as JSON: list <base-url> <cookie-jar> <remote path>
list() { curl -fsS "$1/api/v1/tree/$3" -b "$2"; }

# Runs a shell command on a named volume or host folder (mounted at /d) in a throwaway Alpine
# container, since the rustycloud image has no shell: in_volume <volume-or-path> <shell command>
in_volume() {
    docker run --rm -v "$1:/d" --entrypoint '' alpine:3 sh -c "$2"
}

# ---------------------------------------------------------------------------------------------
# Steps (quickstart.md)
# ---------------------------------------------------------------------------------------------

# Step 1 (FR-001, FR-004, FR-005, SC-004): what the image is.
step_image() {
    log "image: configuration, version and size"
    local user health version size
    user=$(docker image inspect -f '{{.Config.User}}' "$IMAGE")
    [[ $user == 10001:10001 ]] || fail "image user is '$user', expected 10001:10001"
    pass "runs as 10001:10001"
    health=$(docker image inspect -f '{{json .Config.Healthcheck.Test}}' "$IMAGE")
    [[ $health == '["CMD","/bin/rustycloud","healthcheck"]' ]] || fail "health check is $health"
    pass "health check: $health"
    [[ $(docker image inspect -f '{{json .Config.Volumes}}' "$IMAGE") == null ]] ||
        fail "the image declares a VOLUME (research R7)"
    pass "no VOLUME declared"
    version=$(docker run --rm "$IMAGE" --version)
    [[ $version == "rustycloud $VERSION" ]] || fail "--version printed '$version'"
    pass "$version"
    size=$(docker save "$IMAGE" | gzip -c | wc -c)
    ((size < 30 * 1024 * 1024)) || fail "compressed image is $size bytes (limit 30 MB)"
    pass "compressed size $((size / 1024)) KiB"
}

# Steps 2-4 (US1, FR-006 to FR-013): one-command start, setup token, persistence, failure modes.
step_run() {
    local c="$PREFIX-run" vol="$PREFIX-data" port base token
    port=$(free_port)
    base="http://127.0.0.1:$port"

    log "run: single-command start"
    start "$c" -p "127.0.0.1:$port:8080" -v "$vol:/data"
    wait_healthy "$c" 40
    pass "healthy"

    log "run: setup token and first-run setup"
    token=$(setup_and_login "$c" "$base")
    local logs out
    logs=$(docker logs "$c" 2>&1)
    if has "$logs" "$token"; then fail "setup token found in the logs"; fi
    has "$logs" "or print it with: rustycloud setup-token" ||
        fail "the setup log line does not name the setup-token command"
    pass "token readable with 'rustycloud setup-token', never logged"
    out=$(expect_failure docker exec "$c" rustycloud setup-token)
    has "$out" "already complete" ||
        fail "setup-token after setup should say setup is complete"

    log "run: files are plain files in the volume"
    mkdir -p "$WORK/photos" && head -c 4096 /dev/urandom >"$WORK/photos/cat.jpg"
    upload "$base" "$WORK/$c.jar" photos/cat.jpg "$WORK/photos/cat.jpg"
    out=$(in_volume "$vol" "stat -c '%u:%g %s' /d/users/$ADMIN/files/photos/cat.jpg")
    [[ $out == "10001:10001 4096" ]] ||
        fail "uploaded file not found as users/$ADMIN/files/photos/cat.jpg owned by 10001"
    pass "users/$ADMIN/files/photos/cat.jpg, owner 10001, 4096 bytes"

    log "run: data survives removing the container"
    docker rm -f "$c" >/dev/null
    start "$c" -p "127.0.0.1:$port:8080" -v "$vol:/data"
    wait_healthy "$c" 40
    login "$base" "$WORK/$c.jar" "$ADMIN_PASSWORD" || fail "sign-in failed after re-creating the container"
    has "$(list "$base" "$WORK/$c.jar" photos)" '"cat\.jpg"' || fail "cat.jpg missing after re-creation"
    has "$(curl -fsS "$base/api/v1/setup")" '"required": ?false' || fail "setup offered again"
    pass "account and files kept, setup not offered again"

    log "run: read-only root, no capabilities"
    start "$PREFIX-ro" --read-only --cap-drop ALL --security-opt no-new-privileges -v "$PREFIX-ro:/data"
    wait_healthy "$PREFIX-ro" 40
    pass "healthy with --read-only --cap-drop ALL"

    log "run: a second instance on the same data is refused"
    out=$(expect_failure docker run --rm -v "$vol:/data" "$IMAGE")
    has "$out" "already in use by another running rustycloud" ||
        fail "second instance did not report the lock"
    pass "refused with the 'already in use' message"

    log "run: a host folder the container cannot write"
    mkdir -p "$WORK/root-owned"
    docker run --rm -v "$WORK/root-owned:/d" alpine:3 sh -c 'chown 0:0 /d && chmod 0755 /d'
    out=$(expect_failure docker run --rm -v "$WORK/root-owned:/data" "$IMAGE")
    has "$out" "is not writable by uid 10001, gid 10001.*chown -R 10001:10001" ||
        fail "unwritable folder did not give the documented message"
    pass "refused with the uid/gid and chown hint"

    log "run: --user matching a host folder"
    docker run --rm -v "$WORK/root-owned:/d" alpine:3 chown 1000:1000 /d
    start "$PREFIX-uid" --user 1000:1000 -v "$WORK/root-owned:/data"
    wait_healthy "$PREFIX-uid" 40
    [[ $(stat -c '%u' "$WORK/root-owned/rustycloud.db") == 1000 ]] || fail "database not owned by 1000"
    pass "files in the host folder belong to 1000:1000"

    log "run: no volume mounted"
    start "$PREFIX-novol"
    wait_healthy "$PREFIX-novol" 40
    has "$(docker logs "$PREFIX-novol" 2>&1)" "is not a mounted volume" || fail "no warning without a volume"
    pass "warns that data is lost with the container"

    log "run: another listen port"
    start "$PREFIX-port" -e RUSTYCLOUD_LISTEN=0.0.0.0:9000 -v "$PREFIX-port:/data"
    wait_healthy "$PREFIX-port" 40
    pass "health check follows RUSTYCLOUD_LISTEN"

    docker rm -f "$PREFIX-ro" "$PREFIX-uid" "$PREFIX-novol" "$PREFIX-port" >/dev/null
}
# Step 7 and a local stand-in for step 9 (US2, FR-017 to FR-017b): the compose example and .env.
step_compose() {
    local dir="$WORK/compose" out
    mkdir -p "$dir"
    cp "$REPO/docs/examples/docker/compose.yaml" "$dir/compose.yaml"
    cp "$REPO/docs/examples/docker/.env.example" "$dir/.env"
    cd "$dir"

    # Renders the configuration with extra variables: render VAR=value...
    render() { env "$@" docker compose config 2>&1; }

    log "compose: DOMAIN is required"
    out=$(expect_failure docker compose config)
    has "$out" "required variable DOMAIN is missing a value" || fail "no DOMAIN error: $out"
    has "$out" "Set DOMAIN in .env" || fail "the DOMAIN error does not say what to do: $out"
    pass "refuses to start without DOMAIN"

    sed -i 's/^DOMAIN=.*/DOMAIN=cloud.example.com/' .env

    log "compose: defaults with only DOMAIN set"
    out=$(render)
    has "$out" "RUSTYCLOUD_PUBLIC_URL: https://cloud.example.com" || fail "public URL not set"
    has "$out" "read_only: true" || fail "rustycloud is not read-only"
    has "$out" "internal: true" || fail "backend network is not internal"
    has "$out" "image: ghcr.io/jesuspinar/rustycloud:latest" || fail "default image tag is not latest"
    has "$out" "user: 10001:10001" || fail "default user is not 10001:10001"
    has "$out" "RUSTYCLOUD_LOG__LEVEL: info" || fail "default log level is not info"
    has "$out" "RUSTYCLOUD_LOG__FORMAT: text" || fail "default log format is not text"
    has "$out" "type: volume" || fail "default data location is not a volume"
    has "$out" "email" && fail "an email line is rendered without ACME_EMAIL"
    [[ $(docker compose config --format json | jq '.services.rustycloud.ports // [] | length') == 0 ]] ||
        fail "rustycloud publishes ports"
    pass "https public URL, read-only, internal network, no published rustycloud port, defaults"

    log "compose: every .env variable takes effect"
    has "$(render ACME_EMAIL=me@example.com)" "email me@example.com" || fail "ACME_EMAIL ignored"
    out=$(render DATA_LOCATION=/srv/rc)
    has "$out" "type: bind" && has "$out" "source: /srv/rc" || fail "DATA_LOCATION path is not a bind mount"
    has "$(render IMAGE_TAG=0.1.0)" "image: ghcr.io/jesuspinar/rustycloud:0.1.0" || fail "IMAGE_TAG ignored"
    has "$(render PUID=1000 PGID=1001)" "user: 1000:1001" || fail "PUID/PGID ignored"
    out=$(render LOG_LEVEL=debug LOG_FORMAT=json)
    has "$out" "RUSTYCLOUD_LOG__LEVEL: debug" && has "$out" "RUSTYCLOUD_LOG__FORMAT: json" ||
        fail "LOG_LEVEL/LOG_FORMAT ignored"
    pass "ACME_EMAIL, DATA_LOCATION, IMAGE_TAG, PUID/PGID, LOG_LEVEL, LOG_FORMAT"

    log "compose: running stack with a local certificate"
    # localhost gets a certificate from Caddy's own local CA, so no public domain is needed here.
    sed -i 's/^DOMAIN=.*/DOMAIN=localhost/' .env
    printf 'IMAGE_TAG=%s\n' "$VERSION" >>.env
    docker compose up -d --wait --wait-timeout 90 || {
        docker compose logs >&2
        fail "the stack did not become healthy"
    }
    out=$(curl -fsSk --resolve "localhost:443:127.0.0.1" https://localhost/healthz) ||
        fail "rustycloud not reachable through Caddy"
    [[ $out == ok ]] || fail "/healthz through Caddy returned '$out'"
    pass "rustycloud healthy behind Caddy over HTTPS"
    docker compose down -v >/dev/null
    cd "$REPO"
}
# Step 5 (US3, FR-012, FR-014, SC-003, SC-005, SC-006, SC-007): stopping, memory, migration.
step_stop() {
    local c="$PREFIX-stop" vol="$PREFIX-stop" port base started elapsed mem mib out
    port=$(free_port)
    base="http://127.0.0.1:$port"

    log "stop: idle memory with one signed-in user"
    start "$c" -p "127.0.0.1:$port:8080" -v "$vol:/data"
    wait_healthy "$c" 40
    setup_and_login "$c" "$base" >/dev/null
    sleep 5
    mem=$(docker stats --no-stream --format '{{.MemUsage}}' "$c" | awk '{print $1}')
    case $mem in
    *KiB) ;;
    *MiB)
        mib=${mem%MiB}
        ((${mib%.*} < 64)) || fail "idle memory $mem (limit 64 MiB)"
        ;;
    *) fail "idle memory $mem (limit 64 MiB)" ;;
    esac
    pass "idle memory $mem"

    log "stop: during a 1 GB upload"
    head -c 1G /dev/zero >"$WORK/big.bin"
    curl -sS -X PUT "$base/api/v1/content/big.bin" -b "$WORK/$c.jar" --limit-rate 50M \
        --data-binary "@$WORK/big.bin" -o /dev/null 2>/dev/null &
    sleep 3
    started=$(date +%s)
    docker stop --time 15 "$c" >/dev/null
    elapsed=$(($(date +%s) - started))
    wait || true
    ((elapsed <= 10)) || fail "stopping took ${elapsed}s (limit 10 s)"
    pass "stopped in ${elapsed}s"
    out=$(in_volume "$vol" "ls -la /d/users/$ADMIN/files/")
    if has "$out" "big\.bin"; then
        # Only a complete upload may appear; an interrupted one stays a .part file in uploads/.
        [[ $(in_volume "$vol" "stat -c %s /d/users/$ADMIN/files/big.bin") == 1073741824 ]] ||
            fail "a partial big.bin is visible in the user's files"
    fi
    pass "no partial file in the user's files"
    docker start "$c" >/dev/null
    wait_healthy "$c" 40
    pass "healthy again after the interrupted upload"
    docker rm -f "$c" >/dev/null

    if [[ -z $NATIVE_DATA ]]; then
        log "stop: native data directory not given, migration check skipped"
        return
    fi
    log "stop: a data directory from the previous native release"
    local copy="$WORK/native" before after
    cp -a "$NATIVE_DATA" "$copy"
    docker run --rm -v "$copy:/d" alpine:3 chown -R 10001:10001 /d
    # Only the user-visible trees: startup may remove stale uploads/*.part, which is intended.
    before=$(in_volume "$copy" "cd /d/users && find */files */trash | sort")
    start "$PREFIX-mig" -p "127.0.0.1:$port:8080" -v "$copy:/data"
    wait_healthy "$PREFIX-mig" 60
    after=$(in_volume "$copy" "cd /d/users && find */files */trash | sort")
    [[ $before == "$after" ]] || fail "the user file tree changed during migration"
    has "$(curl -fsS "$base/api/v1/setup")" '"required": ?false' || fail "accounts missing after migration"
    pass "migrated; every file and trash item is still there"
    docker rm -f "$PREFIX-mig" >/dev/null
}

# Step 6 (US4, FR-015): admin commands inside a running container.
step_admin() {
    local c="$PREFIX-admin" vol="$PREFIX-admin" port base
    port=$(free_port)
    base="http://127.0.0.1:$port"
    start "$c" -p "127.0.0.1:$port:8080" -v "$vol:/data"
    wait_healthy "$c" 40
    setup_and_login "$c" "$base" >/dev/null

    log "admin: export to a host file"
    docker exec "$c" rustycloud export >"$WORK/export.json"
    jq -e --arg u "$ADMIN" '[.. | strings] | index($u) != null' "$WORK/export.json" >/dev/null ||
        fail "the export does not mention $ADMIN"
    pass "export written on the host and lists $ADMIN"

    log "admin: reset a password without a restart"
    printf '%s\n' 'smoke-password-2' |
        docker exec -i "$c" rustycloud admin reset-password "$ADMIN" --password-stdin
    login "$base" "$WORK/$c.new.jar" 'smoke-password-2' || fail "sign-in with the new password failed"
    [[ $(curl -s -o /dev/null -w '%{http_code}' "$base/api/v1/me" -b "$WORK/$c.jar") == 401 ]] ||
        fail "the old session still works after the reset"
    pass "new password works, old session ended, container never restarted"
    docker rm -f "$c" >/dev/null
}

# ---------------------------------------------------------------------------------------------

command -v docker >/dev/null || fail "docker is not installed"
log "loading $TARBALL"
docker load <"$TARBALL" >/dev/null
docker image inspect "$IMAGE" >/dev/null || fail "the tarball does not contain $IMAGE"

case $STEP in
all)
    step_image
    step_run
    step_compose
    step_stop
    step_admin
    ;;
image | run | compose | stop | admin) "step_$STEP" ;;
*) fail "unknown step: $STEP" ;;
esac
log "all checks passed ($STEP)"
