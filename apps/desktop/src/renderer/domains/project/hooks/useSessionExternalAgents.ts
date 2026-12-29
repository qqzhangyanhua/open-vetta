import { useEffect, useState } from "react";
import type { SessionExternalAgent } from "../services/completed-sessions";

/**
 * 按 Vetta 会话 id 查它最近一次外部调用交给了哪个 Agent；还没读到或 `enabled` 为 false 时为 null。
 * `refreshKey` 变了就重读：一轮刚跑完，归属可能换了 Agent。
 */
export function useSessionExternalAgents(
	refreshKey: string,
	enabled = true,
): ReadonlyMap<string, SessionExternalAgent> | null {
	const [agents, setAgents] = useState<ReadonlyMap<string, SessionExternalAgent> | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: refetch trigger, not a request input
	useEffect(() => {
		if (!enabled) return;
		const load = window.vetta?.externalInvocations?.sessionAgents;
		if (!load) {
			setAgents(new Map());
			return;
		}
		let cancelled = false;
		load().then(
			(rows) => {
				if (!cancelled) setAgents(new Map(rows.map(({ sessionId, ...agent }) => [sessionId, agent])));
			},
			(error: unknown) => {
				console.error("[session-overview] failed to read which agent each session last used", error);
				if (!cancelled) setAgents(new Map());
			},
		);
		return () => {
			cancelled = true;
		};
	}, [enabled, refreshKey]);
	return enabled ? agents : null;
}
