#!/usr/bin/env bash
# Performance checks for quickstart.md §7 (SC-003, SC-004, SC-005, idle RSS), run against a
# release binary on loopback. The server runs in a systemd scope capped at 1 GiB RAM, no swap.
# Usage: scripts/perf.sh <rustycloud binary> <work dir>
# Needs curl, jq, bc and rclone, e.g. `nix shell nixpkgs#rclone nixpkgs#bc nixpkgs#jq`. Writes
# about 4.5 GB under <work dir>, which it deletes first.
set -euo pipefail

bin="$(realpath "$1")"
work="$2"
port=18090
base="http://127.0.0.1:${port}"
rm -rf "$work"
mkdir -p "$work"
data="$work/data"
jar="$work/cookies"

systemd-run --user --scope --quiet --unit="rc-perf-$$" -p MemoryMax=1G -p MemorySwapMax=0 \
    env RUSTYCLOUD_DATA_DIR="$data" RUSTYCLOUD_LISTEN="127.0.0.1:${port}" RUSTYCLOUD_LOG__LEVEL=warn \
    "$bin" serve >"$work/server.log" 2>&1 &
for _ in $(seq 1 100); do curl -fs "$base/healthz" >/dev/null 2>&1 && break; sleep 0.1; done
pid="$(pgrep -xf "$bin serve" | head -1)"
cg="/sys/fs/cgroup$(cut -d: -f3 "/proc/$pid/cgroup")"
cleanup() { kill "$pid" 2>/dev/null || true; }
trap cleanup EXIT

token="$(cat "$data/setup-token")"
jq -n --arg t "$token" '{token: $t, username: "perf", password: "perf-password-1"}' |
    curl -fsS -o /dev/null -c "$jar" -H "Origin: $base" -H 'Content-Type: application/json' \
        --data-binary @- "$base/api/v1/setup"
secret="$(curl -fsS -b "$jar" -H "Origin: $base" -H 'Content-Type: application/json' \
    -d '{"name": "perf"}' "$base/api/v1/me/app-passwords" | jq -r .secret)"
curl -fsS -o /dev/null -b "$jar" "$base/api/v1/me"
sleep 2
echo "idle_rss_kb=$(ps -o rss= -p "$pid" | tr -d ' ')"

# SC-003: 1 GiB up and down, WebDAV and web API.
head -c 1073741824 /dev/urandom >"$work/1G.bin"
want="$(sha256sum <"$work/1G.bin" | cut -d' ' -f1)"
t() { local s e; s=$(date +%s.%N); "$@"; e=$(date +%s.%N); echo "$e - $s" | bc; }
echo "sc003_dav_put_s=$(t curl -fsS -o /dev/null -u "perf:$secret" -T "$work/1G.bin" "$base/dav/1G.bin")"
echo "sc003_dav_get_s=$(t curl -fsS -u "perf:$secret" -o "$work/1G.down" "$base/dav/1G.bin")"
[[ "$(sha256sum <"$work/1G.down" | cut -d' ' -f1)" == "$want" ]] && echo "sc003_dav_sha256=match"
rm -f "$work/1G.down"
echo "sc003_api_put_s=$(t curl -fsS -o /dev/null -b "$jar" -H "Origin: $base" -T "$work/1G.bin" "$base/api/v1/content/1G-api.bin")"
echo "sc003_api_get_s=$(t curl -fsS -b "$jar" -o "$work/1G.down" "$base/api/v1/content/1G-api.bin")"
[[ "$(sha256sum <"$work/1G.down" | cut -d' ' -f1)" == "$want" ]] && echo "sc003_api_sha256=match"
rm -f "$work/1G.down"

# SC-004 (server side): one folder with 10,000 entries.
big="$data/users/perf/files/big"
mkdir -p "$big"
(cd "$big" && seq -f 'file-%05g.txt' 1 10000 | xargs touch)
echo "sc004_api_list_s=$(t curl -fsS -o "$work/list.json" -b "$jar" "$base/api/v1/tree/big")"
echo "sc004_api_entries=$(jq '.entries | length' "$work/list.json" 2>/dev/null || jq 'length' "$work/list.json")"
echo "sc004_dav_propfind_s=$(t curl -fsS -o /dev/null -u "perf:$secret" -X PROPFIND -H 'Depth: 1' "$base/dav/big/")"

# SC-005: five parallel rclone copies of mixed files (one 200 MiB file + 300 small files each).
for i in 1 2 3 4 5; do
    src="$work/src$i"
    mkdir -p "$src/small"
    head -c 209715200 /dev/urandom >"$src/large.bin"
    for j in $(seq 1 300); do head -c $((RANDOM * 4)) /dev/urandom >"$src/small/f$j.bin"; done
done
export RCLONE_CONFIG_RC_TYPE=webdav RCLONE_CONFIG_RC_URL="$base/dav/" RCLONE_CONFIG_RC_VENDOR=other
export RCLONE_CONFIG_RC_USER=perf RCLONE_CONFIG_RC_PASS="$(rclone obscure "$secret")"
s=$(date +%s.%N)
fails=0
rclone_pids=()
for i in 1 2 3 4 5; do
    rclone copy --transfers 4 "$work/src$i" "rc:job$i" >"$work/rclone$i.log" 2>&1 &
    rclone_pids+=($!)
done
for job in "${rclone_pids[@]}"; do wait "$job" || fails=$((fails + 1)); done
e=$(date +%s.%N)
echo "sc005_rclone_s=$(echo "$e - $s" | bc)"
echo "sc005_failed_jobs=$fails"
for i in 1 2 3 4 5; do
    rclone check --one-way "$work/src$i" "rc:job$i" >>"$work/rclone-check.log" 2>&1 || fails=$((fails + 1))
done
echo "sc005_failed_after_check=$fails"
echo "server_alive=$(kill -0 "$pid" 2>/dev/null && echo yes || echo no)"
echo "peak_rss_kb=$(awk '/VmHWM/ {print $2}' "/proc/$pid/status")"
echo "cgroup_memory_peak_bytes=$(cat "$cg/memory.peak" 2>/dev/null || echo n/a)"
echo "cgroup_oom_kills=$(awk '/oom_kill / {print $2}' "$cg/memory.events" 2>/dev/null || echo n/a)"
