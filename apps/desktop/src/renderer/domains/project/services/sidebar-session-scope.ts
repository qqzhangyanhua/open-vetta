import { resolveSessionStatus, type SessionActivity } from "@shared/store/session-activity-atoms";

interface ActiveSidebarSessionsKeep {
	/** 侧栏当前选中（正在看）的会话路径；没有选中时为空串。 */
	selectedPath: string;
	/** 置顶会话：路径 → 置顶时间。 */
	pinnedPaths: ReadonlyMap<string, number>;
}

/**
 * 「只看进行中」时侧栏留下的会话：在干、等你处理、跑完未看（与 ⌘T、会话总览同一口径），
 * 另留正在看的那条与置顶的——前者不能一跑完就从眼前消失，后者是用户明确要常驻的。
 * 一条都没滤掉时原样返回同一个数组，下游按引用比较的 memo 不会白算。
 */
export function filterActiveSidebarSessions<T extends { path: string }>(
	sessions: T[],
	activity: SessionActivity,
	{ selectedPath, pinnedPaths }: ActiveSidebarSessionsKeep,
): T[] {
	const kept = sessions.filter(
		(session) =>
			session.path === selectedPath ||
			pinnedPaths.has(session.path) ||
			resolveSessionStatus(session.path, activity) !== undefined,
	);
	return kept.length === sessions.length ? sessions : kept;
}
