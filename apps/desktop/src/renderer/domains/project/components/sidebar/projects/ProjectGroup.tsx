import type { Project } from "@shared/store/atoms";
import {
	ProjectSessionsView,
	SessionFoldTrigger,
	SessionRowResumeButton,
	WorktreeGroupView,
} from "@vetta-org/theme-ui/project";
import { ProjectGroupView } from "@vetta-org/theme-ui/project/ProjectGroupView";
import { SessionRowView } from "@vetta-org/theme-ui/project/SessionRowView";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type ProjectGroupSessionView,
	useProjectGroupModel,
	WORKTREE_SESSION_ICON,
} from "../../../hooks/useProjectGroupModel";
import { useProjectWorktreeLabels } from "../../../hooks/useProjectWorktreeLabels";
import { useSidebarCompletedFold } from "../../../hooks/useSidebarCompletedFold";
import { useSidebarScopedSessions } from "../../../hooks/useSidebarScopedSessions";
import type { SidebarConversationInfo } from "../../../services/sidebar-conversation-projection";
import { groupSessionsByWorktree, hasWorktreeSessions } from "../../../services/worktree-session-groups";

/** 每行一个 memo 组件，per-row 回调在这里固定引用（理由同 DefaultSessionRow）。 */
const ProjectSessionRow = memo(function ProjectSessionRow({
	inWorktreeGroup = false,
	item,
	onOpenContextMenu,
	onRename,
	onRenameDone,
	onResume,
	onSelect,
	onToggleGroup,
	resumeDescription,
	resumeLabel,
}: {
	inWorktreeGroup?: boolean;
	item: ProjectGroupSessionView;
	onOpenContextMenu: (event: React.MouseEvent, session: SidebarConversationInfo) => void;
	onRename: (session: SidebarConversationInfo, name: string) => void;
	onRenameDone: () => void;
	/** 「已完成」里的行才有「恢复」；`resumeDescription` 缺省表示这条接不上。 */
	onResume?: (session: SidebarConversationInfo) => void;
	onSelect: (session: SidebarConversationInfo) => void;
	onToggleGroup: (taskId: string) => void;
	resumeDescription?: string;
	resumeLabel?: string;
}): JSX.Element {
	const { session, groupTaskId } = item;
	const handleContextMenu = useCallback(
		(event: React.MouseEvent) => onOpenContextMenu(event, session),
		[onOpenContextMenu, session],
	);
	const handleRename = useCallback((name: string) => onRename(session, name), [onRename, session]);
	// 自动化会话组组头：点击展开/收起历次运行，不直接打开某一次。
	const handleSelect = useCallback(
		() => (groupTaskId ? onToggleGroup(groupTaskId) : onSelect(session)),
		[groupTaskId, onSelect, onToggleGroup, session],
	);
	const handleResume = useCallback(() => onResume?.(session), [onResume, session]);
	// 已按 worktree 子组归类时，子组头已经给出分支图标与分支名，行内不再重复画分支图标。
	const iconClassName = inWorktreeGroup && item.iconClassName === WORKTREE_SESSION_ICON ? undefined : item.iconClassName;

	return (
		<SessionRowView
			active={item.active}
			agentId={item.agentId}
			groupCount={item.groupCount}
			groupExpanded={item.groupExpanded}
			nested={item.nested || inWorktreeGroup}
			iconClassName={iconClassName}
			label={item.label}
			pinned={item.pinned}
			renaming={item.renaming}
			running={item.running}
			waiting={item.waiting}
			completed={item.completed}
			scheduled={item.scheduled}
			titleExtra={item.titleExtra}
			onOpenContextMenu={handleContextMenu}
			onRename={handleRename}
			onRenameDone={onRenameDone}
			onSelect={handleSelect}
		>
			{resumeLabel && resumeDescription && onResume && !groupTaskId ? (
				<SessionRowResumeButton description={resumeDescription} label={resumeLabel} onResume={handleResume} />
			) : null}
		</SessionRowView>
	);
});

interface ProjectGroupProps {
	project: Project;
	scrollParent: HTMLElement | null;
	sessions: SidebarConversationInfo[];
	sessionsLoading: boolean;
	isExpanded: boolean;
	isActive?: boolean;
	activeSessionPath: string;
	onExpand: (cwd: string) => void;
	onCollapse: (cwd: string) => void;
	onNavigateProject: (cwd: string) => void;
	onNewSession: (cwd: string) => void;
	onSelectSession: (cwd: string, session: SidebarConversationInfo) => void;
	/** 只读查看一条会话，不启动它：「已完成」里点一行。 */
	onViewSession: (cwd: string, session: SidebarConversationInfo) => void;
	onRenameSession: (cwd: string, sessionPath: string, name: string) => void;
}

export const ProjectGroup = memo(function ProjectGroup(props: ProjectGroupProps): JSX.Element {
	const { t } = useTranslation("project");
	const scoped = useSidebarScopedSessions(props.sessions);
	const model = useProjectGroupModel({ ...props, sessions: scoped.sessions });
	const hasCompleted = scoped.completed.length > 0;
	const needsWorktreeGrouping = useMemo(
		() => hasWorktreeSessions(model.sessionViews, model.project.cwd),
		[model.project.cwd, model.sessionViews],
	);
	const worktreeLabels = useProjectWorktreeLabels(model.project.cwd, model.expanded && needsWorktreeGrouping);
	const worktreeBuckets = useMemo(
		() =>
			needsWorktreeGrouping
				? groupSessionsByWorktree(model.sessionViews, {
						projectCwd: model.project.cwd,
						mainBranch: worktreeLabels.mainBranch,
						worktreeBranches: worktreeLabels.worktreeBranches,
						mainFallbackLabel: t("sidebar.projects.mainWorktree"),
					})
				: null,
		[
			model.project.cwd,
			model.sessionViews,
			needsWorktreeGrouping,
			t,
			worktreeLabels.mainBranch,
			worktreeLabels.worktreeBranches,
		],
	);
	const [collapsedWorktrees, setCollapsedWorktrees] = useState<ReadonlySet<string>>(() => new Set());
	const revealedActiveRef = useRef<string>("");

	useEffect(() => {
		if (!worktreeBuckets || !props.activeSessionPath) {
			revealedActiveRef.current = "";
			return;
		}
		if (revealedActiveRef.current === props.activeSessionPath) return;
		const activeBucket = worktreeBuckets.find((bucket) => bucket.hasActive);
		if (!activeBucket) return;
		revealedActiveRef.current = props.activeSessionPath;
		setCollapsedWorktrees((prev) => {
			if (!prev.has(activeBucket.key)) return prev;
			const next = new Set(prev);
			next.delete(activeBucket.key);
			return next;
		});
	}, [props.activeSessionPath, worktreeBuckets]);

	const toggleWorktreeBucket = useCallback((bucketKey: string) => {
		setCollapsedWorktrees((prev) => {
			const next = new Set(prev);
			if (!next.delete(bucketKey)) next.add(bucketKey);
			return next;
		});
	}, []);

	const worktreeContent = worktreeBuckets ? (
		<div className="space-y-0.5">
			{worktreeBuckets.map((bucket) => (
				<WorktreeGroupView
					key={bucket.key}
					cwd={bucket.cwd}
					label={bucket.label}
					count={bucket.items.length}
					isMain={bucket.isMain}
					expanded={!collapsedWorktrees.has(bucket.key)}
					hasRunning={bucket.hasRunning}
					hasWaiting={bucket.hasWaiting}
					onToggle={() => toggleWorktreeBucket(bucket.key)}
				>
					{bucket.items.map((session) => (
						<ProjectSessionRow
							key={session.key}
							inWorktreeGroup
							item={session}
							onOpenContextMenu={model.actions.openSessionContextMenu}
							onRename={model.actions.renameSession}
							onRenameDone={model.actions.renameDone}
							onSelect={model.actions.selectSession}
							onToggleGroup={model.actions.toggleGroup}
						/>
					))}
				</WorktreeGroupView>
			))}
		</div>
	) : undefined;

	return (
		<ProjectGroupView
			projectRow={{
				badge: model.projectBadge,
				displayName: model.displayName,
				expanded: model.expanded,
				hasRunning: model.hasRunning,
				hasWaiting: model.hasWaiting,
				isActive: model.isActive,
				newSessionTitle: model.newSessionTitle,
				onCollapse: model.actions.collapse,
				onExpand: model.actions.expand,
				onNavigateProject: model.actions.navigateProject,
				onNewSession: model.actions.newSession,
				onOpenContextMenu: model.actions.openProjectContextMenu,
				projectCwd: model.project.cwd,
				projectType: model.projectType,
				remote: model.remote,
			}}
			emptySessions={
				hasCompleted ? null : (
					<p className="px-2.5 py-1.5 pl-[36px] text-[12px] text-muted-foreground">{model.noSessionsLabel}</p>
				)
			}
			sessions={{
				customContent: worktreeContent,
				expanded: model.expanded,
				hasMore: model.hasMoreSessions,
				loading: props.sessionsLoading,
				labels: model.showMoreLabels,
				onToggleShowAll: model.actions.toggleShowAll,
				scrollParent: props.scrollParent,
				sessions: model.sessionViews,
				showAll: model.showAllSessions,
				renderSession: (session) => (
					<ProjectSessionRow
						key={session.key}
						item={session}
						onOpenContextMenu={model.actions.openSessionContextMenu}
						onRename={model.actions.renameSession}
						onRenameDone={model.actions.renameDone}
						onSelect={model.actions.selectSession}
						onToggleGroup={model.actions.toggleGroup}
					/>
				),
			}}
		>
			{hasCompleted ? <ProjectCompletedSessions {...props} sessions={scoped.completed} /> : null}
		</ProjectGroupView>
	);
});

/** 项目组底部的「已完成」：点一行只读查看，悬停「恢复」交给它归属的 Agent 接着做。 */
function ProjectCompletedSessions(props: ProjectGroupProps): JSX.Element {
	const { t } = useTranslation("project");
	const contentId = useId();
	const fold = useSidebarCompletedFold(props.project.cwd, props.sessions, props.activeSessionPath);
	// 折叠里的行与上面同一套排序、会话组与「展开更多」，所以再用一份分组模型：展开跟着折叠，点一行改成只读查看。
	const model = useProjectGroupModel({
		...props,
		completed: true,
		isExpanded: fold.open,
		onSelectSession: props.onViewSession,
	});
	const { onSelectSession, project } = props;
	const { resume } = fold;
	const resumeSession = useCallback(
		(session: SidebarConversationInfo) => resume(session, () => onSelectSession(project.cwd, session)),
		[onSelectSession, project.cwd, resume],
	);

	return (
		<div className="mt-px">
			<SessionFoldTrigger
				className="rounded-lg pl-[36px]"
				contentId={contentId}
				count={props.sessions.length}
				label={t("sidebar.completed.title")}
				open={fold.open}
				onOpenChange={fold.setOpen}
			/>
			<div id={contentId}>
				{fold.open ? (
					<ProjectSessionsView
						empty={null}
						expanded
						hasMore={model.hasMoreSessions}
						labels={model.showMoreLabels}
						onToggleShowAll={model.actions.toggleShowAll}
						scrollParent={props.scrollParent}
						sessions={model.sessionViews}
						showAll={model.showAllSessions}
						renderSession={(session) => (
							<ProjectSessionRow
								key={session.key}
								item={session}
								onOpenContextMenu={model.actions.openSessionContextMenu}
								onRename={model.actions.renameSession}
								onRenameDone={model.actions.renameDone}
								onResume={resumeSession}
								onSelect={model.actions.selectSession}
								onToggleGroup={model.actions.toggleGroup}
								resumeDescription={fold.resumeDescriptions.get(session.path)}
								resumeLabel={fold.resumeLabel}
							/>
						)}
					/>
				) : null}
			</div>
		</div>
	);
}
