import { pinnedSessionPathsAtom, sidebarSessionViewAtom } from "@shared/store/atoms";
import { sessionActivityAtom } from "@shared/store/session-activity-atoms";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { filterActiveSidebarSessions } from "../services/sidebar-session-scope";

interface SidebarScopedSessions<T> {
	sessions: T[];
	/** 这组会话正按「只看进行中」收窄，空列表的提示要说清是「没有进行中的」。 */
	activeOnly: boolean;
}

/**
 * 按侧栏「显示范围」收窄一组会话。`enabled` 为 false 时原样返回：
 * Claw、外部工具这类只读来源是用户专门去翻的，不按进行中过滤。
 */
export function useSidebarScopedSessions<T extends { path: string }>(
	sessions: T[],
	selectedPath: string,
	enabled = true,
): SidebarScopedSessions<T> {
	const { scope } = useAtomValue(sidebarSessionViewAtom);
	const activity = useAtomValue(sessionActivityAtom);
	const pinnedPaths = useAtomValue(pinnedSessionPathsAtom);
	const activeOnly = enabled && scope === "active";
	const scoped = useMemo(
		() => (activeOnly ? filterActiveSidebarSessions(sessions, activity, { selectedPath, pinnedPaths }) : sessions),
		[activeOnly, activity, pinnedPaths, selectedPath, sessions],
	);
	return { sessions: scoped, activeOnly };
}
