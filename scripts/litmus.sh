#!/usr/bin/env bash
# WebDAV conformance check (contracts/webdav.md "Conformance", quickstart.md §4).
#
# Starts rustycloud on a temporary data directory, creates the account "litmus" through
# first-run setup, creates an app password for it through the API, and runs the litmus suites
# basic, copymove, http, locks and props against /dav/.
#
# Passes when basic, copymove, http and locks pass 100%, and the only failures in props are
# dead-property tests (rustycloud does not store dead properties in v1, research R1.6).
#
# Run it inside `nix develop` (needs cargo, curl, jq and litmus). LITMUS_PORT picks the port.
set -euo pipefail

cd "$(dirname "$0")/.."
port="${LITMUS_PORT:-18081}"
base="http://127.0.0.1:${port}"
data="$(mktemp -d)"
server_pid=""

cleanup() {
    if [[ -n "$server_pid" ]]; then
        kill "$server_pid" 2>/dev/null || true
        wait "$server_pid" 2>/dev/null || true
    fi
    rm -rf "$data"
}
trap cleanup EXIT

cargo build --quiet
RUSTYCLOUD_DATA_DIR="$data/data" RUSTYCLOUD_LISTEN="127.0.0.1:${port}" \
    ./target/debug/rustycloud serve >"$data/server.log" 2>&1 &
server_pid=$!

for _ in $(seq 1 100); do
    curl -fs "$base/healthz" >/dev/null 2>&1 && break
    sleep 0.1
done
curl -fs "$base/healthz" >/dev/null || { echo "server did not start:"; cat "$data/server.log"; exit 1; }

jar="$data/cookies"
token="$(cat "$data/data/setup-token")"
jq -n --arg token "$token" '{token: $token, username: "litmus", password: "litmus-password-1"}' |
    curl -fsS -o /dev/null -c "$jar" -H "Origin: $base" -H 'Content-Type: application/json' \
        --data-binary @- "$base/api/v1/setup"
secret="$(curl -fsS -b "$jar" -H "Origin: $base" -H 'Content-Type: application/json' \
    -d '{"name": "litmus"}' "$base/api/v1/me/app-passwords" | jq -r .secret)"

suites=(basic copymove http locks props)
out="$data/litmus.out"
: >"$out"
# One run per suite: litmus stops at the first failing suite otherwise.
for suite in "${suites[@]}"; do
    # litmus writes debug.log and child.log to the working directory: keep them in the temp dir.
    (cd "$data" && TESTS="$suite" litmus "$base/dav/" litmus "$secret") 2>&1 | tee -a "$out" || true
done

# Tests that need dead properties, which v1 does not store (research R1.6): they PROPPATCH or
# read back arbitrary properties. locks/owner_modify sets one on a locked resource.
allowed='^(props/(propset|propget|propextended|propmanyns|propcopy|propmove|propdeletes|propreplace|propnullns|prophighunicode|propremoveset|propsetremove|propvalnspace|propwformed)|locks/owner_modify)$'

status=0
for suite in "${suites[@]}"; do
    if ! grep -q "<- summary for \`$suite'" "$out"; then
        echo "NOT RUN: $suite"
        status=1
    fi
done
current=""
while IFS= read -r line; do
    if [[ "$line" =~ ^-\>\ running\ \`([a-z]+)\' ]]; then
        current="${BASH_REMATCH[1]}"
    elif [[ "$line" =~ ([a-z0-9_]+)\.+\ (FAIL|SKIPPED) ]]; then
        name="$current/${BASH_REMATCH[1]}"
        if [[ "$name" =~ $allowed ]]; then
            echo "allowed (dead property): $name"
        else
            echo "NOT ALLOWED: $name ${BASH_REMATCH[2]}"
            status=1
        fi
    fi
done <"$out"

if [[ $status -eq 0 ]]; then
    echo "litmus: conformance OK"
else
    echo "litmus: conformance FAILED. Last server log lines:"
    tail -n 20 "$data/server.log"
fi
exit $status
