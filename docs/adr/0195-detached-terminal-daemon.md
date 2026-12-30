# ADR-0195: Detached Persistent Terminal Daemon for Desktop

- Status: Accepted
- Date: 2026-12-30

## Context

Previously, `apps/desktop` spawned `@lydell/node-pty` handles directly inside the Electron main process (`TerminalService` → `LocalPtyBackend`). Any renderer reload, session switch, Electron crash recovery, or desktop upgrade/relaunch terminated all live PTYs, interrupting running dev servers, test watchers, and interactive terminal sessions.

## Decision

Introduce a lightweight, detached Node.js terminal daemon (`src/main/terminal-daemon.ts`, bundled alongside `dist/main/index.js` and launched via `process.execPath` with `ELECTRON_RUN_AS_NODE=1` so it shares the exact Node ABI compiled for `@lydell/node-pty` with zero additional native toolchains).

Key design invariants:

1. **Transport & Auth**:
   - POSIX uses a `0o600` Unix Domain Socket (`terminal-daemon-v1.sock`, falling back to a hashed `tmpdir` path when `sun_path` would exceed 96 bytes); Windows uses a hashed Named Pipe (`\\.\pipe\vetta-terminal-daemon-v1-<hash>`).
   - A 256-bit random bearer token is stored in `0o600` `terminal-daemon-v1.json` and validated with `crypto.timingSafeEqual` during `hello` handshake.
   - Binary length-prefixed frames (`[u32 BE len][u8 kind][payload]`, capped at 16 MiB) separate JSON control operations from raw binary PTY stdin/stdout streams.
2. **Reconnect & Buffering**:
   - Each daemon-managed PTY keeps a 4 MiB rolling `OutputRingBuffer` keyed by a stable `sessionKey` (the bottom panel's `tabId`).
   - Switching sessions, reloading/crashing the renderer, or restarting the desktop app calls `detach` (leaving live PTYs running and buffering in the daemon); re-opening the same `sessionKey` calls `openOrAttach` and seamlessly replays buffered output with `reattached: true`.
   - Explicitly closing a terminal tab invokes `closeBySessionKey`, which sends `dispose` (`SIGHUP` + master close) to terminate that PTY.
   - When 0 live PTYs remain and no controller is connected, an idle reaper (default 15 s) shuts down the daemon and removes stale endpoint metadata.
3. **Graceful Degradation & Controls**:
   - `VETTA_TERMINAL_DAEMON=0` disables the daemon; any launch/connect error falls back transparently to the existing in-process `LocalPtyBackend`.
   - Settings → Appearance exposes daemon status (PID and live background count) plus a one-click action to stop background terminals.

## Alternatives Considered

- **Native Rust PTY host binary**: Requires per-platform Rust cross-compilation in CI and extra packaging layout work. Launching the Vite-bundled ESM daemon with Electron's `ELECTRON_RUN_AS_NODE=1` reuses the already-staged `@lydell/node-pty` binaries on macOS, Windows, and Linux with minimal maintenance cost.
- **Electron `utilityProcess.fork`**: Bound to the parent Electron process lifetime, so PTYs cannot survive app restart or update relaunch.

## Consequences

- Running dev servers and interactive shells in Desktop's bottom panel survive renderer reloads, session switches, crashes, and app restarts with up to 4 MiB of buffered catch-up output per PTY.
- Users who explicitly want to terminate background terminals can close tabs individually or click "Stop background terminals" in Settings → Appearance.
- Packaging contracts (`vite.main.config.ts` and `desktop-packaging-layout.mjs`) now require `dist/main/terminal-daemon.js` alongside `index.js`.
