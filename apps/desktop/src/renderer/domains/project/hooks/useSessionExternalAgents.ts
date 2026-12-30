import {
	ensureSessionExternalAgentsLoaded,
	externalInvocationAgentsRefreshKeyAtom,
	sessionExternalAgentsAtom,
} from "@shared/store/atoms";
import { useAtomValue, useStore } from "jotai";
import { useEffect } from "react";
import type { SessionExternalAgent } from "../services/completed-sessions";

/**
 * 按 Vetta 会话 id 查它最近一次外部调用交给了哪个 Agent；还没读到或 `enabled` 为 false 时为 null。
 * 所有侧栏分组、已完成折叠与会话总览共用同一个 Jotai atom 与按 store 去重拉取，避免重复 IPC。
 */
export function useSessionExternalAgents(
	_refreshKey?: string,
	enabled = true,
): ReadonlyMap<string, SessionExternalAgent> | null {
	const store = useStore();
	const refreshKey = useAtomValue(externalInvocationAgentsRefreshKeyAtom);
	const agents = useAtomValue(sessionExternalAgentsAtom);
	useEffect(() => {
		if (!enabled) return;
		ensureSessionExternalAgentsLoaded(store, refreshKey);
	}, [enabled, refreshKey, store]);
	return enabled ? agents : null;
}
