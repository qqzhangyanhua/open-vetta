import type { Project, SessionInfo } from "@shared/store/atoms";
import { type ExternalHistoryResume, historyResumeFromSession } from "@shared/store/external-history-resume";
import { resolveSessionStatus, type SessionActivity } from "@shared/store/session-activity-atoms";
import { resolveDesktopSessionOpenTarget } from "@/shared/session-access";

/** 内置 Agent：没交给外部 Agent 做过的 Vetta 会话都归它。与「发给」里的默认接收方同一个 id。 */
export const BUILTIN_AGENT_ID = "penguin";

export interface CompletedSessionSource {
	/** sessionsMap 里的分桶 key。 */
	readonly cwd: string;
	readonly kind: "conversation" | "project" | "external";
	readonly name?: string;
}

export interface SessionExternalAgent {
	readonly agentId: string;
	/** 该 Agent 在这个会话里最近记下的外部会话 id；没记下就续接不了。 */
	readonly externalSessionId: string | null;
}

export interface CompletedSession {
	readonly session: SessionInfo;
	readonly source: CompletedSessionSource;
	/** 外部工具记录归它的工具；Vetta 会话归最近一次外部调用的 Agent，没调用过就归内置 Agent。 */
	readonly agentId: string;
	/** 接着做时续接的外部会话；外部工具记录就是它自己。 */
	readonly externalSessionId: string | null;
}

/** 能不能接着做、交给谁，只看会话本身和它的归属，与它列在哪个来源下无关。 */
export type CompletedSessionAgent = Pick<CompletedSession, "session" | "agentId" | "externalSessionId">;

export interface CompletedSessionsInput {
	readonly sources: readonly CompletedSessionSource[];
	readonly sessionsByBucket: ReadonlyMap<string, readonly SessionInfo[]>;
	readonly activity: SessionActivity;
	readonly archivedPaths: ReadonlyMap<string, number>;
	/** 按 Vetta 会话 id 查最近一次外部调用。 */
	readonly externalAgents: ReadonlyMap<string, SessionExternalAgent>;
}

/**
 * 怎么接着做：外部工具记录在新会话的终端里续跑；交给过外部 Agent 的会话打开后「发给」切到它，
 * 下一条消息续接那个外部会话；其余直接打开接着聊。
 */
export type CompletedSessionResume =
	| { readonly kind: "chat" }
	| { readonly kind: "recipient"; readonly agentId: string }
	| { readonly kind: "history"; readonly record: ExternalHistoryResume };

/** 「对话」、各用户项目，开了外部工具导入时再加外部工具记录。批量任务有自己的页面，不在这里。 */
export function completedSessionSources(
	projects: readonly Project[],
	externalDirectory: string,
): CompletedSessionSource[] {
	const sources = projects
		.filter((project) => project.type !== "batch")
		.map<CompletedSessionSource>((project) =>
			project.isDefault
				? { cwd: project.cwd, kind: "conversation" }
				: { cwd: project.cwd, kind: "project", name: project.name },
		);
	return externalDirectory ? [...sources, { cwd: externalDirectory, kind: "external" }] : sources;
}

/**
 * 已完成：不在干、不等你处理、也不是跑完未看（与「进行中」互补），且没有归档。最近活动的在前。
 * 已经列出的 Vetta 会话正续接着的外部工具记录不再单列，免得同一件事出现两次。
 */
export function collectCompletedSessions(input: CompletedSessionsInput): CompletedSession[] {
	const seen = new Set<string>();
	const vetta: CompletedSession[] = [];
	const external: CompletedSession[] = [];
	for (const source of input.sources) {
		for (const session of input.sessionsByBucket.get(source.cwd) ?? []) {
			if (seen.has(session.path) || !isCompleted(session.path, input)) continue;
			seen.add(session.path);
			(session.origin ? external : vetta).push({ session, source, ...sessionAgent(session, input.externalAgents) });
		}
	}
	const continued = new Set(vetta.map((entry) => entry.externalSessionId));
	return [...vetta, ...external.filter((entry) => !continued.has(entry.session.id))].sort(
		(a, b) => b.session.modifiedAt - a.session.modifiedAt,
	);
}

/** 出现过的 Agent 和各自的会话数，多的在前。 */
export function completedAgentCounts(entries: readonly CompletedSession[]): { agentId: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const { agentId } of entries) counts.set(agentId, (counts.get(agentId) ?? 0) + 1);
	return [...counts]
		.map(([agentId, count]) => ({ agentId, count }))
		.sort((a, b) => b.count - a.count || a.agentId.localeCompare(b.agentId));
}

/** 这条会话归哪个 Agent、接着做时续接哪个外部会话（见 CompletedSession 的同名字段）。 */
export function sessionAgent(
	session: SessionInfo,
	externalAgents: ReadonlyMap<string, SessionExternalAgent>,
): Pick<CompletedSession, "agentId" | "externalSessionId"> {
	if (session.origin) return { agentId: session.origin.tool, externalSessionId: session.id };
	const agent = externalAgents.get(session.id);
	return { agentId: agent?.agentId ?? BUILTIN_AGENT_ID, externalSessionId: agent?.externalSessionId ?? null };
}

/** 接不上（只读会话、不支持续接的 Agent、没记下外部会话）时为 null，只能打开查看。 */
export function completedSessionResume(entry: CompletedSessionAgent): CompletedSessionResume | null {
	if (entry.session.origin) {
		const record = historyResumeFromSession(entry.session);
		return record ? { kind: "history", record } : null;
	}
	// 侧栏里乐观插入的条目可能还没解析访问能力，它在侧栏里就能打开，这里同样按可续接处理。
	if (entry.session.access && resolveDesktopSessionOpenTarget(entry.session.access) !== "interactive") return null;
	if (entry.agentId === BUILTIN_AGENT_ID) return { kind: "chat" };
	return entry.externalSessionId ? { kind: "recipient", agentId: entry.agentId } : null;
}

function isCompleted(path: string, input: CompletedSessionsInput): boolean {
	return !input.archivedPaths.has(path) && resolveSessionStatus(path, input.activity) === undefined;
}
