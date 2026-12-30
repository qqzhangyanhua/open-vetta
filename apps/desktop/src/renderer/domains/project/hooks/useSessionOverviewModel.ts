import { type OpenSessionResultDeps, openSessionResult } from "@domains/command-menu/lib/open-session-result";
import { formatProgramStatusLabel, useProgramStatusLabels } from "@shared/lib/program-status-presentation";
import { pathBasename } from "@shared/lib/utils";
import { sessionDisplayLabel } from "@shared/store/atoms";
import { sessionActivityAtom } from "@shared/store/session-activity-atoms";
import { useNavigate } from "@tanstack/react-router";
import type {
	SessionOverviewFilterView,
	SessionOverviewGroupView,
	SessionOverviewPageViewLabels,
	SessionOverviewPageViewProps,
} from "@vetta-org/theme-ui/project";
import { useAtomValue, useStore } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveDesktopSessionOpenTarget } from "@/shared/session-access";
import { activeSessionPaths, buildSessionOverview, type SessionOverviewGroup } from "../services/session-overview";
import { formatSidebarRelativeTime } from "./external-session-caption";
import { useSessionResultsByPath } from "./useSessionResultsByPath";

const ALL_SOURCES = "all";

/**
 * 会话总览页：进行中的会话（与 ⌘T「进行中」同一份状态）按来源分组，可按来源筛选，点一行打开。
 * 侧栏里有的会话直接出，其余的再去目录里查；没查到之前计为「还在读取」。
 */
export function useSessionOverviewModel(
	onOpenSession: OpenSessionResultDeps["onOpenSession"],
): Omit<SessionOverviewPageViewProps, "tabs"> {
	const { t } = useTranslation("project");
	const { t: tCommon } = useTranslation("common");
	const programStatusLabels = useProgramStatusLabels();
	const navigate = useNavigate();
	const store = useStore();
	const activity = useAtomValue(sessionActivityAtom);
	// 状态集合每次变化都是新对象；成员不变就不重新取元数据。
	const pathsKey = useMemo(() => activeSessionPaths(activity).join("\n"), [activity]);
	const paths = useMemo(() => (pathsKey ? pathsKey.split("\n") : []), [pathsKey]);
	const { results, pendingPaths } = useSessionResultsByPath(paths, true);
	const overview = useMemo(() => buildSessionOverview(paths, results, activity), [paths, results, activity]);
	const [filter, setFilter] = useState(ALL_SOURCES);

	const groups = useMemo<SessionOverviewGroupView[]>(() => {
		const now = Date.now();
		const statusLabels = {
			running: tCommon("commandMenu.sessionStatus.running"),
			waiting: tCommon("commandMenu.sessionStatus.waiting"),
			unread: tCommon("commandMenu.sessionStatus.unread"),
		};
		const unavailable = tCommon("commandMenu.sessionUnavailable");
		return overview.groups.map((group) => ({
			key: group.key,
			label: groupLabel(group, tCommon(`commandMenu.sessionTypes.${group.sourceKind}`)),
			rows: group.entries.map(({ result, status }) => {
				const disabled = resolveDesktopSessionOpenTarget(result.session.access) === "unavailable";
				const facet = activity.programStatuses?.get(result.session.path);
				const useFacet =
					facet !== undefined && ((status === "waiting" && facet.state === "blocked") || status === "running");
				const statusLabel = useFacet ? formatProgramStatusLabel(facet, programStatusLabels) : statusLabels[status];
				const detail = disabled
					? unavailable
					: useFacet && facet.message
						? facet.message
						: formatSidebarRelativeTime(result.session.modifiedAt, t, now);
				return {
					path: result.session.path,
					title: sessionDisplayLabel(result.session),
					status,
					statusLabel,
					detail,
					disabled,
				};
			}),
		}));
	}, [activity.programStatuses, overview, programStatusLabels, t, tCommon]);

	// 选中的来源没有进行中的会话了就回到「全部」。
	const activeFilter = groups.some((group) => group.key === filter) ? filter : ALL_SOURCES;
	const filters = useMemo<SessionOverviewFilterView[]>(
		() =>
			groups.length < 2
				? []
				: [
						{ key: ALL_SOURCES, label: t("sessionOverview.allSources"), count: overview.counts.active },
						...groups.map((group) => ({ key: group.key, label: group.label, count: group.rows.length })),
					],
		[groups, overview.counts.active, t],
	);
	const visibleGroups = useMemo(
		() => (activeFilter === ALL_SOURCES ? groups : groups.filter((group) => group.key === activeFilter)),
		[activeFilter, groups],
	);

	const labels = useMemo<SessionOverviewPageViewLabels>(
		() => ({
			title: t("sessionOverview.title"),
			subtitle: t("sessionOverview.subtitle"),
			active: t("sessionOverview.stats.active"),
			running: t("sessionOverview.stats.running"),
			waiting: t("sessionOverview.stats.waiting"),
			loading: t("sessionOverview.loading"),
			loadingMore: (count: number) => t("sessionOverview.loadingMore", { count }),
			emptyTitle: t("sessionOverview.emptyTitle"),
			emptyHint: t("sessionOverview.emptyHint"),
		}),
		[t],
	);

	const openSession = useCallback(
		(path: string) => {
			const result = results.get(path);
			if (result) openSessionResult(result, { navigate, store, onOpenSession });
		},
		[navigate, onOpenSession, results, store],
	);

	return {
		labels,
		counts: overview.counts,
		filters,
		activeFilter,
		onFilterChange: setFilter,
		groups: visibleGroups,
		pendingCount: pendingPaths?.length ?? 0,
		onOpenSession: openSession,
	};
}

/** 与 ⌘T 面板的来源角标同一套命名：项目和批量任务用自己的名字，其余用会话类型。 */
function groupLabel(group: SessionOverviewGroup, typeLabel: string): string {
	if (group.sourceKind === "project" || group.sourceKind === "batch") {
		return group.sourceName?.trim() || pathBasename(group.sourceCwd);
	}
	return typeLabel;
}
