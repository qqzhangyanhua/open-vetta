import { resolveSessionStatus, type SessionActivity } from "@shared/store/session-activity-atoms";

interface ActiveSidebarSessionsKeep {
	/** 聊天里正打开着的会话路径（只读查看不算）；没有时为空串。 */
	openPath: string;
	/** 置顶会话：路径 → 置顶时间。 */
	pinnedPaths: ReadonlyMap<string, number>;
}

export interface PartitionedSidebarSessions<T> {
	/** 留在分组里的会话。 */
	active: T[];
	/** 收进分组底部「已完成」的会话。 */
	completed: T[];
}

/**
 * 「只看进行中」时把一组会话分成两份：在干、等你处理、跑完未看的（与 ⌘T、会话总览同一口径），
 * 另加聊天里正打开着的那条与置顶的，留在分组里——前者不能一跑完就挪走，后者是用户明确要常驻的；
 * 其余收进「已完成」。只读查看不算打开：从「已完成」点开看的会话留在原处，「恢复」还在手边。
 * 一条都没收走时 active 原样返回同一个数组，下游按引用比较的 memo 不会白算。
 */
export function partitionActiveSidebarSessions<T extends { path: string }>(
	sessions: T[],
	activity: SessionActivity,
	{ openPath, pinnedPaths }: ActiveSidebarSessionsKeep,
): PartitionedSidebarSessions<T> {
	const active: T[] = [];
	const completed: T[] = [];
	for (const session of sessions) {
		const kept =
			session.path === openPath ||
			pinnedPaths.has(session.path) ||
			resolveSessionStatus(session.path, activity) !== undefined;
		(kept ? active : completed).push(session);
	}
	return { active: completed.length === 0 ? sessions : active, completed };
}
