import {
	createProgramStatusOscScanner,
	PROGRAM_STATUS_QUERY_REPLY,
	type ProgramStatusFacet,
	ProgramStatusRecordSet,
	programStatusFacetFromRecord,
	programStatusFacetsEqual,
	selectEffectiveProgramStatusRecord,
} from "../../shared/program-status/index.js";
import type {
	ExternalInvocationEvent,
	ExternalInvocationProgramStatusSnapshot,
	ExternalInvocationServiceDeps,
} from "./types.js";

export interface ProgramStatusInvocationMeta {
	readonly sessionId: string;
	readonly agentId: string;
	readonly agentLabel: string;
	readonly cwd: string;
}

export interface ProgramStatusTracker {
	subscribe(listener: (statuses: readonly ExternalInvocationProgramStatusSnapshot[]) => void): () => void;
	replaySession(sessionId: string, listener: (event: ExternalInvocationEvent) => void): void;
	createChunkScanner(
		invocationId: string,
		meta: ProgramStatusInvocationMeta,
		writeReply: (reply: string) => void,
	): (chunk: string) => void;
	clear(
		invocationId: string,
		meta: ProgramStatusInvocationMeta,
		options?: { readonly broadcast?: boolean; readonly notifyCallback?: boolean },
	): boolean;
	has(invocationId: string): boolean;
	notify(): void;
	clearAll(): void;
}

/** 追踪外部调用终端流中的 OSC 7501 程序状态并向订阅者广播变更。 */
export function createProgramStatusTracker(deps: {
	clock: { now(): number };
	emit(event: ExternalInvocationEvent): void;
	onProgramStatus?: ExternalInvocationServiceDeps["onProgramStatus"];
}): ProgramStatusTracker {
	const statuses = new Map<string, ExternalInvocationProgramStatusSnapshot>();
	const listeners = new Set<(statuses: readonly ExternalInvocationProgramStatusSnapshot[]) => void>();

	function list(): readonly ExternalInvocationProgramStatusSnapshot[] {
		return [...statuses.values()];
	}

	function notify(): void {
		const snapshot = list();
		for (const listener of listeners) listener(snapshot);
	}

	function setStatus(
		invocationId: string,
		meta: ProgramStatusInvocationMeta,
		nextFacet: ProgramStatusFacet | null,
		options?: { readonly broadcast?: boolean; readonly notifyCallback?: boolean },
	): boolean {
		const previous = statuses.get(invocationId)?.facet ?? null;
		if (programStatusFacetsEqual(previous, nextFacet)) return false;
		if (nextFacet === null) {
			statuses.delete(invocationId);
		} else {
			statuses.set(invocationId, {
				sessionId: meta.sessionId,
				invocationId,
				agentId: meta.agentId,
				facet: nextFacet,
			});
		}
		deps.emit({
			type: "program-status",
			sessionId: meta.sessionId,
			invocationId,
			agentId: meta.agentId,
			facet: nextFacet,
		});
		if (options?.broadcast !== false) notify();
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

	return {
		subscribe(listener) {
			listeners.add(listener);
			listener(list());
			return () => listeners.delete(listener);
		},

		replaySession(sessionId, listener) {
			for (const snapshot of statuses.values()) {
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
		},

		createChunkScanner(invocationId, meta, writeReply) {
			const scan = createProgramStatusOscScanner();
			const records = new ProgramStatusRecordSet();
			return (chunk) => {
				let recordsChanged = false;
				for (const streamEvent of scan(chunk)) {
					if (streamEvent.type === "query") {
						// 在渲染端 xterm 收到 DA1 哨兵之前立刻通过 PTY 应答 OSC 7501 探针。
						try {
							writeReply(PROGRAM_STATUS_QUERY_REPLY);
						} catch {
							// 进程正在退出时忽略写回失败。
						}
						continue;
					}
					if (streamEvent.type === "report") {
						recordsChanged = records.apply(streamEvent.report) || recordsChanged;
					} else if (streamEvent.type === "prompt-start") {
						recordsChanged = records.endProgram() || recordsChanged;
					} else if (streamEvent.type === "full-reset") {
						recordsChanged = records.reset() || recordsChanged;
					}
				}
				if (recordsChanged) {
					const effective = selectEffectiveProgramStatusRecord(records);
					const nextFacet = effective ? programStatusFacetFromRecord(effective, deps.clock.now()) : null;
					setStatus(invocationId, meta, nextFacet);
				}
			};
		},

		clear(invocationId, meta, options) {
			return setStatus(invocationId, meta, null, options);
		},

		has(invocationId) {
			return statuses.has(invocationId);
		},

		notify,

		clearAll() {
			const hadStatuses = statuses.size > 0;
			statuses.clear();
			if (hadStatuses) notify();
		},
	};
}
