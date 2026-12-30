import { atom, getDefaultStore } from "jotai";
import { externalInvocationRunningSessionIdsAtom } from "./running-sessions-atoms";

export interface SessionExternalAgentRecord {
	readonly agentId: string;
	readonly externalSessionId: string | null;
}

type JotaiStore = ReturnType<typeof getDefaultStore>;
type SessionAgentsLoader = () => Promise<
	readonly { readonly sessionId: string; readonly agentId: string; readonly externalSessionId: string | null }[]
>;

const EMPTY_AGENTS: ReadonlyMap<string, SessionExternalAgentRecord> = new Map();

const loadedSessionExternalAgentsAtom = atom<ReadonlyMap<string, SessionExternalAgentRecord> | null>(null);
const optimisticSessionExternalAgentsAtom = atom<ReadonlyMap<string, SessionExternalAgentRecord>>(EMPTY_AGENTS);
const externalInvocationAgentsVersionAtom = atom(0);

/**
 * 按 Vetta 会话 id 索引的外部 Agent 归属快照（最近一次外部调用交给了哪个 Agent）。
 * 初始且无乐观记录时为 null，便于「已完成」总览区分首次加载中；侧栏、折叠与总览共用这一份数据源。
 */
export const sessionExternalAgentsAtom = atom<ReadonlyMap<string, SessionExternalAgentRecord> | null>((get) => {
	const loaded = get(loadedSessionExternalAgentsAtom);
	const optimistic = get(optimisticSessionExternalAgentsAtom);
	if (optimistic.size === 0) return loaded;
	if (loaded === null) return optimistic;
	const merged = new Map<string, SessionExternalAgentRecord>(loaded);
	for (const [sessionId, record] of optimistic) {
		const persisted = merged.get(sessionId);
		if (!persisted || persisted.agentId !== record.agentId) {
			merged.set(sessionId, record);
		}
	}
	return merged;
});

/** 外部调用运行集合或显式版本号变化时推进，统一驱动所有侧栏与总览的去重刷新。 */
export const externalInvocationAgentsRefreshKeyAtom = atom<string>((get) => {
	const version = get(externalInvocationAgentsVersionAtom);
	const running = get(externalInvocationRunningSessionIdsAtom);
	if (running.size === 0) return `${version}:`;
	return `${version}:${[...running].sort().join("\n")}`;
});

function sameSessionExternalAgents(
	left: ReadonlyMap<string, SessionExternalAgentRecord> | null,
	right: ReadonlyMap<string, SessionExternalAgentRecord>,
): boolean {
	if (left === null || left.size !== right.size) return false;
	for (const [sessionId, entry] of left) {
		const other = right.get(sessionId);
		if (!other || other.agentId !== entry.agentId || other.externalSessionId !== entry.externalSessionId) {
			return false;
		}
	}
	return true;
}

/** 外部 Agent 刚发起时立刻记下归属，让侧栏首帧就能显示对应品牌图标而不必等待台账回读。 */
export function recordOptimisticSessionExternalAgent(
	sessionId: string,
	agentId: string,
	externalSessionId: string | null = null,
	store: JotaiStore = getDefaultStore(),
): void {
	if (!sessionId || !agentId) return;
	store.set(optimisticSessionExternalAgentsAtom, (prev) => {
		const existing = prev.get(sessionId);
		if (existing && existing.agentId === agentId && existing.externalSessionId === externalSessionId) {
			return prev;
		}
		const next = new Map(prev);
		next.set(sessionId, { agentId, externalSessionId });
		return next;
	});
}

/** 外部调用结束/落盘后推进版本号，触发按 store 去重的台账刷新。 */
export function bumpExternalInvocationAgentsVersion(store: JotaiStore = getDefaultStore()): void {
	store.set(externalInvocationAgentsVersionAtom, (current) => current + 1);
}

interface StoreFetchState {
	loader: SessionAgentsLoader | null;
	lastKey: string | null;
	inFlightKey: string | null;
}

const fetchStateByStore = new WeakMap<JotaiStore, StoreFetchState>();

function storeFetchState(store: JotaiStore): StoreFetchState {
	let state = fetchStateByStore.get(store);
	if (!state) {
		state = { loader: null, lastKey: null, inFlightKey: null };
		fetchStateByStore.set(store, state);
	}
	return state;
}

/**
 * 按 store + refreshKey 去重拉取外部 Agent 归属快照。
 * 多个侧栏项目组与总览同帧挂载只发一次 IPC；测试替换 `window.vetta.externalInvocations.sessionAgents`
 * 时因 loader 引用变化自动失效重拉。
 */
export function ensureSessionExternalAgentsLoaded(store: JotaiStore, refreshKey: string): void {
	const load = window.vetta?.externalInvocations?.sessionAgents;
	const state = storeFetchState(store);
	if (!load) {
		state.loader = null;
		state.lastKey = refreshKey;
		state.inFlightKey = null;
		if (store.get(loadedSessionExternalAgentsAtom) === null) {
			store.set(loadedSessionExternalAgentsAtom, EMPTY_AGENTS);
		}
		return;
	}
	if (state.loader !== load) {
		state.loader = load;
		state.lastKey = null;
		state.inFlightKey = null;
	}
	if (state.lastKey === refreshKey || state.inFlightKey === refreshKey) return;
	state.inFlightKey = refreshKey;
	void load().then(
		(rows) => {
			if (state.loader !== load) return;
			if (state.inFlightKey === refreshKey) state.inFlightKey = null;
			state.lastKey = refreshKey;
			const next = new Map<string, SessionExternalAgentRecord>(
				rows.map(({ sessionId, agentId, externalSessionId }) => [sessionId, { agentId, externalSessionId }]),
			);
			const current = store.get(loadedSessionExternalAgentsAtom);
			if (!sameSessionExternalAgents(current, next)) {
				store.set(loadedSessionExternalAgentsAtom, next);
			}
			const optimistic = store.get(optimisticSessionExternalAgentsAtom);
			if (optimistic.size > 0) {
				let changed = false;
				const remaining = new Map(optimistic);
				for (const [sessionId, entry] of optimistic) {
					if (next.get(sessionId)?.agentId === entry.agentId) {
						remaining.delete(sessionId);
						changed = true;
					}
				}
				if (changed) {
					store.set(optimisticSessionExternalAgentsAtom, remaining.size === 0 ? EMPTY_AGENTS : remaining);
				}
			}
		},
		(error: unknown) => {
			if (state.loader !== load) return;
			if (state.inFlightKey === refreshKey) state.inFlightKey = null;
			state.lastKey = refreshKey;
			console.error("[session-agents] failed to read which agent each session last used", error);
			if (store.get(loadedSessionExternalAgentsAtom) === null) {
				store.set(loadedSessionExternalAgentsAtom, EMPTY_AGENTS);
			}
		},
	);
}
