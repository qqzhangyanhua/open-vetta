import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getVettaHomePath } from "@vetta/action-rpc";
import { applyLaunchEnvironmentOverlay } from "../agent-accounts/routing.js";
import { getAppLogger } from "../logger.js";
import {
	isProcessAlive,
	readDaemonMetadata,
	removeDaemonMetadata,
	resolveTerminalDaemonPaths,
	type TerminalDaemonMetadata,
} from "./daemon-endpoint.js";
import {
	DaemonFrameDecoder,
	type DaemonHelloResult,
	type DaemonOp,
	type DaemonOpenOrAttachParams,
	type DaemonOpenOrAttachResult,
	type DaemonResponseMessage,
	type DaemonSessionSummary,
	type DecodedFrame,
	encodeDataFrame,
	encodeJsonFrame,
	FRAME_KIND,
	TERMINAL_DAEMON_PROTOCOL_VERSION,
} from "./daemon-protocol.js";
import {
	augmentHostCliEnvironment,
	createLocalPtyBackendFactory,
	type LocalPtyBackendFactory,
	type TerminalEnvironmentOverlay,
} from "./local-pty-backend.js";
import { createTerminalEnvironment, resolveTerminalShellAsync } from "./resolve-terminal-shell.js";
import type {
	OpenTerminalBackendOptions,
	TerminalBackend,
	TerminalBackendFactory,
	TerminalExitEvent,
} from "./terminal-backend.js";

const log = getAppLogger("terminal-daemon");

const CONNECT_TIMEOUT_MS = 1_500;
const REQUEST_TIMEOUT_MS = 8_000;
const SPAWN_WAIT_TIMEOUT_MS = 5_000;
const FOREGROUND_POLL_MS = 1_500;

export class TerminalDaemonUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TerminalDaemonUnavailableError";
	}
}

export interface TerminalDaemonStatusSnapshot {
	readonly enabled: boolean;
	readonly running: boolean;
	readonly pid: number | null;
	readonly liveSessions: number;
	readonly totalSessions: number;
}

export interface TerminalDaemonClientOptions {
	readonly stateDir?: string;
	readonly daemonScriptPath?: string;
	readonly execPath?: string;
	readonly extraExecArgs?: readonly string[];
	readonly idleTimeoutMs?: number;
	readonly platform?: NodeJS.Platform;
	readonly spawnEnv?: Readonly<Record<string, string>>;
}

interface PendingRequest {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly timer: ReturnType<typeof setTimeout>;
}

interface LiveSessionHooks {
	readonly dataListeners: Set<(chunk: string) => void>;
	readonly exitListeners: Set<(event: TerminalExitEvent) => void>;
	foregroundProcess: string | undefined;
	exited: TerminalExitEvent | undefined;
}

export function isTerminalDaemonDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
	const value = env.VETTA_TERMINAL_DAEMON?.trim().toLowerCase();
	return value === "0" || value === "false" || value === "off";
}

function defaultDaemonScriptPath(): string {
	return fileURLToPath(new URL(/* @vite-ignore */ "./terminal-daemon.js", import.meta.url));
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TerminalDaemonClient {
	private readonly paths;
	private readonly daemonScriptPath: string;
	private readonly execPath: string;
	private readonly extraExecArgs: readonly string[];
	private readonly idleTimeoutMs: number | undefined;
	private readonly spawnEnv: Readonly<Record<string, string>> | undefined;

	private socket: Socket | null = null;
	private connecting: Promise<void> | null = null;
	private daemonPid: number | null = null;
	private nextRequestId = 1;
	private readonly pending = new Map<number, PendingRequest>();
	private readonly sessionHooks = new Map<string, LiveSessionHooks>();

	constructor(options: TerminalDaemonClientOptions = {}) {
		this.paths = resolveTerminalDaemonPaths(
			options.stateDir ?? join(getVettaHomePath(), "desktop-app"),
			options.platform,
		);
		this.daemonScriptPath = options.daemonScriptPath ?? defaultDaemonScriptPath();
		this.execPath = options.execPath ?? process.execPath;
		this.extraExecArgs = options.extraExecArgs ?? [];
		this.idleTimeoutMs = options.idleTimeoutMs;
		this.spawnEnv = options.spawnEnv;
	}

	async ensureConnected(): Promise<void> {
		if (this.socket && !this.socket.destroyed) return;
		if (this.connecting) return this.connecting;

		this.connecting = this.connectOrSpawn().finally(() => {
			this.connecting = null;
		});
		return this.connecting;
	}

	async openOrAttach(params: DaemonOpenOrAttachParams): Promise<TerminalBackend> {
		await this.ensureConnected();
		const result = (await this.request(
			"openOrAttach",
			params as unknown as Record<string, unknown>,
		)) as DaemonOpenOrAttachResult;
		return this.createBackendHandle(result);
	}

	async disposeBySessionKey(sessionKey: string): Promise<boolean> {
		if (!sessionKey.trim()) return false;
		const connected = await this.tryConnectExisting();
		if (!connected) return false;
		const res = (await this.request("dispose", { sessionKey })) as { disposed?: boolean };
		return res.disposed === true;
	}

	async listSessions(): Promise<readonly DaemonSessionSummary[]> {
		const connected = await this.tryConnectExisting();
		if (!connected) return [];
		const res = (await this.request("list", {})) as { sessions?: DaemonSessionSummary[] };
		return res.sessions ?? [];
	}

	async getStatus(): Promise<TerminalDaemonStatusSnapshot> {
		if (isTerminalDaemonDisabledByEnv()) {
			return { enabled: false, running: false, pid: null, liveSessions: 0, totalSessions: 0 };
		}
		const connected = await this.tryConnectExisting();
		if (!connected) {
			return { enabled: true, running: false, pid: null, liveSessions: 0, totalSessions: 0 };
		}
		const sessions = await this.listSessions().catch(() => [] as DaemonSessionSummary[]);
		return {
			enabled: true,
			running: true,
			pid: this.daemonPid,
			liveSessions: sessions.filter((item) => !item.exited).length,
			totalSessions: sessions.length,
		};
	}

	async shutdown(force = true): Promise<boolean> {
		const connected = await this.tryConnectExisting();
		if (!connected) return false;
		try {
			const res = (await this.request("shutdown", { force })) as { shuttingDown?: boolean };
			return res.shuttingDown === true;
		} finally {
			this.disconnect();
		}
	}

	/** 仅断开当前控制端连接，不杀守护进程里的任何 PTY。 */
	disconnect(): void {
		const sock = this.socket;
		this.socket = null;
		this.daemonPid = null;
		this.sessionHooks.clear();
		for (const [id, pending] of [...this.pending]) {
			clearTimeout(pending.timer);
			this.pending.delete(id);
			pending.reject(new Error("Terminal daemon client disconnected"));
		}
		sock?.destroy();
	}

	private async tryConnectExisting(): Promise<boolean> {
		if (this.socket && !this.socket.destroyed) return true;
		const metadata = readDaemonMetadata(this.paths.metadataPath);
		if (!metadata || metadata.protocolVersion !== TERMINAL_DAEMON_PROTOCOL_VERSION) return false;
		if (!isProcessAlive(metadata.pid)) {
			removeDaemonMetadata(this.paths.metadataPath, metadata.pid);
			return false;
		}
		try {
			await this.connectWithMetadata(metadata);
			return true;
		} catch {
			return false;
		}
	}

	private async connectOrSpawn(): Promise<void> {
		if (await this.tryConnectExisting()) return;
		if (!existsSync(this.daemonScriptPath)) {
			throw new TerminalDaemonUnavailableError(`Terminal daemon entry not found: ${this.daemonScriptPath}`);
		}

		const args = [
			...this.extraExecArgs,
			this.daemonScriptPath,
			"--state-dir",
			this.paths.stateDir,
			...(this.idleTimeoutMs !== undefined ? ["--idle-timeout-ms", String(this.idleTimeoutMs)] : []),
		];

		const child = spawn(this.execPath, args, {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
			env: {
				...process.env,
				ELECTRON_RUN_AS_NODE: "1",
				...(this.spawnEnv ?? {}),
			},
		});
		child.unref();

		const deadline = Date.now() + SPAWN_WAIT_TIMEOUT_MS;
		let delayMs = 30;
		while (Date.now() < deadline) {
			const metadata = readDaemonMetadata(this.paths.metadataPath);
			if (
				metadata &&
				metadata.protocolVersion === TERMINAL_DAEMON_PROTOCOL_VERSION &&
				isProcessAlive(metadata.pid)
			) {
				try {
					await this.connectWithMetadata(metadata);
					return;
				} catch {
					// Socket may still be binding; retry briefly.
				}
			}
			await sleep(delayMs);
			delayMs = Math.min(200, Math.round(delayMs * 1.4));
		}

		throw new TerminalDaemonUnavailableError("Timed out waiting for detached terminal daemon to start");
	}

	private async connectWithMetadata(metadata: TerminalDaemonMetadata): Promise<void> {
		const socket = await new Promise<Socket>((resolve, reject) => {
			const sock = connect(metadata.endpoint);
			const timer = setTimeout(() => {
				sock.destroy();
				reject(new Error("Timed out connecting to terminal daemon"));
			}, CONNECT_TIMEOUT_MS);
			timer.unref?.();
			sock.once("connect", () => {
				clearTimeout(timer);
				resolve(sock);
			});
			sock.once("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
		});

		const decoder = new DaemonFrameDecoder();
		this.socket = socket;

		socket.on("data", (chunk: Buffer) => {
			let frames: DecodedFrame[];
			try {
				frames = decoder.push(chunk);
			} catch (error) {
				log.warn("terminal daemon frame decode error", error);
				socket.destroy();
				return;
			}
			for (const frame of frames) {
				if (frame.kind === FRAME_KIND.RESPONSE) {
					this.handleResponse(frame.message);
					continue;
				}
				if (frame.kind === FRAME_KIND.DATA_OUTPUT) {
					const hooks = this.sessionHooks.get(frame.sessionId);
					if (hooks) {
						for (const listener of [...hooks.dataListeners]) listener(frame.data);
					}
					continue;
				}
				if (frame.kind === FRAME_KIND.EVENT && frame.message.event === "exit") {
					const hooks = this.sessionHooks.get(frame.message.sessionId);
					if (hooks) {
						const exitEvent: TerminalExitEvent = {
							exitCode: frame.message.exitCode,
							...(frame.message.signal !== undefined ? { signal: frame.message.signal } : {}),
						};
						hooks.exited = exitEvent;
						hooks.foregroundProcess = undefined;
						for (const listener of [...hooks.exitListeners]) listener(exitEvent);
					}
				}
			}
		});

		const onSocketClosed = () => {
			if (this.socket === socket) {
				this.socket = null;
				this.daemonPid = null;
				for (const [id, pending] of [...this.pending]) {
					clearTimeout(pending.timer);
					this.pending.delete(id);
					pending.reject(new Error("Terminal daemon connection closed"));
				}
			}
		};
		socket.on("close", onSocketClosed);
		socket.on("error", onSocketClosed);

		const hello = (await this.request("hello", {
			protocolVersion: TERMINAL_DAEMON_PROTOCOL_VERSION,
			token: metadata.token,
			clientPid: process.pid,
		})) as DaemonHelloResult;
		this.daemonPid = hello.daemonPid;
	}

	private handleResponse(response: DaemonResponseMessage): void {
		const pending = this.pending.get(response.id);
		if (!pending) return;
		this.pending.delete(response.id);
		clearTimeout(pending.timer);
		if (response.ok) pending.resolve(response.result);
		else pending.reject(new Error(`${response.error.code}: ${response.error.message}`));
	}

	private request(op: DaemonOp, params: Record<string, unknown>): Promise<unknown> {
		const socket = this.socket;
		if (!socket || socket.destroyed) {
			return Promise.reject(new Error("Terminal daemon socket is not connected"));
		}
		const id = this.nextRequestId++;
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Terminal daemon request '${op}' timed out`));
			}, REQUEST_TIMEOUT_MS);
			timer.unref?.();
			this.pending.set(id, { resolve, reject, timer });
			socket.write(encodeJsonFrame(FRAME_KIND.REQUEST, { id, op, params }));
		});
	}

	private createBackendHandle(opened: DaemonOpenOrAttachResult): TerminalBackend {
		const hooks: LiveSessionHooks = {
			dataListeners: new Set(),
			exitListeners: new Set(),
			foregroundProcess: opened.foregroundProcess ?? undefined,
			exited: opened.exited
				? { exitCode: opened.exitCode, ...(opened.signal !== undefined ? { signal: opened.signal } : {}) }
				: undefined,
		};
		this.sessionHooks.set(opened.sessionId, hooks);

		let lastForegroundPollAt = Date.now();
		const refreshForeground = () => {
			const now = Date.now();
			if (now - lastForegroundPollAt < FOREGROUND_POLL_MS) return;
			lastForegroundPollAt = now;
			void this.request("foreground", { sessionId: opened.sessionId })
				.then((res) => {
					const fg = (res as { foregroundProcess?: string | null })?.foregroundProcess;
					hooks.foregroundProcess = fg ?? undefined;
				})
				.catch(() => undefined);
		};

		const cleanupHooks = () => {
			if (this.sessionHooks.get(opened.sessionId) === hooks) {
				this.sessionHooks.delete(opened.sessionId);
			}
			hooks.dataListeners.clear();
			hooks.exitListeners.clear();
		};

		return {
			persistent: true,
			initialReplay: {
				data: opened.replay,
				truncated: opened.replayTruncated,
				reattached: opened.reattached,
				...(hooks.exited ? { exited: hooks.exited } : {}),
			},
			write: (data: string) => {
				if (hooks.exited || !this.socket || this.socket.destroyed) return;
				this.socket.write(encodeDataFrame(FRAME_KIND.DATA_WRITE, opened.sessionId, data));
			},
			resize: (cols: number, rows: number) => {
				if (hooks.exited) return;
				void this.request("resize", { sessionId: opened.sessionId, cols, rows }).catch(() => undefined);
			},
			foregroundProcess: () => {
				if (hooks.exited) return undefined;
				refreshForeground();
				return hooks.foregroundProcess;
			},
			detach: () => {
				cleanupHooks();
				void this.request("detach", { sessionId: opened.sessionId }).catch(() => undefined);
			},
			kill: () => {
				cleanupHooks();
				void this.request("dispose", { sessionId: opened.sessionId }).catch(() => undefined);
			},
			onData: (listener) => {
				hooks.dataListeners.add(listener);
				return () => hooks.dataListeners.delete(listener);
			},
			onExit: (listener) => {
				hooks.exitListeners.add(listener);
				return () => hooks.exitListeners.delete(listener);
			},
		};
	}
}

export interface PersistentLocalPtyFactoryOptions {
	readonly daemonClient: TerminalDaemonClient;
	readonly fallbackFactory?: LocalPtyBackendFactory;
	readonly resolveEnvironmentOverlay?: (
		cwd: string,
	) => Promise<TerminalEnvironmentOverlay | null> | TerminalEnvironmentOverlay | null;
}

/**
 * 优先走脱离式终端守护进程，保证渲染重载/应用重启不断连；
 * 若守护进程被环境变量禁用或当前环境无法启动，透明降级到进程内 LocalPtyBackend。
 */
export function createPersistentLocalPtyBackendFactory(
	options: PersistentLocalPtyFactoryOptions,
): TerminalBackendFactory {
	const fallback =
		options.fallbackFactory ??
		createLocalPtyBackendFactory({
			resolveEnvironmentOverlay: options.resolveEnvironmentOverlay,
		});
	return {
		async open(openOptions: OpenTerminalBackendOptions): Promise<TerminalBackend> {
			if (isTerminalDaemonDisabledByEnv()) {
				return fallback.open(openOptions);
			}
			try {
				const shell = await resolveTerminalShellAsync({ customShellPath: openOptions.shellPath });
				let baseEnv = createTerminalEnvironment();
				if (options.resolveEnvironmentOverlay) {
					try {
						const overlay = await options.resolveEnvironmentOverlay(openOptions.cwd);
						if (overlay) {
							baseEnv = applyLaunchEnvironmentOverlay(baseEnv, {
								env: overlay.env,
								unsetKeys: overlay.unsetKeys ?? [],
							});
						}
					} catch (overlayError) {
						log.warn("failed to resolve workspace account environment overlay for daemon terminal", overlayError);
					}
				}
				const env = augmentHostCliEnvironment(baseEnv, openOptions.cwd, false);
				return await options.daemonClient.openOrAttach({
					...(openOptions.sessionKey ? { sessionKey: openOptions.sessionKey } : {}),
					file: shell.file,
					args: shell.args,
					cwd: openOptions.cwd,
					cols: openOptions.cols,
					rows: openOptions.rows,
					env,
				});
			} catch (error) {
				log.warn("detached terminal daemon unavailable; falling back to in-process PTY", error);
				return fallback.open(openOptions);
			}
		},
	};
}
