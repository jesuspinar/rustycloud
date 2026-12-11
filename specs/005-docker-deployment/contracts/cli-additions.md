# Contract: Command-line additions

Extends `specs/001-personal-cloud-mvp/contracts/cli-and-config.md`. Exit codes keep their meaning
(0 success, 1 runtime error, 2 usage or configuration error). Both commands work on native
installs too; nothing is container-only.

```text
rustycloud [--config <FILE>] [COMMAND]

Commands (new):
  healthcheck    Ask the running server on this machine whether it is healthy
  setup-token    Print the first-run setup token
```

## `rustycloud healthcheck`

1. Load configuration exactly as `serve` does (invalid → exit 2).
2. Target: `listen`, with an unspecified IP replaced by loopback of the same family
   (`0.0.0.0` → `127.0.0.1`, `::` → `::1`).
3. Send `GET /healthz HTTP/1.1`, `Host: <target>`, `Connection: close`.
4. Exit `0` if the status line is `HTTP/1.x 200`; otherwise exit `1` with one line on stderr
   (`unhealthy: connection refused`, `unhealthy: status 503`, `unhealthy: timed out`).
5. Whole operation bounded by 3 seconds. Prints nothing on success.

Never reads the data directory or database directly and never needs write access.

## `rustycloud setup-token`

1. Load configuration (invalid → exit 2).
2. If `<data_dir>/setup-token` exists: print its content and a newline to **stdout**, exit `0`.
3. If it does not exist: exit `1`, stderr `first-run setup is already complete (no setup token in <data_dir>)`.
4. Other read errors (e.g. permission denied): exit `1` with the path and the OS error.

The token is printed only to the terminal of someone who asked for it; it is never logged
(Principle IV). The command does not start setup, create a token or take the data-directory lock.

## `serve` changes

Startup step 2 of the existing contract becomes:

> 2. Create `data_dir` if missing. Open `<data_dir>/rustycloud.lock` (create, mode `0600`) and take an
>    exclusive non-blocking lock, held until exit. Not writable → exit 1 with the "not writable"
>    message; already locked → exit 1 with the "in use" message
>    ([container-image.md](./container-image.md#startup-failures-exit-code-1-message-on-stderr)).
>    Then open or create `rustycloud.db` and apply pending migrations automatically.
>    In a container with `data_dir` not a mounted volume, log the volume WARN.

Startup step 4's log line gains the suffix ` (or print it with: rustycloud setup-token)`.
