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

export interface SidebarSessionLiveness {
	readonly running: boolean;
	readonly waiting: boolean;
	readonly unread: boolean;
	readonly open: boolean;
	readonly pinned: boolean;
}

/**
 * 判定一条会话在侧栏里是否属于「进行中」（在干、等你处理、跑完未看、聊天里正打开着或已置顶）。
 * 「只看进行中」的分组拆分与行级「已完成」弱化样式共用同一口径，避免两处各写一套条件分叉。
 */
export function isSidebarSessionInProgress(liveness: SidebarSessionLiveness): boolean {
	return liveness.running || liveness.waiting || liveness.unread || liveness.open || liveness.pinned;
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
		const status = resolveSessionStatus(session.path, activity);
		const kept = isSidebarSessionInProgress({
			running: status === "running",
			waiting: status === "waiting",
			unread: status === "unread",
			open: session.path === openPath,
			pinned: pinnedPaths.has(session.path),
		});
		(kept ? active : completed).push(session);
	}
	return { active: completed.length === 0 ? sessions : active, completed };
}
