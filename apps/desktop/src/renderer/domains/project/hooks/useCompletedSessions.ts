import {
	archivedSessionPathsAtom,
	grokSessionImportEnabledAtom,
	grokSessionsDirectoryAtom,
	projectsAtom,
	sessionLoadingCwdsAtom,
	sessionsMapAtom,
} from "@shared/store/atoms";
import { sessionActivityAtom } from "@shared/store/session-activity-atoms";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useRef } from "react";
import {
	type CompletedSession,
	collectCompletedSessions,
	completedSessionSources,
} from "../services/completed-sessions";
import { activeSessionPaths } from "../services/session-overview";
import { useProjectActions } from "./useProjects";
import { useSessionExternalAgents } from "./useSessionExternalAgents";

export interface CompletedSessionsData {
	readonly entries: readonly CompletedSession[];
	/** 还有来源从没读到过，或各会话交给过哪个 Agent 还没读到。 */
	readonly loading: boolean;
}

/**
 * 「已完成」的会话：对话、各用户项目和外部工具记录里不在进行中的那些。
 * 侧栏只读展开过的项目，这里每个来源在本页补读一次，先画出页面再读；读失败不在 effect 里反复重试。
 */
export function useCompletedSessions(): CompletedSessionsData {
	const projects = useAtomValue(projectsAtom);
	const sessionsByBucket = useAtomValue(sessionsMapAtom);
	const loadingCwds = useAtomValue(sessionLoadingCwdsAtom);
	const activity = useAtomValue(sessionActivityAtom);
	const archivedPaths = useAtomValue(archivedSessionPathsAtom);
	const importEnabled = useAtomValue(grokSessionImportEnabledAtom);
	const externalDirectory = useAtomValue(grokSessionsDirectoryAtom);
	const { loadSessions } = useProjectActions();
	const sources = useMemo(
		() => completedSessionSources(projects, importEnabled ? externalDirectory : ""),
		[externalDirectory, importEnabled, projects],
	);

	const requestedRef = useRef(new Set<string>());
	useEffect(() => {
		for (const { cwd } of sources) {
			if (sessionsByBucket.has(cwd) || requestedRef.current.has(cwd)) continue;
			requestedRef.current.add(cwd);
			void loadSessions(cwd, true);
		}
	}, [loadSessions, sessionsByBucket, sources]);

	// 有会话进出「进行中」就重读归属。
	const activeKey = useMemo(() => activeSessionPaths(activity).join("\n"), [activity]);
	const externalAgents = useSessionExternalAgents(activeKey);
	const entries = useMemo(
		() =>
			externalAgents
				? collectCompletedSessions({ sources, sessionsByBucket, activity, archivedPaths, externalAgents })
				: [],
		[activity, archivedPaths, externalAgents, sessionsByBucket, sources],
	);
	// 已经读到过的来源刷新时不算「读取中」，否则列表每次刷新都闪一下提示。
	const loading =
		externalAgents === null ||
		sources.some(({ cwd }) => !sessionsByBucket.has(cwd) && (loadingCwds.has(cwd) || !requestedRef.current.has(cwd)));
	return { entries, loading };
}
