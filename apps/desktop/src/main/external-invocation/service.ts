import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { EXTERNAL_INVOCATION_CUSTOM_TYPE } from "@vetta/runtime-core/conversation";
import type { WorkingCopy } from "@vetta/runtime-node/working-copy";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { externalWorkingCopyUnavailableMessage } from "../../shared/external-working-copy.js";
import { createInvocationEntryRecorder } from "./entry-recorder.js";
import { findExternalAgentAdapter } from "./grok-adapter.js";
import { rebuildExternalInvocationOrigins } from "./origins.js";
import { extractPlainExternalOutput } from "./output-capture.js";
import { createExternalInvocationOutputStore } from "./output-store.js";
import { createProgramStatusTracker } from "./program-status-tracker.js";
import { latestExternalAgentBySession } from "./session-agents.js";
import type {
	ExternalInvocationEntry,
	ExternalInvocationEntryData,
	ExternalInvocationEvent,
	ExternalInvocationLaunchEnvironment,
	ExternalInvocationProcess,
	ExternalInvocationService,
	ExternalInvocationServiceDeps,
} from "./types.js";
import { externalWorkingCopyId } from "./working-copy.js";

export type {
	ExternalInvocationDelegation,
	ExternalInvocationEntry,
	ExternalInvocationEntryData,
	ExternalInvocationEntryStore,
	ExternalInvocationEvent,
	ExternalInvocationLaunchEnvironment,
	ExternalInvocationProcess,
	ExternalInvocationProcesses,
	ExternalInvocationProgramStatusSnapshot,
	ExternalInvocationService,
	ExternalInvocationServiceDeps,
} from "./types.js";

const INTERRUPT_MESSAGE = {
	user: "已中断（你停止了它）",
	"app-exit": "已中断（应用退出）",
	cancelled: "已中断（已取消）",
} as const;

export function createExternalInvocationService(deps: ExternalInvocationServiceDeps): ExternalInvocationService {
	const listeners = new Map<string, Set<(event: ExternalInvocationEvent) => void>>();
	const processes = new Map<string, ExternalInvocationProcess>();
	const open = new Map<string, { sessionId: string; data: ExternalInvocationEntryData }>();
	const settled = new Set<string>();
	/** 正在开工作副本的调用，还没进 `open`；会话被删时从这里撤掉。 */
	const preparing = new Map<string, string>();
	let closed = false;
	const statusEvents = new Map<string, ExternalInvocationEvent>();
	const runningListeners = new Set<(sessionIds: readonly string[]) => void>();
	const queues = new Map<string, string[]>();
	const lockOf = new Map<string, string>();
	const referencedPathsOf = new Map<string, readonly string[]>();
	const initialSizeOf = new Map<string, { readonly cols?: number; readonly rows?: number }>();
	const sessionsRootOf = new Map<string, string | null>();

	const outputStore = createExternalInvocationOutputStore({
		artifactDirectory: deps.artifactDirectory,
		outputLimitBytes: deps.outputLimitBytes,
		outputFlushDebounceMs: deps.outputFlushDebounceMs,
	});
	const recorder = createInvocationEntryRecorder({
		entries: deps.entries,
		onEntryWriteFailed: deps.onEntryWriteFailed,
	});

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

	const programStatus = createProgramStatusTracker({
		clock: deps.clock,
		emit,
		onProgramStatus: deps.onProgramStatus,
	});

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

	function timestamp(): string {
		return new Date(deps.clock.now()).toISOString();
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

	async function launch(invocationId: string): Promise<void> {
		const current = open.get(invocationId);
		if (!current || launchCancelled(invocationId)) return;
		const adapter = findExternalAgentAdapter(current.data.agentId);
		if (!adapter) return;
		let data = current.data;
		if (data.status === "queued") {
			data = { ...data, status: "running" };
			open.set(invocationId, { sessionId: current.sessionId, data });
			void recorder.recordForInvocation(invocationId, {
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
			await recorder.recordForInvocation(invocationId, {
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
		const activeOutput = outputStore.beginCapture({
			sessionId: current.sessionId,
			invocationId,
			outputPath: data.outputPath,
		});
		const statusMeta = {
			sessionId: current.sessionId,
			agentId: data.agentId,
			agentLabel: data.agentLabel ?? adapter.label,
			cwd: data.cwd,
		};
		const scanStatusChunk = programStatus.createChunkScanner(invocationId, statusMeta, (reply) =>
			process.write(reply),
		);
		process.onData((chunk) => {
			scanStatusChunk(chunk);
			activeOutput.push(chunk);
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
			programStatus.clear(invocationId, statusMeta);
			notifyRunning();
			const { discardedBytes } = activeOutput.finishOnExit();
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
				discardedBytes,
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
						discardedBytes,
					});
				} else {
					emit({
						type: "completed",
						sessionId: current.sessionId,
						invocationId,
						exitCode: 0,
						discardedBytes,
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
			void recorder
				.recordForInvocation(invocationId, {
					sessionId: current.sessionId,
					entryId: deps.ids.next(),
					customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
					timestamp: endedAt,
					data: finished,
				})
				.then(publishExit);
		});
	}

	return {
		subscribe(sessionId, listener, options) {
			const set = listeners.get(sessionId) ?? new Set();
			set.add(listener);
			listeners.set(sessionId, set);
			for (const status of statusEvents.values()) {
				if (status.sessionId === sessionId) listener(status);
			}
			programStatus.replaySession(sessionId, listener);
			if (options?.replayOutput !== false) {
				outputStore.replaySession(sessionId, listener);
			}
			return () => set.delete(listener);
		},
		subscribeRunning(listener) {
			runningListeners.add(listener);
			listener(runningSessionIds());
			return () => runningListeners.delete(listener);
		},
		subscribeProgramStatuses(listener) {
			return programStatus.subscribe(listener);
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
				for (const [lock, waiting] of queues) {
					queues.set(
						lock,
						waiting.filter((id) => id !== invocationId),
					);
				}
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
				void recorder.recordForInvocation(invocationId, {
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
			programStatus.clear(invocationId, {
				sessionId: current.sessionId,
				agentId: current.data.agentId,
				agentLabel: current.data.agentLabel ?? current.data.agentId,
				cwd: current.data.cwd,
			});
			outputStore.flushAndClose(invocationId);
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
			void recorder.recordForInvocation(invocationId, {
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
				const writing = outputStore.discardForSessionDeletion(id);
				if (writing) inFlightWrites.push(writing);
				const proc = processes.get(id);
				if (proc) {
					proc.kill();
					processes.delete(id);
				}
				const live = open.get(id);
				if (live && programStatus.has(id)) {
					programStatusChanged =
						programStatus.clear(
							id,
							{
								sessionId: live.sessionId,
								agentId: live.data.agentId,
								agentLabel: live.data.agentLabel ?? live.data.agentId,
								cwd: live.data.cwd,
							},
							{ broadcast: false },
						) || programStatusChanged;
				}
				open.delete(id);
				lockOf.delete(id);
				referencedPathsOf.delete(id);
				initialSizeOf.delete(id);
				recorder.forgetInvocation(id);
				outputStore.deleteSaved(id);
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
			if (programStatusChanged) programStatus.notify();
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
			programStatus.clearAll();
			outputStore.flushAllSync();
			notifyRunning();
		},
		async recover() {
			const latest = new Map<string, ExternalInvocationEntry>();
			for (const entry of deps.entries.list()) latest.set(entry.data.invocationId, entry);
			for (const entry of latest.values()) {
				if (entry.data.status !== "running" && entry.data.status !== "queued") continue;
				const endedAt = timestamp();
				const externalSessionId = locatedExternalSessionId(entry.data);
				await recorder.append({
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
			return outputStore.read(sessionId, invocationId);
		},
		readPlainOutput(sessionId, invocationId, options) {
			const parts = outputStore.read(sessionId, invocationId);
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
				await recorder.appendForInvocation(invocationId, initialEntry);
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
			void recorder.recordForInvocation(invocationId, initialEntry);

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
