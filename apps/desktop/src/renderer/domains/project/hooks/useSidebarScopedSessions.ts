import { activeSessionPathAtom, pinnedSessionPathsAtom, sidebarSessionViewAtom } from "@shared/store/atoms";
import { sessionActivityAtom } from "@shared/store/session-activity-atoms";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { partitionActiveSidebarSessions } from "../services/sidebar-session-scope";

interface SidebarScopedSessions<T> {
	/** 列在分组里的会话。 */
	sessions: T[];
	/** 「只看进行中」时收进分组底部「已完成」的会话；显示全部会话时为空。 */
	completed: T[];
}

const NONE: never[] = [];

/**
 * 按侧栏「显示范围」把一组会话分成列出的与收进「已完成」的。`enabled` 为 false 时全部列出：
 * Claw、外部工具这类只读来源是用户专门去翻的，不按进行中收。
 */
export function useSidebarScopedSessions<T extends { path: string }>(
	sessions: T[],
	enabled = true,
): SidebarScopedSessions<T> {
	const { scope } = useAtomValue(sidebarSessionViewAtom);
	const activity = useAtomValue(sessionActivityAtom);
	const pinnedPaths = useAtomValue(pinnedSessionPathsAtom);
	const openPath = useAtomValue(activeSessionPathAtom) ?? "";
	const activeOnly = enabled && scope === "active";
	return useMemo(() => {
		if (!activeOnly) return { sessions, completed: NONE };
		const { active, completed } = partitionActiveSidebarSessions(sessions, activity, { openPath, pinnedPaths });
		return { sessions: active, completed };
	}, [activeOnly, activity, openPath, pinnedPaths, sessions]);
}
