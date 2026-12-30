import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { clampTerminalSize } from "../../shared/terminal-ipc.js";
import {
	removeDaemonMetadata,
	resolveTerminalDaemonPaths,
	verifyDaemonToken,
	writeDaemonMetadata,
} from "./daemon-endpoint.js";
import {
	DaemonFrameDecoder,
	type DaemonHelloResult,
	type DaemonOpenOrAttachResult,
	type DaemonRequestMessage,
	type DaemonSessionSummary,
	type DecodedFrame,
	encodeDataFrame,
	encodeJsonFrame,
	FRAME_KIND,
	TERMINAL_DAEMON_PROTOCOL_VERSION,
} from "./daemon-protocol.js";
import { OutputRingBuffer } from "./output-ring-buffer.js";

/** 每条持久终端保留 4 MiB 尾部滚动输出缓冲，足够覆盖应用重启或更新期间的大量日志。 */
export const DAEMON_OUTPUT_BUFFER_LIMIT = 4 * 1024 * 1024;
export const DEFAULT_DAEMON_IDLE_TIMEOUT_MS = 15_000;
export const DEFAULT_EXITED_SESSION_RETENTION_MS = 5 * 60_000;
const MAX_DAEMON_SESSIONS = 48;

export interface DaemonManagedPty {
	readonly process: string;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(signal?: string): void;
	destroy?: () => void;
	onData(listener: (chunk: string) => void): { dispose(): void };
	onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
}

export interface DaemonPtySpawnInput {
	readonly file: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	readonly env: Readonly<Record<string, string>>;
}

export type DaemonPtySpawner = (input: DaemonPtySpawnInput) => DaemonManagedPty;

interface ManagedSession {
	readonly sessionId: string;
	readonly sessionKey: string | null;
	readonly cwd: string;
	readonly startupProcess: string;
	readonly pty: DaemonManagedPty;
	readonly buffer: OutputRingBuffer;
	readonly createdAt: number;
	readonly disposers: Array<() => void>;
	cols: number;
	rows: number;
	attached: boolean;
	exited: { readonly exitCode: number | null; readonly signal?: number } | null;
	exitedAt: number | null;
}

export interface TerminalDaemonServerOptions {
	readonly stateDir: string;
	readonly token: string;
	readonly spawnPty: DaemonPtySpawner;
	readonly platform?: NodeJS.Platform;
	readonly pid?: number;
	readonly now?: () => number;
	readonly bufferLimitBytes?: number;
	readonly idleTimeoutMs?: number;
	readonly exitedRetentionMs?: number;
	readonly onIdleShutdown?: () => void;
}

function hangUpManagedPty(pty: DaemonManagedPty): void {
	try {
		pty.kill("SIGHUP");
	} catch {
		// Process already exited.
	}
	try {
		pty.destroy?.();
	} catch {
		// Master FD already closed.
	}
}

export class TerminalDaemonServer {
	private readonly paths;
	private readonly token: string;
	private readonly spawnPty: DaemonPtySpawner;
	private readonly pid: number;
	private readonly now: () => number;
	private readonly bufferLimitBytes: number;
	private readonly idleTimeoutMs: number;
	private readonly exitedRetentionMs: number;
	private readonly onIdleShutdown: (() => void) | undefined;

	private readonly sessions = new Map<string, ManagedSession>();
	private readonly sessionByKey = new Map<string, string>();
	private server: Server | null = null;
	private controller: Socket | null = null;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private startedAt = 0;
	private closed = false;

	constructor(options: TerminalDaemonServerOptions) {
		this.paths = resolveTerminalDaemonPaths(options.stateDir, options.platform);
		this.token = options.token;
		this.spawnPty = options.spawnPty;
		this.pid = options.pid ?? process.pid;
		this.now = options.now ?? Date.now;
		this.bufferLimitBytes = options.bufferLimitBytes ?? DAEMON_OUTPUT_BUFFER_LIMIT;
		this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_DAEMON_IDLE_TIMEOUT_MS;
		this.exitedRetentionMs = options.exitedRetentionMs ?? DEFAULT_EXITED_SESSION_RETENTION_MS;
		this.onIdleShutdown = options.onIdleShutdown;
	}

	get endpoint(): string {
		return this.paths.endpoint;
	}

	get metadataPath(): string {
		return this.paths.metadataPath;
	}

	get liveSessionCount(): number {
		let count = 0;
		for (const session of this.sessions.values()) {
			if (!session.exited) count += 1;
		}
		return count;
	}

	async start(): Promise<void> {
		if (this.server) return;
		this.closed = false;
		this.startedAt = this.now();

		if (!this.paths.isNamedPipe) {
			const socketDir = dirname(this.paths.endpoint);
			if (!existsSync(socketDir)) mkdirSync(socketDir, { recursive: true });
			try {
				rmSync(this.paths.endpoint, { force: true });
			} catch {
				// Ignore non-existent socket.
			}
		}

		const server = createServer((socket) => this.handleConnection(socket));
		this.server = server;

		await new Promise<void>((resolve, reject) => {
			const onError = (error: Error) => {
				server.removeListener("listening", onListening);
				reject(error);
			};
			const onListening = () => {
				server.removeListener("error", onError);
				resolve();
			};
			server.once("error", onError);
			server.once("listening", onListening);
			server.listen(this.paths.endpoint);
		});

		if (!this.paths.isNamedPipe) {
			try {
				chmodSync(this.paths.endpoint, 0o600);
			} catch {
				// Best effort on POSIX.
			}
		}

		writeDaemonMetadata(this.paths.metadataPath, {
			version: 1,
			protocolVersion: TERMINAL_DAEMON_PROTOCOL_VERSION,
			pid: this.pid,
			endpoint: this.paths.endpoint,
			token: this.token,
			startedAt: this.startedAt,
		});
		this.scheduleIdleCheck();
	}

	async stop(options: { readonly killPtys?: boolean } = {}): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.clearIdleTimer();

		if (options.killPtys !== false) {
			for (const sessionId of [...this.sessions.keys()]) {
				this.disposeSessionById(sessionId);
			}
		}

		const activeController = this.controller;
		this.controller = null;
		activeController?.destroy();

		const server = this.server;
		this.server = null;
		if (server) {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}

		removeDaemonMetadata(this.paths.metadataPath, this.pid);
		if (!this.paths.isNamedPipe) {
			try {
				rmSync(this.paths.endpoint, { force: true });
			} catch {
				// Ignore vanished socket.
			}
		}
	}

	private handleConnection(socket: Socket): void {
		const decoder = new DaemonFrameDecoder();
		let authenticated = false;

		socket.on("data", (chunk: Buffer) => {
			let frames: DecodedFrame[];
			try {
				frames = decoder.push(chunk);
			} catch {
				socket.destroy();
				return;
			}
			for (const frame of frames) {
				if (!authenticated) {
					if (frame.kind !== FRAME_KIND.REQUEST || frame.message.op !== "hello") {
						this.sendResponse(socket, {
							id: frame.kind === FRAME_KIND.REQUEST ? frame.message.id : 0,
							ok: false,
							error: { code: "UNAUTHORIZED", message: "Handshake hello required first" },
						});
						socket.end();
						return;
					}
					const token = frame.message.params?.token;
					if (!verifyDaemonToken(this.token, token)) {
						this.sendResponse(socket, {
							id: frame.message.id,
							ok: false,
							error: { code: "UNAUTHORIZED", message: "Invalid daemon authentication token" },
						});
						socket.end();
						return;
					}
					authenticated = true;
					this.adoptController(socket);
					const helloResult: DaemonHelloResult = {
						daemonPid: this.pid,
						protocolVersion: TERMINAL_DAEMON_PROTOCOL_VERSION,
						startedAt: this.startedAt,
						sessions: this.listSummaries(),
					};
					this.sendResponse(socket, { id: frame.message.id, ok: true, result: helloResult });
					continue;
				}

				if (frame.kind === FRAME_KIND.DATA_WRITE) {
					const session = this.sessions.get(frame.sessionId);
					if (session && !session.exited) {
						try {
							session.pty.write(frame.data);
						} catch {
							// Ignore writes to an exiting PTY.
						}
					}
					continue;
				}

				if (frame.kind === FRAME_KIND.REQUEST) {
					this.handleRequest(socket, frame.message);
				}
			}
		});

		const onDisconnect = () => {
			if (this.controller === socket) {
				this.controller = null;
				for (const session of this.sessions.values()) {
					session.attached = false;
				}
				this.reapExpiredExitedSessions();
				this.scheduleIdleCheck();
			}
		};
		socket.on("close", onDisconnect);
		socket.on("error", onDisconnect);
	}

	private adoptController(next: Socket): void {
		this.clearIdleTimer();
		const previous = this.controller;
		this.controller = next;
		for (const session of this.sessions.values()) {
			session.attached = false;
		}
		if (previous && previous !== next && !previous.destroyed) {
			previous.end();
		}
	}

	private handleRequest(socket: Socket, request: DaemonRequestMessage): void {
		const params = request.params ?? {};
		try {
			switch (request.op) {
				case "hello": {
					const result: DaemonHelloResult = {
						daemonPid: this.pid,
						protocolVersion: TERMINAL_DAEMON_PROTOCOL_VERSION,
						startedAt: this.startedAt,
						sessions: this.listSummaries(),
					};
					this.sendResponse(socket, { id: request.id, ok: true, result });
					return;
				}

				case "openOrAttach": {
					const result = this.openOrAttachSession(params);
					this.sendResponse(socket, { id: request.id, ok: true, result });
					return;
				}

				case "resize": {
					const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
					const session = this.sessions.get(sessionId);
					if (session && !session.exited) {
						const size = clampTerminalSize(Number(params.cols), Number(params.rows));
						session.cols = size.cols;
						session.rows = size.rows;
						try {
							session.pty.resize(size.cols, size.rows);
						} catch {
							// Ignore resize race on exiting PTY.
						}
					}
					this.sendResponse(socket, { id: request.id, ok: true, result: { resized: Boolean(session) } });
					return;
				}

				case "detach": {
					const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
					const session = this.sessions.get(sessionId);
					if (session) {
						session.attached = false;
						if (session.exited) this.disposeSessionById(session.sessionId);
					}
					this.sendResponse(socket, { id: request.id, ok: true, result: { detached: Boolean(session) } });
					return;
				}

				case "dispose": {
					const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
					const sessionKey = typeof params.sessionKey === "string" ? params.sessionKey : "";
					const targetId = sessionId || (sessionKey ? (this.sessionByKey.get(sessionKey) ?? "") : "");
					const removed = targetId ? this.disposeSessionById(targetId) : false;
					this.sendResponse(socket, { id: request.id, ok: true, result: { disposed: removed } });
					this.scheduleIdleCheck();
					return;
				}

				case "foreground": {
					const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
					const session = this.sessions.get(sessionId);
					this.sendResponse(socket, {
						id: request.id,
						ok: true,
						result: { foregroundProcess: session ? this.resolveForegroundProcess(session) : null },
					});
					return;
				}

				case "list": {
					this.reapExpiredExitedSessions();
					this.sendResponse(socket, {
						id: request.id,
						ok: true,
						result: { sessions: this.listSummaries() },
					});
					return;
				}

				case "shutdown": {
					const force = params.force === true;
					if (!force && this.liveSessionCount > 0) {
						this.sendResponse(socket, {
							id: request.id,
							ok: true,
							result: { shuttingDown: false, liveSessions: this.liveSessionCount },
						});
						return;
					}
					this.sendResponse(socket, { id: request.id, ok: true, result: { shuttingDown: true } });
					setImmediate(() => {
						void this.stop({ killPtys: true }).then(() => this.onIdleShutdown?.());
					});
					return;
				}
			}
		} catch (error) {
			this.sendResponse(socket, {
				id: request.id,
				ok: false,
				error: {
					code: "DAEMON_ERROR",
					message: error instanceof Error ? error.message : String(error),
				},
			});
		}
	}

	private openOrAttachSession(params: Record<string, unknown>): DaemonOpenOrAttachResult {
		this.reapExpiredExitedSessions();
		const sessionKey =
			typeof params.sessionKey === "string" && params.sessionKey.trim().length > 0 ? params.sessionKey.trim() : null;
		const size = clampTerminalSize(Number(params.cols), Number(params.rows));

		if (sessionKey) {
			const existingId = this.sessionByKey.get(sessionKey);
			const existing = existingId ? this.sessions.get(existingId) : undefined;
			if (existing) {
				existing.attached = true;
				if (!existing.exited && (existing.cols !== size.cols || existing.rows !== size.rows)) {
					existing.cols = size.cols;
					existing.rows = size.rows;
					try {
						existing.pty.resize(size.cols, size.rows);
					} catch {
						// Ignore resize race on exiting PTY.
					}
				}
				return {
					sessionId: existing.sessionId,
					sessionKey: existing.sessionKey,
					reattached: true,
					replay: existing.buffer.read(),
					replayTruncated: existing.buffer.isTruncated(),
					exited: existing.exited !== null,
					exitCode: existing.exited?.exitCode ?? null,
					...(existing.exited?.signal !== undefined ? { signal: existing.exited.signal } : {}),
					foregroundProcess: this.resolveForegroundProcess(existing),
				};
			}
		}

		if (this.sessions.size >= MAX_DAEMON_SESSIONS) {
			throw new Error(`Daemon terminal limit reached (${MAX_DAEMON_SESSIONS})`);
		}

		const file = typeof params.file === "string" && params.file.trim() ? params.file.trim() : "";
		const cwd = typeof params.cwd === "string" && params.cwd.trim() ? params.cwd.trim() : "";
		if (!file || !cwd) {
			throw new Error("openOrAttach requires non-empty file and cwd");
		}
		const args = Array.isArray(params.args)
			? params.args.filter((item): item is string => typeof item === "string")
			: [];
		const env: Record<string, string> = {};
		if (typeof params.env === "object" && params.env !== null && !Array.isArray(params.env)) {
			for (const [k, v] of Object.entries(params.env as Record<string, unknown>)) {
				if (typeof v === "string") env[k] = v;
			}
		}

		const sessionId = randomUUID();
		const pty = this.spawnPty({
			file,
			args,
			cwd,
			cols: size.cols,
			rows: size.rows,
			env,
		});

		const session: ManagedSession = {
			sessionId,
			sessionKey,
			cwd,
			startupProcess: pty.process,
			pty,
			buffer: new OutputRingBuffer(this.bufferLimitBytes),
			createdAt: this.now(),
			disposers: [],
			cols: size.cols,
			rows: size.rows,
			attached: true,
			exited: null,
			exitedAt: null,
		};

		const dataSub = pty.onData((chunk) => {
			session.buffer.push(chunk);
			if (session.attached && this.controller && !this.controller.destroyed) {
				this.controller.write(encodeDataFrame(FRAME_KIND.DATA_OUTPUT, session.sessionId, chunk));
			}
		});
		const exitSub = pty.onExit(({ exitCode, signal }) => {
			session.exited = { exitCode, ...(signal !== undefined ? { signal } : {}) };
			session.exitedAt = this.now();
			if (session.attached && this.controller && !this.controller.destroyed) {
				this.controller.write(
					encodeJsonFrame(FRAME_KIND.EVENT, {
						event: "exit",
						sessionId: session.sessionId,
						exitCode,
						...(signal !== undefined ? { signal } : {}),
					}),
				);
			}
			this.scheduleIdleCheck();
		});
		session.disposers.push(
			() => dataSub.dispose(),
			() => exitSub.dispose(),
		);

		this.sessions.set(sessionId, session);
		if (sessionKey) this.sessionByKey.set(sessionKey, sessionId);
		this.clearIdleTimer();

		return {
			sessionId,
			sessionKey,
			reattached: false,
			replay: session.buffer.read(),
			replayTruncated: session.buffer.isTruncated(),
			exited: false,
			exitCode: null,
			foregroundProcess: this.resolveForegroundProcess(session),
		};
	}

	private disposeSessionById(sessionId: string): boolean {
		const session = this.sessions.get(sessionId);
		if (!session) return false;
		this.sessions.delete(sessionId);
		if (session.sessionKey && this.sessionByKey.get(session.sessionKey) === sessionId) {
			this.sessionByKey.delete(session.sessionKey);
		}
		for (const dispose of session.disposers) dispose();
		session.disposers.length = 0;
		if (!session.exited) {
			hangUpManagedPty(session.pty);
		}
		session.buffer.clear();
		return true;
	}

	private resolveForegroundProcess(session: ManagedSession): string | null {
		if (session.exited) return null;
		const current = session.pty.process;
		if (!current || current === session.startupProcess) return null;
		return current;
	}

	private listSummaries(): DaemonSessionSummary[] {
		const list: DaemonSessionSummary[] = [];
		for (const session of this.sessions.values()) {
			list.push({
				sessionId: session.sessionId,
				sessionKey: session.sessionKey,
				cwd: session.cwd,
				cols: session.cols,
				rows: session.rows,
				attached: session.attached,
				exited: session.exited !== null,
				exitCode: session.exited?.exitCode ?? null,
				...(session.exited?.signal !== undefined ? { signal: session.exited.signal } : {}),
				foregroundProcess: this.resolveForegroundProcess(session),
				createdAt: session.createdAt,
			});
		}
		return list;
	}

	private reapExpiredExitedSessions(): void {
		const cutoff = this.now() - this.exitedRetentionMs;
		for (const [sessionId, session] of [...this.sessions]) {
			if (!session.attached && session.exited && session.exitedAt !== null && session.exitedAt <= cutoff) {
				this.disposeSessionById(sessionId);
			}
		}
	}

	private scheduleIdleCheck(): void {
		this.clearIdleTimer();
		if (this.closed || this.idleTimeoutMs <= 0) return;
		if (this.controller !== null || this.liveSessionCount > 0) return;
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			this.reapExpiredExitedSessions();
			if (this.controller === null && this.liveSessionCount === 0) {
				void this.stop({ killPtys: true }).then(() => this.onIdleShutdown?.());
			}
		}, this.idleTimeoutMs);
		this.idleTimer.unref?.();
	}

	private clearIdleTimer(): void {
		if (!this.idleTimer) return;
		clearTimeout(this.idleTimer);
		this.idleTimer = null;
	}

	private sendResponse(socket: Socket, message: unknown): void {
		if (socket.destroyed) return;
		socket.write(encodeJsonFrame(FRAME_KIND.RESPONSE, message));
	}
}
