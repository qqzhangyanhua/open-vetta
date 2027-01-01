import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { EXTERNAL_INVOCATION_CUSTOM_TYPE } from "@vetta/runtime-core/conversation";
import type { WorkingCopy, WorkingCopyPort } from "@vetta/runtime-node/working-copy";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { externalWorkingCopyUnavailableMessage } from "../../shared/external-working-copy.js";
import {
	createProgramStatusOscScanner,
	PROGRAM_STATUS_QUERY_REPLY,
	type ProgramStatusFacet,
	ProgramStatusRecordSet,
	programStatusFacetFromRecord,
	programStatusFacetsEqual,
	selectEffectiveProgramStatusRecord,
} from "../../shared/program-status/index.js";
import { findExternalAgentAdapter } from "./grok-adapter.js";
import { type ExternalInvocationOrigin, rebuildExternalInvocationOrigins } from "./origins.js";
import {
	EXTERNAL_INVOCATION_OUTPUT_LIMIT_BYTES,
	ExternalInvocationOutputCapture,
	type ExtractPlainExternalOutputOptions,
	extractPlainExternalOutput,
} from "./output-capture.js";
import { type ExternalInvocationSessionAgent, latestExternalAgentBySession } from "./session-agents.js";
import { externalWorkingCopyId } from "./working-copy.js";

export interface ExternalInvocationProcess {
	onData(listener: (chunk: string) => void): () => void;
	onExit(listener: (event: { exitCode: number | null }) => void): () => void;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(): void;
}

export interface ExternalInvocationProcesses {
	start(options: {
		file: string;
		args: readonly string[];
		cwd: string;
		cols?: number;
		rows?: number;
		env?: Readonly<Record<string, string>>;
		unsetEnvKeys?: readonly string[];
	}): Promise<ExternalInvocationProcess>;
}

export interface ExternalInvocationLaunchEnvironment {
	readonly env?: Readonly<Record<string, string>>;
	readonly unsetEnvKeys?: readonly string[];
	/** 本次调用对应的外部会话根目录（如托管账号目录），供退出后定位与 `--resume` 使用。 */
	readonly sessionsRoot?: string | null;
}

export interface ExternalInvocationEntry {
	readonly sessionId: string;
	readonly entryId: string;
	readonly customType: typeof EXTERNAL_INVOCATION_CUSTOM_TYPE;
	readonly timestamp: string;
	readonly data: ExternalInvocationEntryData;
}

export interface ExternalInvocationEntryData {
	readonly invocationId: string;
	readonly agentId: string;
	readonly agentLabel?: string;
	readonly prompt: string;
	readonly cwd: string;
	readonly status: "queued" | "running" | "completed" | "failed" | "interrupted";
	readonly exitCode: number | null;
	readonly failureReason: string | null;
	readonly interruptReason: "user" | "app-exit" | "cancelled" | null;
	readonly discardedBytes: number;
	readonly outputPath: string;
	readonly startedAt: string;
	readonly endedAt: string | null;
	readonly externalSessionId: string | null;
	readonly ordinal: number;
	readonly delegation?: ExternalInvocationDelegation;
	/** 在自己的工作副本里运行（ADR-0200），`cwd` 是副本里的目录。 */
	readonly workingCopyId?: string;
}

/** penguin 用工具交出去的调用（ADR-0199）。用户自己「发给」的调用没有这一项。 */
export interface ExternalInvocationDelegation {
	readonly toolCallId: string;
}

export interface ExternalInvocationEntryStore {
	append(entry: ExternalInvocationEntry): Promise<void> | void;
	list(): readonly ExternalInvocationEntry[];
	forget(sessionId: string): void;
}

export interface ExternalInvocationProgramStatusSnapshot {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId: string;
	readonly facet: ProgramStatusFacet;
}

export type ExternalInvocationEvent =
	| {
			readonly type: "running";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly agentId: string;
			readonly prompt: string;
			readonly ordinal: number;
			readonly externalSessionId: string | null;
			readonly startedAt: string;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "queued";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly agentId: string;
			readonly prompt: string;
			readonly ordinal: number;
			readonly externalSessionId: string | null;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "completed";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly exitCode: 0;
			readonly discardedBytes: number;
			readonly externalSessionId: string | null;
			readonly ordinal: number;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "failed";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly exitCode: number | null;
			readonly reason: string;
			readonly discardedBytes: number;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "interrupted";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly reason: "user" | "app-exit" | "cancelled";
			readonly message: string;
			readonly agentId?: string;
			readonly prompt?: string;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "output";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly chunk: string;
	  }
	| {
			readonly type: "truncated";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly discardedBytes: number;
	  }
	| {
			readonly type: "program-status";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly agentId: string;
			readonly facet: ProgramStatusFacet | null;
	  };

export interface ExternalInvocationService {
	start(request: {
		sessionId: string;
		cwd: string;
		prompt: string;
		agentId: string;
		referencedPaths?: readonly string[];
		externalSessionId?: string | null;
		newSession?: boolean;
		historyResume?: { readonly externalSessionId: string; readonly cwd: string; readonly title?: string };
		/** 委派总是开新终端：不复用、不排队、不续接，用户自己的调用也不会接到它上面。 */
		delegation?: ExternalInvocationDelegation;
		/** 给会话目录开一份工作副本，在副本里运行（ADR-0200）。同样总是开新终端。 */
		isolated?: boolean;
		cols?: number;
		rows?: number;
	}): Promise<{ invocationId: string; workingCopy?: { readonly id: string; readonly cwd: string } }>;
	subscribe(
		sessionId: string,
		listener: (event: ExternalInvocationEvent) => void,
		options?: { readonly replayOutput?: boolean },
	): () => void;
	subscribeRunning(listener: (sessionIds: readonly string[]) => void): () => void;
	subscribeProgramStatuses(
		listener: (statuses: readonly ExternalInvocationProgramStatusSnapshot[]) => void,
	): () => void;
	writeInput(invocationId: string, data: string): void;
	resize(invocationId: string, cols: number, rows: number): void;
	stop(invocationId: string): void;
	deleteSession(sessionId: string): Promise<void>;
	origins(): readonly ExternalInvocationOrigin[];
	sessionAgents(): readonly ExternalInvocationSessionAgent[];
	shutdown(): void;
	recover(): Promise<void>;
	readOutput(sessionId: string, invocationId: string): { head: string; tail: string; discardedBytes: number } | null;
	readPlainOutput(sessionId: string, invocationId: string, options?: ExtractPlainExternalOutputOptions): string | null;
	recordedDirectoryExists(cwd: string): boolean;
	isAgentRunning(agentId: string): boolean;
	/** 这个会话里一次调用记下的数据；没有这次调用时为 null。 */
	describe(sessionId: string, invocationId: string): ExternalInvocationEntryData | null;
}

const INTERRUPT_MESSAGE = {
	user: "已中断（你停止了它）",
	"app-exit": "已中断（应用退出）",
	cancelled: "已中断（已取消）",
} as const;

const DEFAULT_OUTPUT_FLUSH_DEBOUNCE_MS = 250;

interface ActiveCaptureState {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly outputPath: string;
	readonly capture: ExternalInvocationOutputCapture;
	dirty: boolean;
	deleted: boolean;
	timer: ReturnType<typeof setTimeout> | undefined;
	writing: Promise<void> | undefined;
}

export function createExternalInvocationService(deps: {
	processes: ExternalInvocationProcesses;
	entries: ExternalInvocationEntryStore;
	artifactDirectory(sessionId: string): string;
	clock: { now(): number };
	ids: { next(): string };
	outputLimitBytes?: number;
	outputFlushDebounceMs?: number;
	sessionsDirectory?(agentId: string): string | null;
	/** 带副本的调用在这里开副本（ADR-0200）；没有就不支持。 */
	workingCopies?: Pick<WorkingCopyPort, "open">;
	resolveLaunchEnvironment?(input: {
		readonly agentId: string;
		readonly cwd: string;
	}): Promise<ExternalInvocationLaunchEnvironment | null> | ExternalInvocationLaunchEnvironment | null;
	onStarted?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly agentLabel: string;
		readonly prompt: string;
		readonly cwd: string;
		readonly startedAt: string;
		readonly historyResumeTitle?: string;
		readonly delegation?: ExternalInvocationDelegation;
	}): void;
	onInput?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly cwd: string;
		readonly startedAt: string;
		readonly data: string;
		readonly delegation?: ExternalInvocationDelegation;
	}): void;
	onOutput?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly agentLabel: string;
		readonly cwd: string;
		readonly chunk: string;
	}): void;
	onExited?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly cwd: string;
		readonly startedAt: string;
		readonly externalSessionId: string | null;
		readonly delegation?: ExternalInvocationDelegation;
	}): void;
	onProgramStatus?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly agentLabel: string;
		readonly cwd: string;
		readonly previous: ProgramStatusFacet | null;
		readonly current: ProgramStatusFacet | null;
	}): void;
	onSessionDeleted?(sessionId: string): void;
	/** 账本写不进去时，调用照常推进，只把原因交出去记日志。 */
	onEntryWriteFailed?(error: unknown): void;
}): ExternalInvocationService {
	const listeners = new Map<string, Set<(event: ExternalInvocationEvent) => void>>();
	const MAX_SAVED_OUTPUT_ENTRIES = 8;
	const MAX_SAVED_OUTPUT_BYTES = 16 * 1024 * 1024;
	const savedOutput = new Map<
		string,
		{ sessionId: string; invocationId: string; head: string; tail: string; discardedBytes: number; bytes: number }
	>();
	let savedOutputBytes = 0;

	function deleteSavedOutput(invocationId: string): void {
		const existing = savedOutput.get(invocationId);
		if (!existing) return;
		savedOutput.delete(invocationId);
		savedOutputBytes = Math.max(0, savedOutputBytes - existing.bytes);
	}

	function recordSavedOutput(entry: {
		sessionId: string;
		invocationId: string;
		head: string;
		tail: string;
		discardedBytes: number;
	}): void {
		deleteSavedOutput(entry.invocationId);
		const bytes = entry.head.length + entry.tail.length;
		savedOutput.set(entry.invocationId, { ...entry, bytes });
		savedOutputBytes += bytes;
		while (
			savedOutput.size > MAX_SAVED_OUTPUT_ENTRIES ||
			(savedOutput.size > 1 && savedOutputBytes > MAX_SAVED_OUTPUT_BYTES)
		) {
			const oldest = savedOutput.keys().next().value as string | undefined;
			if (!oldest) break;
			deleteSavedOutput(oldest);
		}
	}
	const activeCaptures = new Map<string, ActiveCaptureState>();
	const flushDebounceMs = deps.outputFlushDebounceMs ?? DEFAULT_OUTPUT_FLUSH_DEBOUNCE_MS;
	const processes = new Map<string, ExternalInvocationProcess>();
	const open = new Map<string, { sessionId: string; data: ExternalInvocationEntryData }>();
	const settled = new Set<string>();
	/** 正在开工作副本的调用，还没进 `open`；会话被删时从这里撤掉。 */
	const preparing = new Map<string, string>();
	let closed = false;
	const statusEvents = new Map<string, ExternalInvocationEvent>();
	const programStatuses = new Map<string, ExternalInvocationProgramStatusSnapshot>();
	const runningListeners = new Set<(sessionIds: readonly string[]) => void>();
	const programStatusListeners = new Set<(statuses: readonly ExternalInvocationProgramStatusSnapshot[]) => void>();
	const queues = new Map<string, string[]>();
	const lockOf = new Map<string, string>();
	const referencedPathsOf = new Map<string, readonly string[]>();
	const initialSizeOf = new Map<string, { readonly cols?: number; readonly rows?: number }>();
	const sessionsRootOf = new Map<string, string | null>();
	const entryChains = new Map<string, Promise<void>>();

	function runningSessionIds(): readonly string[] {
		const ids = new Set<string>();
		for (const invocationId of processes.keys()) {
			const sessionId = open.get(invocationId)?.sessionId;
			if (sessionId) ids.add(sessionId);
		}
		return [...ids];
	}

	function notifyRunning(): void {
		const ids = runningSessionIds();
		for (const listener of runningListeners) listener(ids);
	}

	function listProgramStatuses(): readonly ExternalInvocationProgramStatusSnapshot[] {
		return [...programStatuses.values()];
	}

	function notifyProgramStatuses(): void {
		const snapshot = listProgramStatuses();
		for (const listener of programStatusListeners) listener(snapshot);
	}

	function emit(event: ExternalInvocationEvent): void {
		let delivered = event;
		if (event.type !== "output" && event.type !== "truncated" && event.type !== "program-status") {
			// 委派、工作副本标记跟着每条状态事件走：只重放到终态时，渲染端也认得出这不在用户那条线上。
			const data = open.get(event.invocationId)?.data;
			delivered = {
				...event,
				...(data?.delegation ? { delegation: data.delegation } : {}),
				...(data?.workingCopyId ? { workingCopyId: data.workingCopyId } : {}),
			};
			statusEvents.set(event.invocationId, delivered);
		}
		for (const listener of listeners.get(event.sessionId) ?? []) listener(delivered);
	}

	/** 用户自己「发给」的那条线：同一会话、同一代理，不是 penguin 委派的，也不在工作副本里。复用、排队、续接都只看这条线。 */
	function inUserLane(owner: string, data: ExternalInvocationEntryData, sessionId: string, agentId: string): boolean {
		return owner === sessionId && data.agentId === agentId && !data.delegation && !data.workingCopyId;
	}

	async function openWorkingCopy(invocationId: string, dir: string): Promise<WorkingCopy> {
		if (!deps.workingCopies) throw new Error("Working copies are not available");
		const opened = await deps.workingCopies.open({ id: externalWorkingCopyId(invocationId), dir });
		if (opened.kind === "use-claims") throw new Error(externalWorkingCopyUnavailableMessage(opened.reason));
		return opened.copy;
	}

	function setProgramStatus(
		invocationId: string,
		meta: {
			readonly sessionId: string;
			readonly agentId: string;
			readonly agentLabel: string;
			readonly cwd: string;
		},
		nextFacet: ProgramStatusFacet | null,
		options?: { readonly broadcast?: boolean; readonly notifyCallback?: boolean },
	): boolean {
		const previous = programStatuses.get(invocationId)?.facet ?? null;
		if (programStatusFacetsEqual(previous, nextFacet)) return false;
		if (nextFacet === null) {
			programStatuses.delete(invocationId);
		} else {
			programStatuses.set(invocationId, {
				sessionId: meta.sessionId,
				invocationId,
				agentId: meta.agentId,
				facet: nextFacet,
			});
		}
		emit({
			type: "program-status",
			sessionId: meta.sessionId,
			invocationId,
			agentId: meta.agentId,
			facet: nextFacet,
		});
		if (options?.broadcast !== false) notifyProgramStatuses();
		if (options?.notifyCallback !== false) {
			deps.onProgramStatus?.({
				sessionId: meta.sessionId,
				invocationId,
				agentId: meta.agentId,
				agentLabel: meta.agentLabel,
				cwd: meta.cwd,
				previous,
				current: nextFacet,
			});
		}
		return true;
	}

	function timestamp(): string {
		return new Date(deps.clock.now()).toISOString();
	}

	async function append(entry: ExternalInvocationEntry): Promise<void> {
		await deps.entries.append(entry);
	}

	/** 同一 invocation 的账本写入按因果顺序串行化，同时不让异步 metadata 持久化阻塞 PTY 进程启动。 */
	function appendForInvocation(invocationId: string, entry: ExternalInvocationEntry): Promise<void> {
		const previous = entryChains.get(invocationId);
		const run = async (): Promise<void> => {
			await append(entry);
		};
		const next = previous ? previous.then(run, run) : run();
		entryChains.set(invocationId, next);
		const forget = (): void => {
			if (entryChains.get(invocationId) === next) entryChains.delete(invocationId);
		};
		// 不用 finally：它会把拒绝再传给一个没人接的 Promise。
		void next.then(forget, forget);
		return next;
	}

	async function recordForInvocation(invocationId: string, entry: ExternalInvocationEntry): Promise<void> {
		try {
			await appendForInvocation(invocationId, entry);
		} catch (error) {
			deps.onEntryWriteFailed?.(error);
		}
	}

	/** 拉起进程要等账号环境和 PTY，等的时候调用可能已被停掉、随会话删掉，或应用正在退出。 */
	function launchCancelled(invocationId: string): boolean {
		return closed || settled.has(invocationId) || !open.has(invocationId);
	}

	function lockKey(agentId: string, externalSessionId: string): string {
		return `${agentId}\0${externalSessionId}`;
	}

	function latestExternalSessionId(sessionId: string, agentId: string): string | null {
		let found: string | null = null;
		for (const entry of deps.entries.list()) {
			if (inUserLane(entry.sessionId, entry.data, sessionId, agentId) && entry.data.externalSessionId) {
				found = entry.data.externalSessionId;
			}
		}
		for (const live of open.values()) {
			if (inUserLane(live.sessionId, live.data, sessionId, agentId) && live.data.externalSessionId) {
				found = live.data.externalSessionId;
			}
		}
		return found;
	}

	function pendingHead(sessionId: string, agentId: string): string | null {
		let head: string | null = null;
		let started = "";
		for (const [id, live] of open) {
			if (settled.has(id) || !inUserLane(live.sessionId, live.data, sessionId, agentId)) continue;
			if (live.data.externalSessionId) continue;
			if (live.data.status !== "running" && live.data.status !== "queued") continue;
			if (!head || live.data.startedAt >= started) {
				head = id;
				started = live.data.startedAt;
			}
		}
		return head;
	}

	function lockBusy(lock: string): boolean {
		for (const [id, live] of open) {
			if (lockOf.get(id) === lock && live.data.status === "running" && !settled.has(id)) return true;
		}
		return false;
	}

	function ordinalFor(agentId: string, externalSessionId: string | null, headId: string | null): number {
		if (externalSessionId) {
			const ids = new Set<string>();
			for (const entry of deps.entries.list()) {
				if (entry.data.agentId === agentId && entry.data.externalSessionId === externalSessionId) {
					ids.add(entry.data.invocationId);
				}
			}
			for (const [id, live] of open) {
				if (live.data.agentId === agentId && live.data.externalSessionId === externalSessionId) ids.add(id);
			}
			return ids.size + 1;
		}
		if (!headId) return 1;
		const lock = lockOf.get(headId) ?? `pending\0${headId}`;
		return (open.get(headId)?.data.ordinal ?? 1) + (queues.get(lock)?.length ?? 0) + 1;
	}

	function enqueue(lock: string, invocationId: string): void {
		const waiting = queues.get(lock) ?? [];
		waiting.push(invocationId);
		queues.set(lock, waiting);
		lockOf.set(invocationId, lock);
	}

	function pump(lock: string): void {
		if (lockBusy(lock)) return;
		const waiting = queues.get(lock) ?? [];
		while (waiting.length > 0) {
			const next = waiting.shift();
			if (!next || settled.has(next)) continue;
			const live = open.get(next);
			if (!live || live.data.status !== "queued") continue;
			void launch(next);
			return;
		}
	}

	function locatedExternalSessionId(data: ExternalInvocationEntryData): string | null {
		const root = sessionsRootOf.get(data.invocationId) ?? deps.sessionsDirectory?.(data.agentId) ?? null;
		const adapter = findExternalAgentAdapter(data.agentId);
		if (!root || !adapter) return data.externalSessionId;
		return (
			adapter.locateSessionId({
				sessionsRoot: root,
				cwd: data.cwd,
				startedAt: Date.parse(data.startedAt),
			}) ?? data.externalSessionId
		);
	}

	function release(invocationId: string, externalSessionId: string | null): void {
		const current = lockOf.get(invocationId);
		if (!current) return;
		const agentId = open.get(invocationId)?.data.agentId;
		const pending = `pending\0${invocationId}`;
		const waiters = queues.get(pending) ?? [];
		queues.delete(pending);
		if (externalSessionId && agentId && waiters.length > 0) {
			const next = lockKey(agentId, externalSessionId);
			for (const id of waiters) {
				const live = open.get(id);
				if (!live) continue;
				open.set(id, { ...live, data: { ...live.data, externalSessionId } });
				lockOf.set(id, next);
			}
			queues.set(next, [...(queues.get(next) ?? []), ...waiters]);
			pump(next);
			return;
		}
		if (waiters.length > 0) queues.set(pending, waiters);
		pump(current);
	}

	function flushActiveCaptureAsync(active: ActiveCaptureState): Promise<void> {
		if (active.timer !== undefined) {
			clearTimeout(active.timer);
			active.timer = undefined;
		}
		if (active.deleted || !active.dirty) return active.writing ?? Promise.resolve();
		const run = async (): Promise<void> => {
			while (active.dirty && !active.deleted) {
				active.dirty = false;
				const snapshot = active.capture.snapshot();
				const stats = active.capture.stats();
				try {
					await writeFile(active.outputPath, snapshot.body);
					if (active.deleted) return;
					await writeFile(
						`${active.outputPath}.meta.json`,
						JSON.stringify({ discardedBytes: stats.discardedBytes, headBytes: stats.headBytes }),
					);
				} catch {
					return;
				}
			}
		};
		const next = (active.writing ?? Promise.resolve()).then(run, run);
		active.writing = next;
		void next.finally(() => {
			if (active.writing === next) active.writing = undefined;
		});
		return next;
	}

	function scheduleActiveCaptureFlush(active: ActiveCaptureState): void {
		if (active.deleted || active.timer !== undefined) return;
		if (flushDebounceMs <= 0) {
			void flushActiveCaptureAsync(active);
			return;
		}
		active.timer = setTimeout(() => {
			active.timer = undefined;
			void flushActiveCaptureAsync(active);
		}, flushDebounceMs);
		active.timer.unref?.();
	}

	function flushActiveCaptureSync(active: ActiveCaptureState): void {
		if (active.timer !== undefined) {
			clearTimeout(active.timer);
			active.timer = undefined;
		}
		const parts = active.capture.parts();
		recordSavedOutput({
			sessionId: active.sessionId,
			invocationId: active.invocationId,
			...parts,
		});
		if (active.deleted || !active.dirty) return;
		active.dirty = false;
		try {
			const snapshot = active.capture.snapshot();
			writeFileSync(active.outputPath, snapshot.body);
			writeFileSync(
				`${active.outputPath}.meta.json`,
				JSON.stringify({ discardedBytes: parts.discardedBytes, headBytes: parts.headBytes }),
			);
		} catch {
			// Directory may already have been deleted during teardown.
		}
	}

	async function launch(invocationId: string): Promise<void> {
		const current = open.get(invocationId);
		if (!current || launchCancelled(invocationId)) return;
		const adapter = findExternalAgentAdapter(current.data.agentId);
		if (!adapter) return;
		let data = current.data;
		if (data.status === "queued") {
			data = { ...data, status: "running" };
			open.set(invocationId, { sessionId: current.sessionId, data });
			void recordForInvocation(invocationId, {
				sessionId: current.sessionId,
				entryId: deps.ids.next(),
				customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
				timestamp: timestamp(),
				data,
			});
		}
		emit({
			type: "running",
			sessionId: current.sessionId,
			invocationId,
			agentId: data.agentId,
			prompt: data.prompt,
			ordinal: data.ordinal,
			externalSessionId: data.externalSessionId,
			startedAt: data.startedAt,
		});
		const paths = referencedPathsOf.get(invocationId) ?? [];
		const initialSize = initialSizeOf.get(invocationId);
		let launchOverlay: ExternalInvocationLaunchEnvironment | null = null;
		if (deps.resolveLaunchEnvironment) {
			try {
				launchOverlay = await deps.resolveLaunchEnvironment({
					agentId: data.agentId,
					cwd: data.cwd,
				});
			} catch {
				launchOverlay = null;
			}
			if (launchCancelled(invocationId)) return;
		}
		if (launchOverlay?.sessionsRoot !== undefined) {
			sessionsRootOf.set(invocationId, launchOverlay.sessionsRoot);
		}
		const mergedEnv =
			launchOverlay?.env || adapter.env ? { ...(launchOverlay?.env ?? {}), ...(adapter.env ?? {}) } : undefined;
		const unsetEnvKeys =
			launchOverlay?.unsetEnvKeys && launchOverlay.unsetEnvKeys.length > 0 ? launchOverlay.unsetEnvKeys : undefined;
		let process: ExternalInvocationProcess;
		try {
			process = await deps.processes.start({
				file: adapter.executable,
				args: data.externalSessionId
					? adapter.resumeArgs(data.prompt, data.externalSessionId, paths)
					: adapter.singleInstructionArgs(data.prompt, paths),
				cwd: data.cwd,
				...(initialSize?.cols !== undefined ? { cols: initialSize.cols } : {}),
				...(initialSize?.rows !== undefined ? { rows: initialSize.rows } : {}),
				...(mergedEnv ? { env: mergedEnv } : {}),
				...(unsetEnvKeys ? { unsetEnvKeys } : {}),
			});
		} catch (error) {
			if (launchCancelled(invocationId)) return;
			const reason = error instanceof Error ? error.message : String(error);
			const endedAt = timestamp();
			settled.add(invocationId);
			const failed: ExternalInvocationEntryData = {
				...data,
				status: "failed",
				exitCode: null,
				failureReason: reason,
				interruptReason: null,
				discardedBytes: 0,
				endedAt,
			};
			open.set(invocationId, { sessionId: current.sessionId, data: failed });
			await recordForInvocation(invocationId, {
				sessionId: current.sessionId,
				entryId: deps.ids.next(),
				customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
				timestamp: endedAt,
				data: failed,
			});
			emit({
				type: "failed",
				sessionId: current.sessionId,
				invocationId,
				exitCode: null,
				reason,
				discardedBytes: 0,
			});
			release(invocationId, data.externalSessionId);
			return;
		}
		if (launchCancelled(invocationId)) {
			process.kill();
			return;
		}
		processes.set(invocationId, process);
		notifyRunning();
		const capture = new ExternalInvocationOutputCapture(
			deps.outputLimitBytes ?? EXTERNAL_INVOCATION_OUTPUT_LIMIT_BYTES,
		);
		const activeCapture: ActiveCaptureState = {
			sessionId: current.sessionId,
			invocationId,
			outputPath: data.outputPath,
			capture,
			dirty: false,
			deleted: false,
			timer: undefined,
			writing: undefined,
		};
		activeCaptures.set(invocationId, activeCapture);
		const scanProgramStatus = createProgramStatusOscScanner();
		const programStatusRecords = new ProgramStatusRecordSet();
		const statusMeta = {
			sessionId: current.sessionId,
			agentId: data.agentId,
			agentLabel: data.agentLabel ?? adapter.label,
			cwd: data.cwd,
		};
		process.onData((chunk) => {
			let recordsChanged = false;
			for (const streamEvent of scanProgramStatus(chunk)) {
				if (streamEvent.type === "query") {
					// 在渲染端 xterm 收到 DA1 哨兵之前立刻通过 PTY 应答 OSC 7501 探针。
					try {
						process.write(PROGRAM_STATUS_QUERY_REPLY);
					} catch {
						// 进程正在退出时忽略写回失败。
					}
					continue;
				}
				if (streamEvent.type === "report") {
					recordsChanged = programStatusRecords.apply(streamEvent.report) || recordsChanged;
				} else if (streamEvent.type === "prompt-start") {
					recordsChanged = programStatusRecords.endProgram() || recordsChanged;
				} else if (streamEvent.type === "full-reset") {
					recordsChanged = programStatusRecords.reset() || recordsChanged;
				}
			}
			if (recordsChanged) {
				const effective = selectEffectiveProgramStatusRecord(programStatusRecords);
				const nextFacet = effective ? programStatusFacetFromRecord(effective, deps.clock.now()) : null;
				setProgramStatus(invocationId, statusMeta, nextFacet);
			}
			capture.push(chunk);
			activeCapture.dirty = true;
			scheduleActiveCaptureFlush(activeCapture);
			deps.onOutput?.({
				sessionId: current.sessionId,
				invocationId,
				agentId: data.agentId,
				agentLabel: statusMeta.agentLabel,
				cwd: data.cwd,
				chunk,
			});
			emit({ type: "output", sessionId: current.sessionId, invocationId, chunk });
		});
		process.onExit((event) => {
			if (settled.has(invocationId)) return;
			settled.add(invocationId);
			processes.delete(invocationId);
			setProgramStatus(invocationId, statusMeta, null);
			notifyRunning();
			const snapshot = capture.snapshot();
			// 若进程退出前仍有未落盘的尾部输出，在终态落盘一次（热路径 onData 全程走异步防抖）。
			if (!activeCapture.dirty && !existsSync(activeCapture.outputPath)) activeCapture.dirty = true;
			flushActiveCaptureSync(activeCapture);
			if (activeCaptures.get(invocationId) === activeCapture) activeCaptures.delete(invocationId);
			const endedAt = timestamp();
			const failed = event.exitCode !== 0;
			const externalSessionId = locatedExternalSessionId(data);
			const finished = {
				...data,
				externalSessionId,
				status: failed ? ("failed" as const) : ("completed" as const),
				exitCode: event.exitCode,
				failureReason: failed ? `exit ${event.exitCode ?? "null"}` : null,
				interruptReason: null,
				discardedBytes: snapshot.discardedBytes,
				endedAt,
			};
			open.set(invocationId, { sessionId: current.sessionId, data: finished });
			const publishExit = (): void => {
				if (failed) {
					emit({
						type: "failed",
						sessionId: current.sessionId,
						invocationId,
						exitCode: event.exitCode,
						reason: `exit ${event.exitCode ?? "null"}`,
						discardedBytes: snapshot.discardedBytes,
					});
				} else {
					emit({
						type: "completed",
						sessionId: current.sessionId,
						invocationId,
						exitCode: 0,
						discardedBytes: snapshot.discardedBytes,
						externalSessionId,
						ordinal: data.ordinal,
					});
				}
				release(invocationId, externalSessionId);
				deps.onExited?.({
					sessionId: current.sessionId,
					invocationId,
					agentId: data.agentId,
					cwd: data.cwd,
					startedAt: data.startedAt,
					externalSessionId,
					...(data.delegation ? { delegation: data.delegation } : {}),
				});
			};
			void recordForInvocation(invocationId, {
				sessionId: current.sessionId,
				entryId: deps.ids.next(),
				customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
				timestamp: endedAt,
				data: finished,
			}).then(publishExit);
		});
	}

	function readSavedOutput(
		sessionId: string,
		invocationId: string,
	): { head: string; tail: string; discardedBytes: number } | null {
		const active = activeCaptures.get(invocationId);
		if (active && active.sessionId === sessionId) {
			const parts = active.capture.parts();
			return { head: parts.head, tail: parts.tail, discardedBytes: parts.discardedBytes };
		}
		const saved = savedOutput.get(invocationId);
		if (saved && saved.sessionId === sessionId) {
			return { head: saved.head, tail: saved.tail, discardedBytes: saved.discardedBytes };
		}
		const file = join(deps.artifactDirectory(sessionId), `${invocationId}.pty`);
		if (!existsSync(file)) return null;
		const body = readFileSync(file);
		const metaPath = `${file}.meta.json`;
		const meta = existsSync(metaPath)
			? (JSON.parse(readFileSync(metaPath, "utf8")) as { discardedBytes?: number; headBytes?: number })
			: {};
		const discardedBytes = meta.discardedBytes ?? 0;
		const headBytes = meta.headBytes ?? body.length;
		if (discardedBytes <= 0) return { head: body.toString("utf8"), tail: "", discardedBytes: 0 };
		return {
			head: body.subarray(0, headBytes).toString("utf8"),
			tail: body.subarray(headBytes).toString("utf8"),
			discardedBytes,
		};
	}

	return {
		subscribe(sessionId, listener, options) {
			const set = listeners.get(sessionId) ?? new Set();
			set.add(listener);
			listeners.set(sessionId, set);
			for (const status of statusEvents.values()) {
				if (status.sessionId === sessionId) listener(status);
			}
			for (const snapshot of programStatuses.values()) {
				if (snapshot.sessionId === sessionId) {
					listener({
						type: "program-status",
						sessionId,
						invocationId: snapshot.invocationId,
						agentId: snapshot.agentId,
						facet: snapshot.facet,
					});
				}
			}
			if (options?.replayOutput !== false) {
				const replayed = new Set<string>();
				for (const active of activeCaptures.values()) {
					if (active.sessionId !== sessionId) continue;
					replayed.add(active.invocationId);
					const parts = active.capture.parts();
					if (parts.head.length > 0) {
						listener({ type: "output", sessionId, invocationId: active.invocationId, chunk: parts.head });
					}
					if (parts.discardedBytes > 0) {
						listener({
							type: "truncated",
							sessionId,
							invocationId: active.invocationId,
							discardedBytes: parts.discardedBytes,
						});
					}
					if (parts.tail.length > 0) {
						listener({ type: "output", sessionId, invocationId: active.invocationId, chunk: parts.tail });
					}
				}
				for (const saved of savedOutput.values()) {
					if (saved.sessionId !== sessionId || replayed.has(saved.invocationId)) continue;
					if (saved.head.length > 0) {
						listener({ type: "output", sessionId, invocationId: saved.invocationId, chunk: saved.head });
					}
					if (saved.discardedBytes > 0) {
						listener({
							type: "truncated",
							sessionId,
							invocationId: saved.invocationId,
							discardedBytes: saved.discardedBytes,
						});
					}
					if (saved.tail.length > 0) {
						listener({ type: "output", sessionId, invocationId: saved.invocationId, chunk: saved.tail });
					}
				}
			}
			return () => set.delete(listener);
		},
		subscribeRunning(listener) {
			runningListeners.add(listener);
			listener(runningSessionIds());
			return () => runningListeners.delete(listener);
		},
		subscribeProgramStatuses(listener) {
			programStatusListeners.add(listener);
			listener(listProgramStatuses());
			return () => programStatusListeners.delete(listener);
		},
		writeInput(invocationId, data) {
			const proc = processes.get(invocationId);
			if (!proc) return;
			proc.write(data);
			const current = open.get(invocationId);
			if (current) {
				deps.onInput?.({
					sessionId: current.sessionId,
					invocationId,
					agentId: current.data.agentId,
					cwd: current.data.cwd,
					startedAt: current.data.startedAt,
					data,
					...(current.data.delegation ? { delegation: current.data.delegation } : {}),
				});
			}
		},
		resize(invocationId, cols, rows) {
			if (cols < 2 || rows < 2) return;
			processes.get(invocationId)?.resize(cols, rows);
		},
		stop(invocationId) {
			const current = open.get(invocationId);
			if (!current || settled.has(invocationId)) return;
			const proc = processes.get(invocationId);
			if (current.data.status === "queued") {
				settled.add(invocationId);
				for (const [lock, waiting] of queues)
					queues.set(
						lock,
						waiting.filter((id) => id !== invocationId),
					);
				const endedAt = timestamp();
				const message = INTERRUPT_MESSAGE.cancelled;
				const cancelled: ExternalInvocationEntryData = {
					...current.data,
					status: "interrupted",
					exitCode: null,
					failureReason: message,
					interruptReason: "cancelled",
					endedAt,
				};
				open.set(invocationId, { sessionId: current.sessionId, data: cancelled });
				void recordForInvocation(invocationId, {
					sessionId: current.sessionId,
					entryId: deps.ids.next(),
					customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
					timestamp: endedAt,
					data: cancelled,
				});
				emit({
					type: "interrupted",
					sessionId: current.sessionId,
					invocationId,
					agentId: current.data.agentId,
					prompt: current.data.prompt,
					reason: "cancelled",
					message,
				});
				return;
			}
			settled.add(invocationId);
			// 进程还没拉起来时没有东西可杀，由 launch 在拿到进程后自己收掉。
			proc?.kill();
			processes.delete(invocationId);
			setProgramStatus(
				invocationId,
				{
					sessionId: current.sessionId,
					agentId: current.data.agentId,
					agentLabel: current.data.agentLabel ?? current.data.agentId,
					cwd: current.data.cwd,
				},
				null,
			);
			const active = activeCaptures.get(invocationId);
			if (active) {
				flushActiveCaptureSync(active);
				activeCaptures.delete(invocationId);
			}
			notifyRunning();
			const endedAt = timestamp();
			const message = INTERRUPT_MESSAGE.user;
			const externalSessionId = locatedExternalSessionId(current.data);
			const interrupted: ExternalInvocationEntryData = {
				...current.data,
				externalSessionId,
				status: "interrupted",
				exitCode: null,
				failureReason: message,
				interruptReason: "user",
				endedAt,
			};
			open.set(invocationId, { sessionId: current.sessionId, data: interrupted });
			void recordForInvocation(invocationId, {
				sessionId: current.sessionId,
				entryId: deps.ids.next(),
				customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
				timestamp: endedAt,
				data: interrupted,
			});
			emit({
				type: "interrupted",
				sessionId: current.sessionId,
				invocationId,
				agentId: current.data.agentId,
				prompt: current.data.prompt,
				reason: "user",
				message,
			});
			release(invocationId, externalSessionId);
			deps.onExited?.({
				sessionId: current.sessionId,
				invocationId,
				agentId: current.data.agentId,
				cwd: current.data.cwd,
				startedAt: current.data.startedAt,
				externalSessionId,
				...(current.data.delegation ? { delegation: current.data.delegation } : {}),
			});
		},
		async deleteSession(sessionId) {
			const locks = new Set<string>();
			const doomed: string[] = [];
			for (const [id, owner] of preparing) if (owner === sessionId) preparing.delete(id);
			for (const [id, live] of open) {
				if (live.sessionId !== sessionId) continue;
				doomed.push(id);
				const lock = lockOf.get(id);
				if (lock) locks.add(lock);
			}
			const inFlightWrites: Promise<void>[] = [];
			let programStatusChanged = false;
			for (const id of doomed) {
				settled.add(id);
				const active = activeCaptures.get(id);
				if (active) {
					active.deleted = true;
					active.dirty = false;
					if (active.timer !== undefined) {
						clearTimeout(active.timer);
						active.timer = undefined;
					}
					if (active.writing) inFlightWrites.push(active.writing);
					activeCaptures.delete(id);
				}
				const proc = processes.get(id);
				if (proc) {
					proc.kill();
					processes.delete(id);
				}
				const live = open.get(id);
				if (live && programStatuses.has(id)) {
					programStatusChanged =
						setProgramStatus(
							id,
							{
								sessionId: live.sessionId,
								agentId: live.data.agentId,
								agentLabel: live.data.agentLabel ?? live.data.agentId,
								cwd: live.data.cwd,
							},
							null,
							{ broadcast: false },
						) || programStatusChanged;
				}
				open.delete(id);
				lockOf.delete(id);
				referencedPathsOf.delete(id);
				initialSizeOf.delete(id);
				entryChains.delete(id);
				deleteSavedOutput(id);
				statusEvents.delete(id);
			}
			if (inFlightWrites.length > 0) await Promise.allSettled(inFlightWrites);
			for (const [lock, waiting] of queues) {
				const next = waiting.filter((id) => !doomed.includes(id));
				if (next.length > 0) queues.set(lock, next);
				else queues.delete(lock);
			}
			deps.entries.forget(sessionId);
			deps.onSessionDeleted?.(sessionId);
			rmSync(deps.artifactDirectory(sessionId), { recursive: true, force: true });
			if (programStatusChanged) notifyProgramStatuses();
			notifyRunning();
			for (const lock of locks) pump(lock);
		},
		origins() {
			return rebuildExternalInvocationOrigins(deps.entries.list());
		},
		sessionAgents() {
			return latestExternalAgentBySession(deps.entries.list());
		},
		shutdown() {
			closed = true;
			for (const [invocationId, proc] of processes) {
				settled.add(invocationId);
				proc.kill();
			}
			processes.clear();
			const hadStatuses = programStatuses.size > 0;
			programStatuses.clear();
			for (const active of activeCaptures.values()) {
				flushActiveCaptureSync(active);
			}
			activeCaptures.clear();
			if (hadStatuses) notifyProgramStatuses();
			notifyRunning();
		},
		async recover() {
			const latest = new Map<string, ExternalInvocationEntry>();
			for (const entry of deps.entries.list()) latest.set(entry.data.invocationId, entry);
			for (const entry of latest.values()) {
				if (entry.data.status !== "running" && entry.data.status !== "queued") continue;
				const endedAt = timestamp();
				const externalSessionId = locatedExternalSessionId(entry.data);
				await append({
					sessionId: entry.sessionId,
					entryId: deps.ids.next(),
					customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
					timestamp: endedAt,
					data: {
						...entry.data,
						externalSessionId,
						status: "interrupted",
						interruptReason: "app-exit",
						failureReason: INTERRUPT_MESSAGE["app-exit"],
						endedAt,
					},
				});
			}
		},
		readOutput(sessionId, invocationId) {
			return readSavedOutput(sessionId, invocationId);
		},
		readPlainOutput(sessionId, invocationId, options) {
			const parts = readSavedOutput(sessionId, invocationId);
			return parts ? extractPlainExternalOutput(parts, options) : null;
		},
		recordedDirectoryExists(cwd) {
			return isDirectory(cwd);
		},
		isAgentRunning(agentId) {
			for (const [id, live] of open) {
				if (settled.has(id)) continue;
				if (live.data.agentId !== agentId) continue;
				if (live.data.status === "running" || live.data.status === "queued") return true;
			}
			return false;
		},
		describe(sessionId, invocationId) {
			const live = open.get(invocationId);
			if (live) return live.sessionId === sessionId ? live.data : null;
			// 账本只追加，同一次调用有多条，最后一条是最新状态。
			let latest: ExternalInvocationEntryData | null = null;
			for (const entry of deps.entries.list()) {
				if (entry.sessionId === sessionId && entry.data.invocationId === invocationId) latest = entry.data;
			}
			return latest;
		},
		async start(request) {
			const history = request.historyResume;
			const cwd = history?.cwd ?? request.cwd;
			if (isSshProjectUri(cwd) || isSshProjectUri(request.cwd)) {
				throw new Error("Remote projects do not support external invocations");
			}
			if (history && !isDirectory(history.cwd)) {
				throw new Error("External session directory does not exist");
			}
			// 续接的外部会话记在原目录名下，放进副本里对方就找不到它了。
			if (history && request.isolated) throw new Error("A resumed external session cannot run in a working copy");
			const adapter = findExternalAgentAdapter(request.agentId);
			if (!adapter) throw new Error(`Unknown external agent: ${request.agentId}`);
			const newSession =
				request.newSession === true || request.delegation !== undefined || request.isolated === true;
			if (adapter.processForm === "interactive" && !newSession) {
				for (const [id, live] of open) {
					if (settled.has(id)) continue;
					if (!inUserLane(live.sessionId, live.data, request.sessionId, adapter.id)) continue;
					if (live.data.status === "running" || live.data.status === "queued") {
						return { invocationId: id };
					}
				}
			}
			const invocationId = deps.ids.next();
			let copy: WorkingCopy | null = null;
			if (request.isolated) {
				preparing.set(invocationId, request.sessionId);
				let wanted = false;
				try {
					copy = await openWorkingCopy(invocationId, cwd);
				} finally {
					wanted = preparing.delete(invocationId);
				}
				if (!wanted || closed) throw new Error("External invocation was cancelled before it started");
			}
			const startedAt = timestamp();
			const directory = deps.artifactDirectory(request.sessionId);
			mkdirSync(directory, { recursive: true });
			const outputPath = join(directory, `${invocationId}.pty`);
			const resumeId = newSession
				? null
				: (history?.externalSessionId ??
					request.externalSessionId ??
					latestExternalSessionId(request.sessionId, adapter.id));
			const head = !newSession && !resumeId ? pendingHead(request.sessionId, adapter.id) : null;
			const lock = resumeId
				? lockKey(adapter.id, resumeId)
				: head
					? (lockOf.get(head) ?? `pending\0${head}`)
					: `pending\0${invocationId}`;
			const shouldQueue =
				!newSession &&
				(Boolean(head) || Boolean(resumeId && (lockBusy(lock) || (queues.get(lock)?.length ?? 0) > 0)));
			const ordinal = ordinalFor(adapter.id, resumeId, head);
			const effectiveCwd = copy?.cwd ?? cwd;
			const base = {
				invocationId,
				agentId: adapter.id,
				agentLabel: adapter.label,
				prompt: request.prompt,
				cwd: effectiveCwd,
				outputPath,
				startedAt,
				externalSessionId: resumeId,
				ordinal,
				...(request.delegation ? { delegation: request.delegation } : {}),
				...(copy ? { workingCopyId: copy.id } : {}),
			};
			const data: ExternalInvocationEntryData = {
				...base,
				status: shouldQueue ? "queued" : "running",
				exitCode: null,
				failureReason: null,
				interruptReason: null,
				discardedBytes: 0,
				endedAt: null,
			};
			open.set(invocationId, { sessionId: request.sessionId, data });
			referencedPathsOf.set(invocationId, request.referencedPaths ?? []);
			if (request.cols !== undefined || request.rows !== undefined) {
				initialSizeOf.set(invocationId, { cols: request.cols, rows: request.rows });
			}
			deps.onStarted?.({
				sessionId: request.sessionId,
				invocationId,
				agentId: adapter.id,
				agentLabel: adapter.label,
				prompt: request.prompt,
				cwd: effectiveCwd,
				startedAt,
				...(history?.title ? { historyResumeTitle: history.title } : {}),
				...(request.delegation ? { delegation: request.delegation } : {}),
			});
			const initialEntry: ExternalInvocationEntry = {
				sessionId: request.sessionId,
				entryId: deps.ids.next(),
				customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
				timestamp: startedAt,
				data,
			};
			if (shouldQueue) {
				await appendForInvocation(invocationId, initialEntry);
				enqueue(lock, invocationId);
				emit({
					type: "queued",
					sessionId: request.sessionId,
					invocationId,
					agentId: adapter.id,
					prompt: request.prompt,
					ordinal,
					externalSessionId: resumeId,
				});
				return { invocationId };
			}
			lockOf.set(invocationId, lock);
			// 立即发起账本写入（本地 jsonl 同步落盘）与 PTY 启动并发：
			// 不等待 runtime metadata 异步持久化，消除外部 CLI 启动前的串行延迟。
			void recordForInvocation(invocationId, initialEntry);

			await launch(invocationId);
			return {
				invocationId,
				...(copy ? { workingCopy: { id: copy.id, cwd: copy.cwd } } : {}),
			};
		},
	};
}

function isDirectory(cwd: string): boolean {
	try {
		return statSync(cwd).isDirectory();
	} catch {
		return false;
	}
}
