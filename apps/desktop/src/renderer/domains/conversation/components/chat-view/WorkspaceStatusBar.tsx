import { useLocalAdvertisedUrls, useLocalProjectCwd } from "@domains/activity-panel/hooks/useLocalAdvertisedUrls";
import { useRemoteProjectHostId, useSshPortForwards } from "@domains/activity-panel/hooks/useSshPortForwards";
import { cn, pathBasename } from "@shared/lib/utils";
import {
	backgroundTasksBySessionAtom,
	contextUsageAtom,
	getBackgroundTasksForSession,
	getSubagentsForSession,
	getTodoItemsForSession,
	isCompactingAtom,
	isSubagentActive,
	todoItemsBySessionAtom,
	useSubagentsBySession,
} from "@shared/store/atoms";
import type { ActivityWorkspace } from "@shared/workspace/activity-workspace";
import { useAtomValue } from "jotai";
import { memo, useMemo, type JSX } from "react";
import { useTranslation } from "react-i18next";
import { useOpenActivityTab } from "../../hooks/useOpenActivityTab";
import { buildWorkspaceStatusBarSummary } from "./workspace-status-bar-model";

export interface WorkspaceStatusBarProps {
	readonly workspace: ActivityWorkspace;
	readonly surface: "conversation" | "external-terminal";
}

/**
 * 工作区底部轻量状态条（按需渲染：没有任何活跃信号时返回 null，占 0px）：
 * 汇总当前项目的活跃端口、运行中后台任务、待办进度与上下文占比，点击直达对应右侧活动面板页签。
 * 独立 memo + 独立订阅原子状态，避免流式更新导致外层 DefaultChatView / ActivityColumn 重渲染。
 */
export const WorkspaceStatusBar = memo(function WorkspaceStatusBar({
	workspace,
	surface,
}: WorkspaceStatusBarProps): JSX.Element | null {
	const { t } = useTranslation("chat");
	const openActivityTab = useOpenActivityTab(workspace.id);
	const localCwd = useLocalProjectCwd(workspace.cwd);
	const advertisedUrls = useLocalAdvertisedUrls(localCwd);
	const remoteHostId = useRemoteProjectHostId(workspace.cwd);
	const sshForwards = useSshPortForwards(remoteHostId && window.vetta?.ssh ? remoteHostId : null);

	const tasksMap = useAtomValue(backgroundTasksBySessionAtom);
	const subagentsMap = useSubagentsBySession(workspace.runtimeIds);
	const todoMap = useAtomValue(todoItemsBySessionAtom);
	const contextUsage = useAtomValue(contextUsageAtom);
	const isCompacting = useAtomValue(isCompactingAtom);

	const backgroundTasks = useMemo(
		() => workspace.runtimeIds.flatMap((runtimeId) => getBackgroundTasksForSession(tasksMap, runtimeId)),
		[tasksMap, workspace.runtimeIds],
	);
	const activeSubagentCount = useMemo(
		() =>
			workspace.runtimeIds
				.flatMap((runtimeId) => getSubagentsForSession(subagentsMap, runtimeId))
				.filter((agent) => isSubagentActive(agent.status)).length,
		[subagentsMap, workspace.runtimeIds],
	);
	const todoItems = useMemo(
		() => workspace.runtimeIds.flatMap((runtimeId) => getTodoItemsForSession(todoMap, runtimeId)),
		[todoMap, workspace.runtimeIds],
	);

	const summary = useMemo(
		() =>
			buildWorkspaceStatusBarSummary({
				surface,
				advertisedUrls,
				sshForwards,
				backgroundTasks,
				activeSubagentCount,
				todoItems,
				contextUsage,
				isCompacting,
			}),
		[activeSubagentCount, advertisedUrls, backgroundTasks, contextUsage, isCompacting, sshForwards, surface, todoItems],
	);

	if (!summary.hasAnySignal) return null;

	const projectName = workspace.cwd ? pathBasename(workspace.cwd) : null;
	const contextTitle = summary.context
		? summary.context.compacting
			? t("workspaceStatusBar.contextCompacting")
			: t("workspaceStatusBar.context", {
					percent: summary.context.percent < 10 ? summary.context.percent.toFixed(1) : Math.round(summary.context.percent),
					tokens: summary.context.tokensLabel ?? "",
					window: summary.context.windowLabel ?? "",
				})
		: undefined;

	return (
		<div
			role="status"
			aria-label={t("workspaceStatusBar.region")}
			data-workspace-status-bar="true"
			className="relative z-10 flex h-6 shrink-0 items-center justify-between gap-3 border-t border-border/50 bg-background/85 px-3 text-[11px] leading-none text-muted-foreground"
		>
			<div className="flex min-w-0 items-center gap-2">
				{projectName ? (
					<button
						type="button"
						title={workspace.cwd ?? undefined}
						onClick={() => openActivityTab("file")}
						className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
					>
						<span aria-hidden className="icon-[solar--folder-linear] h-3 w-3 shrink-0 opacity-75" />
						<span className="truncate">{projectName}</span>
					</button>
				) : null}
			</div>
			<div className="flex shrink-0 items-center gap-1.5 tabular-nums">
				{summary.portCount > 0 ? (
					<button
						type="button"
						data-status-item="ports"
						title={t("workspaceStatusBar.ports", { count: summary.portCount })}
						aria-label={t("workspaceStatusBar.ports", { count: summary.portCount })}
						onClick={() => openActivityTab("ports")}
						className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
					>
						<span aria-hidden className="icon-[solar--link-round-linear] h-3 w-3 shrink-0" />
						<span>{summary.portCount}</span>
					</button>
				) : null}
				{summary.runningTaskCount > 0 ? (
					<button
						type="button"
						data-status-item="background-tasks"
						title={t("workspaceStatusBar.backgroundTasks", { count: summary.runningTaskCount })}
						aria-label={t("workspaceStatusBar.backgroundTasks", { count: summary.runningTaskCount })}
						onClick={() => openActivityTab("background-tasks")}
						className="flex items-center gap-1 rounded px-1.5 py-0.5 text-emerald-600 transition-colors hover:bg-accent/60 dark:text-emerald-400"
					>
						<span aria-hidden className="icon-[solar--bolt-linear] h-3 w-3 shrink-0" />
						<span>{summary.runningTaskCount}</span>
					</button>
				) : null}
				{summary.todos ? (
					<button
						type="button"
						data-status-item="todos"
						title={t("workspaceStatusBar.todos", { done: summary.todos.done, total: summary.todos.total })}
						aria-label={t("workspaceStatusBar.todos", { done: summary.todos.done, total: summary.todos.total })}
						onClick={() => openActivityTab("todo")}
						className="flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
					>
						<span aria-hidden className="icon-[solar--checklist-minimalistic-linear] h-3 w-3 shrink-0" />
						<span>
							{summary.todos.done}/{summary.todos.total}
						</span>
					</button>
				) : null}
				{summary.context ? (
					<span
						data-status-item="context"
						title={contextTitle}
						className={cn(
							"flex items-center gap-1 px-1 py-0.5",
							summary.context.critical ? "font-medium text-destructive" : "text-muted-foreground",
						)}
					>
						<span
							aria-hidden
							className={cn(
								"h-3 w-3 shrink-0",
								summary.context.compacting
									? "icon-[mdi--loading] animate-spin"
									: "icon-[solar--pie-chart-2-linear]",
							)}
						/>
						<span>{summary.context.percentLabel}</span>
					</span>
				) : null}
			</div>
		</div>
	);
});
