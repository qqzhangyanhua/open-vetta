import { sessionDisplayLabel, sidebarCompletedOpenAtom } from "@shared/store/atoms";
import { sessionActivityAtom } from "@shared/store/session-activity-atoms";
import { useAtom, useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { completedSessionResume, sessionAgent } from "../services/completed-sessions";
import { activeSessionPaths } from "../services/session-overview";
import type { SidebarConversationInfo } from "../services/sidebar-conversation-projection";
import { useCompletedSessionResume } from "./useCompletedSessionResume";
import { useSessionExternalAgents } from "./useSessionExternalAgents";

export interface SidebarCompletedFold {
	readonly open: boolean;
	readonly setOpen: (open: boolean) => void;
	/** 「恢复」按钮上的字。 */
	readonly resumeLabel: string;
	/** 能恢复的会话：路径 → 交给谁接着做哪条；不在里面的行不给「恢复」。 */
	readonly resumeDescriptions: ReadonlyMap<string, string>;
	/** 交给会话归属的 Agent 接着做；`open` 是这一组打开会话的方式。 */
	readonly resume: (session: SidebarConversationInfo, open: () => void) => void;
}

/**
 * 侧栏分组底部「已完成」：展开与否按分组记住，每次启动都收起；每条能不能恢复、交给谁，
 * 与会话总览「已完成」同一套规则。正在看的会话在折叠里时展开一次让它露出来，之后用户收起就不再强开。
 */
export function useSidebarCompletedFold(
	groupKey: string,
	sessions: readonly SidebarConversationInfo[],
	selectedPath: string,
): SidebarCompletedFold {
	const { t } = useTranslation("project");
	const [openGroups, setOpenGroups] = useAtom(sidebarCompletedOpenAtom);
	const open = openGroups.has(groupKey);
	const setOpen = useCallback(
		(next: boolean) => setOpenGroups((current) => withGroupOpen(current, groupKey, next)),
		[groupKey, setOpenGroups],
	);

	const revealedPathRef = useRef("");
	useEffect(() => {
		if (!selectedPath || revealedPathRef.current === selectedPath) return;
		if (!sessions.some((session) => session.path === selectedPath)) return;
		revealedPathRef.current = selectedPath;
		setOpen(true);
	}, [selectedPath, sessions, setOpen]);

	// 收起时用不着归属；展开后有会话进出「进行中」就重读，一轮刚跑完可能换了 Agent。
	const activity = useAtomValue(sessionActivityAtom);
	const refreshKey = useMemo(() => activeSessionPaths(activity).join("\n"), [activity]);
	const externalAgents = useSessionExternalAgents(refreshKey, open);
	const { agentLabel, resume: resumeWithAgent } = useCompletedSessionResume();
	const resumeDescriptions = useMemo(() => {
		const descriptions = new Map<string, string>();
		if (!externalAgents) return descriptions;
		for (const session of sessions) {
			const entry = { session, ...sessionAgent(session, externalAgents) };
			if (!completedSessionResume(entry)) continue;
			const agent = agentLabel(entry.agentId);
			descriptions.set(
				session.path,
				t("sidebar.completed.resumeWith", { agent, title: sessionDisplayLabel(session) }),
			);
		}
		return descriptions;
	}, [agentLabel, externalAgents, sessions, t]);

	// 每行都拿着 resume，归属换了也不该让整组行重渲染：点击时再读最新的。
	const externalAgentsRef = useRef(externalAgents);
	useEffect(() => {
		externalAgentsRef.current = externalAgents;
	}, [externalAgents]);
	const resume = useCallback(
		(session: SidebarConversationInfo, openSession: () => void) => {
			const agents = externalAgentsRef.current;
			if (agents) resumeWithAgent({ session, ...sessionAgent(session, agents) }, openSession);
		},
		[resumeWithAgent],
	);

	return { open, setOpen, resumeLabel: t("sidebar.completed.resume"), resumeDescriptions, resume };
}

function withGroupOpen(groups: ReadonlySet<string>, groupKey: string, open: boolean): ReadonlySet<string> {
	if (groups.has(groupKey) === open) return groups;
	const next = new Set(groups);
	if (open) next.add(groupKey);
	else next.delete(groupKey);
	return next;
}
