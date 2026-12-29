import { type OpenSessionResultDeps, openSessionResult } from "@domains/command-menu/lib/open-session-result";
import { findSidebarSessions } from "@domains/command-menu/lib/sidebar-sessions";
import { externalAgentLabel } from "@domains/conversation/components/external-invocation/external-agent-label";
import { launchExternalHistoryResumeTerminal } from "@domains/conversation/components/external-invocation/launch-history-resume-terminal";
import { pathBasename } from "@shared/lib/utils";
import {
	defaultConversationCwdAtom,
	defaultImConversationCwdAtom,
	projectsAtom,
	type SessionInfo,
	sessionDisplayLabel,
	sessionsMapAtom,
} from "@shared/store/atoms";
import type { ExternalHistoryResume } from "@shared/store/external-history-resume";
import { rememberExternalRecipient } from "@shared/store/external-recipient";
import { showToast } from "@shared/store/toast-atoms";
import { useNavigate } from "@tanstack/react-router";
import type {
	CompletedSessionRowView,
	CompletedSessionsPageViewLabels,
	CompletedSessionsPageViewProps,
	SessionOverviewFilterView,
} from "@vetta-org/theme-ui/project";
import { useStore } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveDesktopSessionOpenTarget } from "@/shared/session-access";
import {
	BUILTIN_AGENT_ID,
	type CompletedSession,
	completedAgentCounts,
	completedSessionResume,
} from "../services/completed-sessions";
import { formatSidebarRelativeTime } from "./external-session-caption";
import { useCompletedSessions } from "./useCompletedSessions";

const ALL_AGENTS = "all";
const PAGE_SIZE = 50;

/**
 * 会话总览「已完成」：按最近活动列出，可按 Agent 筛选，一次显示一页。
 * 点一行打开查看；「恢复」交给它归属的 Agent 接着做（见 completedSessionResume）。
 */
export function useCompletedSessionsModel(
	onOpenSession: OpenSessionResultDeps["onOpenSession"],
): Omit<CompletedSessionsPageViewProps, "tabs"> {
	const { t } = useTranslation("project");
	const { t: tChat } = useTranslation("chat");
	const { t: tCommon } = useTranslation("common");
	const navigate = useNavigate();
	const store = useStore();
	const { entries, loading } = useCompletedSessions();
	const [filter, setFilter] = useState(ALL_AGENTS);
	const [limit, setLimit] = useState(PAGE_SIZE);

	const agentLabel = useCallback(
		(agentId: string) =>
			agentId === BUILTIN_AGENT_ID ? tChat("externalInvocation.agent.penguin") : externalAgentLabel(agentId, tChat),
		[tChat],
	);

	const agentCounts = useMemo(() => completedAgentCounts(entries), [entries]);
	// 选中的 Agent 没有已完成的会话了就回到「全部」。
	const activeFilter = agentCounts.some(({ agentId }) => agentId === filter) ? filter : ALL_AGENTS;
	const filters = useMemo<SessionOverviewFilterView[]>(
		() =>
			agentCounts.length < 2
				? []
				: [
						{ key: ALL_AGENTS, label: t("sessionOverview.allSources"), count: entries.length },
						...agentCounts.map(({ agentId, count }) => ({ key: agentId, label: agentLabel(agentId), count })),
					],
		[agentCounts, agentLabel, entries.length, t],
	);
	const visible = useMemo(
		() => (activeFilter === ALL_AGENTS ? entries : entries.filter((entry) => entry.agentId === activeFilter)),
		[activeFilter, entries],
	);

	const rows = useMemo<CompletedSessionRowView[]>(() => {
		const now = Date.now();
		const unavailable = tCommon("commandMenu.sessionUnavailable");
		const chatLabel = t("filterTabs.conversation");
		return visible.slice(0, limit).map((entry) => {
			const disabled = openTarget(entry.session) === "unavailable";
			const source = entry.source.kind === "conversation" ? chatLabel : sourceName(entry);
			return {
				path: entry.session.path,
				title: sessionDisplayLabel(entry.session),
				agentLabel: agentLabel(entry.agentId),
				detail: disabled
					? unavailable
					: `${source} · ${formatSidebarRelativeTime(entry.session.modifiedAt, t, now)}`,
				disabled,
				resumable: completedSessionResume(entry) !== null,
			};
		});
	}, [agentLabel, limit, t, tCommon, visible]);

	const changeFilter = useCallback((key: string) => {
		setFilter(key);
		setLimit(PAGE_SIZE);
	}, []);
	const showMore = useCallback(() => setLimit((current) => current + PAGE_SIZE), []);

	const entryAt = useCallback((path: string) => visible.find((entry) => entry.session.path === path), [visible]);
	const openEntry = useCallback(
		(entry: CompletedSession) => {
			// 外部工具记录不属于哪个工作空间，直接进只读查看；Vetta 会话与 ⌘T、进行中同一套落点。
			if (entry.session.origin) {
				void navigate({ to: "/viewer/$path", params: { path: encodeURIComponent(entry.session.path) } });
				return;
			}
			const result = findSidebarSessions([entry.session.path], {
				sessionsByBucket: store.get(sessionsMapAtom),
				projects: store.get(projectsAtom),
				defaultConversationCwd: store.get(defaultConversationCwdAtom),
				imConversationCwd: store.get(defaultImConversationCwdAtom),
			}).get(entry.session.path);
			if (result) openSessionResult(result, { navigate, store, onOpenSession });
		},
		[navigate, onOpenSession, store],
	);
	const open = useCallback(
		(path: string) => {
			const entry = entryAt(path);
			if (entry) openEntry(entry);
		},
		[entryAt, openEntry],
	);
	const resume = useCallback(
		(path: string) => {
			const entry = entryAt(path);
			const how = entry ? completedSessionResume(entry) : null;
			if (!entry || !how) return;
			if (how.kind === "history") {
				const agent = agentLabel(entry.agentId);
				resumeInTerminal(how.record, agent, {
					directoryMissing: t("sessionOverview.completed.directoryMissing", { agent }),
					failed: tChat("externalInvocation.resume.terminalFailed", { agent }),
				});
				return;
			}
			// 「发给」跟着输入草稿走，已有会话的草稿 key 就是会话路径：打开后下一条消息交给这个 Agent。
			if (how.kind === "recipient") rememberExternalRecipient(entry.session.path, how.agentId);
			openEntry(entry);
		},
		[agentLabel, entryAt, openEntry, t, tChat],
	);

	const labels = useMemo<CompletedSessionsPageViewLabels>(
		() => ({
			title: t("sessionOverview.title"),
			subtitle: t("sessionOverview.completed.subtitle"),
			resume: t("sessionOverview.completed.resume"),
			resumeWith: (agent: string, title: string) => t("sessionOverview.completed.resumeWith", { agent, title }),
			showMore: t("sessionOverview.completed.showMore"),
			loading: t("sessionOverview.loading"),
			emptyTitle: t("sessionOverview.completed.emptyTitle"),
			emptyHint: t("sessionOverview.completed.emptyHint"),
		}),
		[t],
	);

	return {
		labels,
		filters,
		activeFilter,
		onFilterChange: changeFilter,
		rows,
		hasMore: visible.length > limit,
		onShowMore: showMore,
		loading,
		onOpenSession: open,
		onResumeSession: resume,
	};
}

function openTarget(session: SessionInfo) {
	return session.access ? resolveDesktopSessionOpenTarget(session.access) : "interactive";
}

/** 项目会话写项目名；外部工具记录写它跑在哪个目录。 */
function sourceName(entry: CompletedSession): string {
	if (entry.source.kind === "project") return entry.source.name?.trim() || pathBasename(entry.source.cwd);
	return pathBasename(entry.session.cwd);
}

/** 续跑要回到记录所在的目录：先确认目录还在，再新开会话在终端里续跑。 */
function resumeInTerminal(
	record: ExternalHistoryResume,
	agent: string,
	messages: { readonly directoryMissing: string; readonly failed: string },
): void {
	void Promise.resolve()
		.then(() => window.vetta.externalInvocations.recordedDirectoryExists(record.cwd))
		.then(
			(exists) => {
				if (exists) launchExternalHistoryResumeTerminal(record, agent);
				else showToast({ variant: "error", message: messages.directoryMissing });
			},
			() => showToast({ variant: "error", message: messages.failed }),
		);
}
