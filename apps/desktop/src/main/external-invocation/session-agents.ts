export interface ExternalInvocationSessionAgent {
	readonly sessionId: string;
	readonly agentId: string;
	/** 这个 Agent 在该会话里最近记下的外部会话 id；没记下（不支持续接、或没跑到那一步）为 null。 */
	readonly externalSessionId: string | null;
}

interface SessionAgentEntry {
	readonly sessionId: string;
	readonly data: {
		readonly agentId: string;
		readonly externalSessionId: string | null;
		readonly delegation?: { readonly toolCallId: string };
	};
}

/**
 * 每个 Vetta 会话最近一次外部调用交给了哪个 Agent。台账按写入先后追加，后写的覆盖先写的；
 * 外部会话 id 取同一 Agent 最近记下的那个，和接着发消息时续接的是同一个。
 * penguin 委派的调用（ADR-0199）自成一线，不改写所属会话的归属 Agent 与续接记录。
 */
export function latestExternalAgentBySession(
	entries: readonly SessionAgentEntry[],
): readonly ExternalInvocationSessionAgent[] {
	const latestAgent = new Map<string, string>();
	const recorded = new Map<string, string>();
	for (const { sessionId, data } of entries) {
		if (data.delegation) continue;
		latestAgent.set(sessionId, data.agentId);
		if (data.externalSessionId) recorded.set(recordKey(sessionId, data.agentId), data.externalSessionId);
	}
	return [...latestAgent].map(([sessionId, agentId]) => ({
		sessionId,
		agentId,
		externalSessionId: recorded.get(recordKey(sessionId, agentId)) ?? null,
	}));
}

function recordKey(sessionId: string, agentId: string): string {
	return `${sessionId}\0${agentId}`;
}
