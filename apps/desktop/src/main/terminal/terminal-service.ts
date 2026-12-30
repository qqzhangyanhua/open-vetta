import { randomUUID } from "node:crypto";
import { parseProjectLocation } from "@vetta/ssh-transport/project-uri";
import {
	clampTerminalSize,
	type OpenTerminalRequest,
	type OpenTerminalResult,
	type TerminalCapabilities,
} from "../../shared/terminal-ipc.js";
import { createLocalPtyBackendFactory, probeLocalPty } from "./local-pty-backend.js";
import { createRemotePtyBackendFactory } from "./remote-pty-backend.js";
import type { OpenTerminalBackendOptions, TerminalBackend, TerminalBackendFactory } from "./terminal-backend.js";
import { TerminalSession } from "./terminal-session.js";
import { readTerminalShellPath } from "./terminal-shell-settings.js";

/**
 * 同时存在的终端上限。到顶时拒绝新建而不是回收最旧的：
 * 回收一个终端等于杀掉用户正在跑的进程。
 */
const MAX_SESSIONS = 24;

export interface RemoteTerminalOpenResult {
	readonly backend: TerminalBackend;
	/** 只能走 `ssh -tt` 降级（helper 不可用）：尺寸固定，界面要如实提示这个缺口。 */
	readonly degraded: boolean;
}

/**
 * 降级信息随每次 open 返回，而不是记在工厂上：两个终端并发打开时，
 * 工厂级的「上一次是否降级」会互相串味。
 */
export interface RemoteTerminalBackendFactory {
	open(options: OpenTerminalBackendOptions): Promise<RemoteTerminalOpenResult>;
}

export interface TerminalLocalOutputObserver {
	onOpen(terminalId: string, cwd: string): void;
	onData(terminalId: string, chunk: string): void;
	onClose(terminalId: string): void;
}

export interface TerminalServiceOptions {
	readonly localFactory?: TerminalBackendFactory;
	readonly remoteFactory?: RemoteTerminalBackendFactory;
	readonly maxSessions?: number;
	readonly newId?: () => string;
	readonly probeLocal?: () => { available: boolean; reason?: string };
	/** 终端 shell；缺省读用户设置。见 `readTerminalShellPath`。 */
	readonly readShellPath?: () => string | undefined;
	/** 监听本机终端 PTY 输出（如本机端口 URL 嗅探），远程终端不回调。 */
	readonly localOutputObserver?: TerminalLocalOutputObserver;
	/** 关闭不在当前内存表中的后台持久终端时回调（例如另一会话里的已脱离 tab）。 */
	readonly disposeDetachedBySessionKey?: (sessionKey: string) => Promise<void>;
	/** 退出前与守护进程断开控制端连接，但不终止守护进程中的活终端。 */
	readonly onDetachAll?: () => void;
}

export interface HostedTerminalSessionSummary {
	readonly terminalId: string;
	readonly cwd: string;
	readonly backend: OpenTerminalResult["backend"];
	readonly busy: boolean;
	readonly hasExited: boolean;
	readonly foregroundProcess: string | null;
}

export class TerminalOpenError extends Error {}

/**
 * 终端会话表。业务都在这里，IPC 层只做参数校验与转发（见 `main/ipc/AGENTS.md`）。
 *
 * 会话按 owner（渲染进程的 webContents id）登记：渲染进程崩溃或重载时拿不到显式
 * close，只能靠 owner 维度整批回收，否则 PTY 会变成孤儿进程一直占着。
 */
export class TerminalService {
	private readonly sessions = new Map<
		string,
		{
			session: TerminalSession;
			ownerId: number;
			cwd: string;
			sessionKey?: string;
			unsubscribeObserver?: () => void;
		}
	>();
	private readonly terminalIdBySessionKey = new Map<string, string>();
	private readonly localFactory: TerminalBackendFactory;
	private readonly remoteFactory: RemoteTerminalBackendFactory;
	private readonly maxSessions: number;
	private readonly newId: () => string;
	private readonly probeLocalPtyFn: () => { available: boolean; reason?: string };
	private readonly readShellPath: () => string | undefined;
	private readonly localOutputObserver?: TerminalLocalOutputObserver;
	private readonly disposeDetachedBySessionKey?: (sessionKey: string) => Promise<void>;
	private readonly onDetachAll?: () => void;

	constructor(options: TerminalServiceOptions = {}) {
		this.localFactory = options.localFactory ?? createLocalPtyBackendFactory();
		this.remoteFactory = options.remoteFactory ?? createRemotePtyBackendFactory();
		this.maxSessions = options.maxSessions ?? MAX_SESSIONS;
		this.newId = options.newId ?? (() => randomUUID());
		this.probeLocalPtyFn = options.probeLocal ?? probeLocalPty;
		this.readShellPath = options.readShellPath ?? readTerminalShellPath;
		this.localOutputObserver = options.localOutputObserver;
		this.disposeDetachedBySessionKey = options.disposeDetachedBySessionKey;
		this.onDetachAll = options.onDetachAll;
	}

	capabilities(): TerminalCapabilities {
		const probe = this.probeLocalPtyFn();
		return probe.available ? { localPty: true } : { localPty: false, unavailableReason: probe.reason };
	}

	async open(ownerId: number, request: OpenTerminalRequest): Promise<OpenTerminalResult> {
		const sessionKey = request.sessionKey?.trim() || undefined;
		if (sessionKey) {
			const existingId = this.terminalIdBySessionKey.get(sessionKey);
			if (existingId) this.detach(existingId);
		}
		if (this.sessions.size >= this.maxSessions) {
			throw new TerminalOpenError(`too many terminals open (limit ${this.maxSessions})`);
		}
		const size = clampTerminalSize(request.cols, request.rows);
		const location = parseProjectLocation(request.cwd);

		let backend: Awaited<ReturnType<TerminalBackendFactory["open"]>>;
		let backendKind: OpenTerminalResult["backend"];
		let degraded: OpenTerminalResult["degraded"];

		if (location.kind === "ssh") {
			// 远程项目的终端必须在远端跑，`cwd` 是 ssh:// 时**绝不**退回本机执行：
			// 那会让用户以为自己在操作远端仓库（ADR-0124）。
			const opened = await this.remoteFactory.open({
				cwd: request.cwd,
				cols: size.cols,
				rows: size.rows,
			});
			backend = opened.backend;
			backendKind = opened.degraded ? "ssh-tty" : "ssh-helper";
			if (opened.degraded) degraded = { reason: "helper-unavailable", noResize: true };
		} else {
			backend = await this.localFactory.open({
				cwd: location.path,
				cols: size.cols,
				rows: size.rows,
				...(sessionKey ? { sessionKey } : {}),
				// 用户配置的 shell 必须真的传下去：`OpenTerminalBackendOptions.shellPath`
				// 曾经是一个从来没人赋值的参数，终端因此永远拿默认壳。
				shellPath: this.readShellPath(),
			});
			backendKind = "local";
		}

		const session = new TerminalSession({ id: this.newId(), backend, backendKind });
		let unsubscribeObserver: (() => void) | undefined;
		if (backendKind === "local" && this.localOutputObserver && location.kind === "local") {
			const observer = this.localOutputObserver;
			const terminalId = session.id;
			let closed = false;
			const notifyClose = (): void => {
				if (closed) return;
				closed = true;
				observer.onClose(terminalId);
			};
			observer.onOpen(terminalId, location.path);
			const initialReplay = session.replay().data;
			if (initialReplay) observer.onData(terminalId, initialReplay);
			const unsub = session.subscribe((event) => {
				if (event.kind === "data") observer.onData(terminalId, event.data);
				else if (event.kind === "exit") notifyClose();
			});
			unsubscribeObserver = () => {
				unsub();
				notifyClose();
			};
		}
		this.sessions.set(session.id, {
			session,
			ownerId,
			cwd: location.kind === "local" ? location.path : request.cwd,
			...(sessionKey ? { sessionKey } : {}),
			unsubscribeObserver,
		});
		if (sessionKey) this.terminalIdBySessionKey.set(sessionKey, session.id);
		const replay = session.replay();
		return {
			terminalId: session.id,
			backend: backendKind,
			replay: replay.data,
			replayTruncated: replay.truncated,
			...(session.wasReattached ? { reattached: true } : {}),
			...(session.isPersistent ? { persistent: true } : {}),
			...(session.hasExited ? { exited: true, exitCode: session.exitEvent?.exitCode ?? null } : {}),
			degraded,
		};
	}

	get(terminalId: string): TerminalSession | undefined {
		return this.sessions.get(terminalId)?.session;
	}

	listSessions(): readonly HostedTerminalSessionSummary[] {
		const list: HostedTerminalSessionSummary[] = [];
		for (const [, entry] of this.sessions) {
			const { session, cwd } = entry;
			list.push({
				terminalId: session.id,
				cwd,
				backend: session.backendKind,
				busy: session.isBusy,
				hasExited: session.hasExited,
				foregroundProcess: session.foregroundProcess() ?? null,
			});
		}
		return list;
	}

	dispose(terminalId: string): void {
		const entry = this.sessions.get(terminalId);
		if (!entry) return;
		this.sessions.delete(terminalId);
		if (entry.sessionKey && this.terminalIdBySessionKey.get(entry.sessionKey) === terminalId) {
			this.terminalIdBySessionKey.delete(entry.sessionKey);
		}
		entry.unsubscribeObserver?.();
		entry.session.dispose();
	}

	/** 断开当前视图订阅：持久终端保留在守护进程中继续运行，非持久终端直接释放。 */
	detach(terminalId: string): void {
		const entry = this.sessions.get(terminalId);
		if (!entry) return;
		this.sessions.delete(terminalId);
		if (entry.sessionKey && this.terminalIdBySessionKey.get(entry.sessionKey) === terminalId) {
			this.terminalIdBySessionKey.delete(entry.sessionKey);
		}
		entry.unsubscribeObserver?.();
		entry.session.detach();
	}

	/** 用户显式关闭某个终端标签时，按稳定 sessionKey 终止对应 PTY（含后台已脱离的会话）。 */
	async disposeBySessionKey(sessionKey: string): Promise<void> {
		const key = sessionKey.trim();
		if (!key) return;
		const existingId = this.terminalIdBySessionKey.get(key);
		if (existingId) {
			this.dispose(existingId);
			return;
		}
		await this.disposeDetachedBySessionKey?.(key);
	}

	/** 渲染进程销毁或导航时的兜底回收：持久守护进程终端仅 detach 不断连，其余直接释放。 */
	disposeOwnedBy(ownerId: number): void {
		for (const [terminalId, entry] of [...this.sessions]) {
			if (entry.ownerId === ownerId) {
				this.sessions.delete(terminalId);
				if (entry.sessionKey && this.terminalIdBySessionKey.get(entry.sessionKey) === terminalId) {
					this.terminalIdBySessionKey.delete(entry.sessionKey);
				}
				entry.unsubscribeObserver?.();
				if (entry.session.isPersistent) entry.session.detach();
				else entry.session.dispose();
			}
		}
	}

	/** 桌面端退出/重载时的优雅清理：持久终端仅脱离控制端继续保活，非持久终端直接回收。 */
	disposeAll(): void {
		for (const [, entry] of [...this.sessions]) {
			entry.unsubscribeObserver?.();
			if (entry.session.isPersistent) entry.session.detach();
			else entry.session.dispose();
		}
		this.sessions.clear();
		this.terminalIdBySessionKey.clear();
		this.onDetachAll?.();
	}

	get size(): number {
		return this.sessions.size;
	}
}
