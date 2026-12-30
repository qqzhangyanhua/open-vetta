import { mkdtemp, rm, stat } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPersistentLocalPtyBackendFactory, TerminalDaemonClient } from "./daemon-client.js";
import { generateDaemonToken, resolveTerminalDaemonPaths } from "./daemon-endpoint.js";
import {
	DaemonFrameDecoder,
	encodeDataFrame,
	encodeJsonFrame,
	FRAME_KIND,
	MAX_DAEMON_FRAME_BYTES,
	TERMINAL_DAEMON_PROTOCOL_VERSION,
} from "./daemon-protocol.js";
import { type DaemonManagedPty, TerminalDaemonServer } from "./daemon-server.js";
import type { LocalPtyBackendFactory } from "./local-pty-backend.js";
import type { TerminalBackend } from "./terminal-backend.js";
import { TerminalService } from "./terminal-service.js";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await rm(dir, { recursive: true, force: true });
	}
});

interface FakeDaemonPtyHandle {
	readonly pty: DaemonManagedPty;
	readonly written: string[];
	readonly resizes: Array<[number, number]>;
	readonly killedSignals: Array<string | undefined>;
	destroyed: boolean;
	currentProcess: string;
	emitData(chunk: string): void;
	emitExit(exitCode: number, signal?: number): void;
}

function createFakeDaemonPty(startupProcess = "zsh"): FakeDaemonPtyHandle {
	const dataListeners = new Set<(chunk: string) => void>();
	const exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>();
	const handle: FakeDaemonPtyHandle = {
		written: [],
		resizes: [],
		killedSignals: [],
		destroyed: false,
		currentProcess: startupProcess,
		emitData(chunk) {
			for (const fn of [...dataListeners]) fn(chunk);
		},
		emitExit(exitCode, signal) {
			for (const fn of [...exitListeners]) fn({ exitCode, ...(signal !== undefined ? { signal } : {}) });
		},
		pty: {
			get process() {
				return handle.currentProcess;
			},
			write(data) {
				handle.written.push(data);
			},
			resize(cols, rows) {
				handle.resizes.push([cols, rows]);
			},
			kill(signal) {
				handle.killedSignals.push(signal);
			},
			destroy() {
				handle.destroyed = true;
			},
			onData(listener) {
				dataListeners.add(listener);
				return { dispose: () => dataListeners.delete(listener) };
			},
			onExit(listener) {
				exitListeners.add(listener);
				return { dispose: () => exitListeners.delete(listener) };
			},
		},
	};
	return handle;
}

describe("DaemonFrameDecoder", () => {
	it("reassembles arbitrary byte-split frames and rejects oversized payloads", () => {
		const combined = Buffer.concat([
			encodeJsonFrame(FRAME_KIND.REQUEST, { id: 1, op: "list" }),
			encodeDataFrame(FRAME_KIND.DATA_OUTPUT, "sess-1", "hello 世界\r\n"),
			encodeJsonFrame(FRAME_KIND.EVENT, { event: "exit", sessionId: "sess-1", exitCode: 0 }),
		]);

		const decoder = new DaemonFrameDecoder();
		const decoded = [];
		// Feed 3 bytes at a time to stress header & payload split boundaries
		for (let offset = 0; offset < combined.length; offset += 3) {
			decoded.push(...decoder.push(combined.subarray(offset, offset + 3)));
		}

		expect(decoded).toEqual([
			{ kind: FRAME_KIND.REQUEST, message: { id: 1, op: "list" } },
			{ kind: FRAME_KIND.DATA_OUTPUT, sessionId: "sess-1", data: "hello 世界\r\n" },
			{ kind: FRAME_KIND.EVENT, message: { event: "exit", sessionId: "sess-1", exitCode: 0 } },
		]);

		const badHeader = Buffer.alloc(5);
		badHeader.writeUInt32BE(MAX_DAEMON_FRAME_BYTES + 1, 0);
		badHeader.writeUInt8(FRAME_KIND.REQUEST, 4);
		expect(() => decoder.push(badHeader)).toThrow(/exceeds max size/);
	});
});

describe("TerminalDaemonServer + TerminalDaemonClient", () => {
	it("rejects unauthorized clients, enforces owner-only socket/metadata permissions, and preserves live PTYs across full client restart", async () => {
		const stateDir = await mkdtemp(join(tmpdir(), "vetta-td-"));
		tempDirs.push(stateDir);
		const token = generateDaemonToken();
		const spawnedPtys: FakeDaemonPtyHandle[] = [];

		const server = new TerminalDaemonServer({
			stateDir,
			token,
			idleTimeoutMs: 60_000,
			spawnPty: () => {
				const handle = createFakeDaemonPty("zsh");
				spawnedPtys.push(handle);
				return handle.pty;
			},
		});

		await server.start();
		try {
			// Verify POSIX 0o600 permissions on metadata and socket
			if (process.platform !== "win32") {
				const paths = resolveTerminalDaemonPaths(stateDir);
				expect((await stat(paths.metadataPath)).mode & 0o777).toBe(0o600);
				expect((await stat(paths.endpoint)).mode & 0o777).toBe(0o600);
			}

			// Unauthorized handshake must be rejected cleanly
			const unauthReply = await new Promise<unknown>((resolve, reject) => {
				const sock = connect(server.endpoint);
				const dec = new DaemonFrameDecoder();
				sock.once("connect", () => {
					sock.write(
						encodeJsonFrame(FRAME_KIND.REQUEST, {
							id: 99,
							op: "hello",
							params: { protocolVersion: TERMINAL_DAEMON_PROTOCOL_VERSION, token: "wrong-token" },
						}),
					);
				});
				sock.on("data", (chunk) => {
					const frames = dec.push(chunk);
					if (frames[0]?.kind === FRAME_KIND.RESPONSE) {
						sock.destroy();
						resolve(frames[0].message);
					}
				});
				sock.once("error", reject);
			});
			expect(unauthReply).toMatchObject({ id: 99, ok: false, error: { code: "UNAUTHORIZED" } });

			// Desktop instance #1 opens a terminal bound to sessionKey "tab-1"
			const client1 = new TerminalDaemonClient({ stateDir });
			const service1 = new TerminalService({
				probeLocal: () => ({ available: true }),
				localFactory: {
					open: async (opts) =>
						client1.openOrAttach({
							sessionKey: opts.sessionKey,
							file: "/bin/zsh",
							args: ["-l"],
							cwd: opts.cwd,
							cols: opts.cols,
							rows: opts.rows,
							env: {},
						}),
				},
				onDetachAll: () => client1.disconnect(),
			});

			const opened1 = await service1.open(1, { cwd: "/work/repo", cols: 80, rows: 24, sessionKey: "tab-1" });
			expect(opened1.persistent).toBe(true);
			expect(opened1.reattached).toBeUndefined();
			expect(spawnedPtys).toHaveLength(1);

			const pty = spawnedPtys[0]!;
			service1.get(opened1.terminalId)?.write("bun run dev\r");
			await new Promise((r) => setTimeout(r, 30));
			expect(pty.written).toEqual(["bun run dev\r"]);

			const liveChunks1: string[] = [];
			service1.get(opened1.terminalId)?.subscribe((event) => {
				if (event.kind === "data") liveChunks1.push(event.data);
			});
			pty.emitData("starting vite...\r\n");
			await new Promise((r) => setTimeout(r, 30));
			expect(liveChunks1).toEqual(["starting vite...\r\n"]);

			// Simulate Desktop quit/restart: disposeAll detaches persistent PTYs instead of killing them
			service1.disposeAll();
			await new Promise((r) => setTimeout(r, 30));
			expect(pty.killedSignals).toEqual([]);
			expect(server.liveSessionCount).toBe(1);

			// Output produced while Desktop is completely disconnected is buffered by the daemon
			pty.currentProcess = "node";
			pty.emitData("VITE ready at http://localhost:5173\r\n");
			pty.emitData("GET /api/health 200\r\n");

			// Desktop instance #2 starts up and reopens the exact same tabId
			const client2 = new TerminalDaemonClient({ stateDir });
			const service2 = new TerminalService({
				probeLocal: () => ({ available: true }),
				localFactory: {
					open: async (opts) =>
						client2.openOrAttach({
							sessionKey: opts.sessionKey,
							file: "/bin/zsh",
							args: ["-l"],
							cwd: opts.cwd,
							cols: opts.cols,
							rows: opts.rows,
							env: {},
						}),
				},
				disposeDetachedBySessionKey: async (key) => {
					await client2.disposeBySessionKey(key);
				},
				onDetachAll: () => client2.disconnect(),
			});

			const opened2 = await service2.open(2, { cwd: "/work/repo", cols: 120, rows: 36, sessionKey: "tab-1" });
			expect(spawnedPtys).toHaveLength(1);
			expect(opened2.reattached).toBe(true);
			expect(opened2.persistent).toBe(true);
			expect(opened2.replay).toBe(
				"starting vite...\r\nVITE ready at http://localhost:5173\r\nGET /api/health 200\r\n",
			);
			expect(pty.resizes).toEqual([[120, 36]]);
			expect(service2.get(opened2.terminalId)?.foregroundProcess()).toBe("node");

			// Live output continues flowing after reattach
			const liveChunks2: string[] = [];
			service2.get(opened2.terminalId)?.subscribe((event) => {
				if (event.kind === "data") liveChunks2.push(event.data);
			});
			pty.emitData("HMR update src/App.tsx\r\n");
			await new Promise((r) => setTimeout(r, 30));
			expect(liveChunks2).toEqual(["HMR update src/App.tsx\r\n"]);

			// Status query reflects live background session
			const status = await client2.getStatus();
			expect(status).toMatchObject({ enabled: true, running: true, liveSessions: 1, totalSessions: 1 });

			// Explicit user close terminates the PTY in the daemon
			await service2.disposeBySessionKey("tab-1");
			await new Promise((r) => setTimeout(r, 30));
			expect(pty.killedSignals).toEqual(["SIGHUP"]);
			expect(pty.destroyed).toBe(true);
			expect(server.liveSessionCount).toBe(0);

			client2.disconnect();
		} finally {
			await server.stop({ killPtys: true });
		}
	});

	it("preserves truncated tail replay and exit status when a detached PTY crashes before reconnect", async () => {
		const stateDir = await mkdtemp(join(tmpdir(), "vetta-td-exit-"));
		tempDirs.push(stateDir);
		const token = generateDaemonToken();
		const pty = createFakeDaemonPty("zsh");

		const server = new TerminalDaemonServer({
			stateDir,
			token,
			bufferLimitBytes: 40,
			idleTimeoutMs: 60_000,
			spawnPty: () => pty.pty,
		});
		await server.start();
		try {
			const client1 = new TerminalDaemonClient({ stateDir });
			const backend1 = await client1.openOrAttach({
				sessionKey: "tab-crash",
				file: "/bin/zsh",
				args: [],
				cwd: "/work",
				cols: 80,
				rows: 24,
				env: {},
			});
			backend1.detach?.();
			client1.disconnect();
			await new Promise((r) => setTimeout(r, 30));

			pty.emitData("chunk-1-very-long-padding-1234567890\n");
			pty.emitData("chunk-2-very-long-padding-1234567890\n");
			pty.emitData("FATAL: OOM\n");
			pty.emitExit(137);

			const client2 = new TerminalDaemonClient({ stateDir });
			const backend2 = await client2.openOrAttach({
				sessionKey: "tab-crash",
				file: "/bin/zsh",
				args: [],
				cwd: "/work",
				cols: 80,
				rows: 24,
				env: {},
			});
			expect(backend2.initialReplay).toMatchObject({
				reattached: true,
				truncated: true,
				exited: { exitCode: 137 },
			});
			expect(backend2.initialReplay?.data).toContain("FATAL: OOM\n");
			client2.disconnect();
		} finally {
			await server.stop({ killPtys: true });
		}
	});

	it("transparently falls back to in-process PTY factory when the detached daemon cannot start", async () => {
		const stateDir = await mkdtemp(join(tmpdir(), "vetta-td-fallback-"));
		tempDirs.push(stateDir);
		const client = new TerminalDaemonClient({
			stateDir,
			daemonScriptPath: join(stateDir, "does-not-exist.js"),
		});
		const fallbackOpened: string[] = [];
		const fallbackBackend: TerminalBackend = {
			write: () => undefined,
			resize: () => undefined,
			foregroundProcess: () => undefined,
			kill: () => undefined,
			onData: () => () => undefined,
			onExit: () => () => undefined,
		};
		const fallbackFactory: LocalPtyBackendFactory = {
			open: async (opts) => {
				fallbackOpened.push(opts.cwd);
				return fallbackBackend;
			},
			openCommand: async () => fallbackBackend,
		};

		const factory = createPersistentLocalPtyBackendFactory({ daemonClient: client, fallbackFactory });
		const opened = await factory.open({ cwd: "/work/repo", cols: 80, rows: 24, sessionKey: "tab-fallback" });
		expect(opened).toBe(fallbackBackend);
		expect(fallbackOpened).toEqual(["/work/repo"]);
	});
});
