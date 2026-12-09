# Performance results: Personal Cloud MVP

Checks from [quickstart.md §7](./quickstart.md#7-success-criteria-checks) and the FR-005
large-file tests (task T080).

**Date**: 2026-12-09 · **Commit**: branch `001-personal-cloud-mvp`, after T079

## Hardware and setup

| | |
|---|---|
| CPU | Intel Core i7-14650HX (16 cores / 24 threads) |
| RAM | 30 GiB (server capped at 1 GiB, no swap, see below) |
| Disk | WD PC SN5000S 1 TB NVMe, LUKS-encrypted |
| OS | NixOS, Linux 6.18.65 |
| Binary | `nix build` (release, LTO, glibc), rustycloud 0.1.0 |
| Network | **loopback** (`127.0.0.1`), not a gigabit LAN |

The server ran in `systemd-run --user --scope -p MemoryMax=1G -p MemorySwapMax=0` for every
check. Script: [`scripts/perf.sh`](../../scripts/perf.sh), run as
`scripts/perf.sh result/bin/rustycloud <work dir>`.

## Results

| Check | Target | Measured | Result |
|---|---|---|---|
| Idle RSS (after startup, one signed-in user) | < 64 MB | 11.4 MB (11,716 KB) | PASS |
| SC-003: 1 GiB upload, WebDAV `PUT` | < 30 s | 0.91 s | PASS (server side) |
| SC-003: 1 GiB download, WebDAV `GET` | < 30 s | 0.60 s, SHA-256 matches | PASS (server side) |
| SC-003: 1 GiB upload, web API `PUT /content` | < 30 s | 0.88 s | PASS (server side) |
| SC-003: 1 GiB download, web API `GET /content` | < 30 s | 0.54 s, SHA-256 matches | PASS (server side) |
| SC-004: list a 10,000-entry folder, `GET /api/v1/tree/big` | part of < 2 s | 0.030 s (10,000 entries) | PASS (server side) |
| SC-004: same folder, WebDAV `PROPFIND Depth: 1` | n/a | 0.080 s | info |
| SC-005: 5 parallel `rclone copy` (each 200 MiB + 300 small files, `--transfers 4`) under 1 GiB | all complete, no OOM | 10.1 s, 0 failed jobs, `rclone check` clean, server alive, 0 OOM kills | PASS |
| SC-005: server peak RSS during the above | fits 1 GiB | 40.3 MB (41,288 KB `VmHWM`) | PASS |
| FR-005: `large_file_ten_gigabytes_upload_range_and_zip64` (web API) | passes | ok, 115 s | PASS |
| FR-005: `large_file_ten_gigabytes_over_webdav` | passes | ok, 212 s | PASS |

The FR-005 tests ran with `cargo test -- --ignored large_file` (debug build, 327 s in total).

Notes:

- The scope's `memory.peak` reached the 1 GiB cap (1,075,748,864 bytes). That figure includes
  the page cache of the files being written, which the kernel reclaims under the cap. The
  server's own memory stayed at about 40 MB and no OOM kill happened.
- SC-003 at 0.5–0.9 s per GiB on loopback is over 1 GB/s, so a gigabit LAN (about 117 MB/s,
  about 9 s per GiB) will be the limit, well under the 30 s target.

## Not yet measured

These need hardware or a person and remain open before sign-off:

- **SC-003 over a real gigabit LAN**, with `curl -T` and `curl -o` from a second machine.
  Expected around 9–10 s per GiB, limited by the network.
- **SC-004 in the browser**: open the 10,000-entry folder and time until the rows render. The
  server answers in 30 ms; the list is virtualized (`FileList.tsx`, `@tanstack/react-virtual`).
- **SC-005 on a real 1 GB RAM device** (single-board computer or small VPS). The cgroup cap
  above approximates it on fast hardware.

No regressions were found, so nothing needed fixing.
