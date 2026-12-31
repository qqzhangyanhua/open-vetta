import type { DefaultConversationFilter } from "@shared/store/atoms";
import { SessionFoldTrigger, SessionRowResumeButton } from "@vetta-org/theme-ui/project";
import { DefaultSessionListView } from "@vetta-org/theme-ui/project/DefaultSessionListView";
import { DefaultSessionRowView } from "@vetta-org/theme-ui/project/DefaultSessionRowView";
import { memo, useCallback, useId } from "react";
import { useTranslation } from "react-i18next";
import {
	type DefaultSessionListItemView,
	useDefaultSessionListModel,
} from "../../../../hooks/useDefaultSessionListModel";
import { useSidebarCompletedFold } from "../../../../hooks/useSidebarCompletedFold";
import {
	type SidebarConversationInfo,
	sidebarConversationKey,
} from "../../../../services/sidebar-conversation-projection";
import type { SidebarConversationOrigin } from "../../../../services/sidebar-flat-conversations";

/**
 * 每行一个 memo 组件，per-row 回调在这里用 useCallback 固定住。
 * 直接在 renderSession 里现造 onSelect/onRename/onOpenContextMenu 的话，
 * 三个箭头函数每次渲染都换引用，下游 DefaultSessionRowView 的 memo 会全部落空。
 */
const DefaultSessionRow = memo(function DefaultSessionRow({
	item,
	contextMenuEnabled,
	moreLabel,
	onOpenContextMenu,
	onRename,
	onRenameDone,
	onResume,
	onSelect,
	onToggleGroup,
	resumeDescription,
	resumeLabel,
}: {
	item: DefaultSessionListItemView;
	contextMenuEnabled: boolean;
	moreLabel: string;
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

	return (
		<DefaultSessionRowView
			active={item.active}
			agentId={item.agentId}
			contextMenuEnabled={contextMenuEnabled && !groupTaskId}
			groupCount={item.groupCount}
			groupExpanded={item.groupExpanded}
			nested={item.nested}
			iconClassName={item.iconClassName}
			label={item.label}
			moreLabel={moreLabel}
			pinned={item.pinned}
			renaming={item.renaming}
			running={item.running}
			waiting={item.waiting}
			completed={item.completed}
			scheduled={item.scheduled}
			tagColors={item.tagColors}
			titleExtra={item.titleExtra}
			caption={item.caption}
			secondaryLabel={item.projectLabel}
			onOpenContextMenu={handleContextMenu}
			onRename={handleRename}
			onRenameDone={onRenameDone}
			onSelect={handleSelect}
		>
			{resumeLabel && resumeDescription && onResume && !groupTaskId ? (
				<SessionRowResumeButton description={resumeDescription} label={resumeLabel} onResume={handleResume} />
			) : null}
		</DefaultSessionRowView>
	);
});

interface DefaultSessionListProps {
	activeSessionPath: string;
	className?: string;
	cwd: string;
	filter: DefaultConversationFilter;
	loading: boolean;
	onNewSession?: () => void;
	onRenameSession: (cwd: string, sessionPath: string, name: string) => void;
	onSelectSession: (cwd: string, session: SidebarConversationInfo) => void;
	projectOrigins?: ReadonlyMap<string, SidebarConversationOrigin>;
	scrollParent: HTMLElement | null;
	sessions: SidebarConversationInfo[];
}

export const DefaultSessionList = memo(function DefaultSessionList(
	props: DefaultSessionListProps,
): JSX.Element {
	const model = useDefaultSessionListModel(props);

	return (
		<DefaultSessionListView
			className={props.className}
			hasMore={model.hasMore}
			labels={model.labels}
			loading={props.loading}
			onEmptyAction={model.actions.emptyAction}
			onToggleShowAll={model.actions.toggleShowAll}
			scrollParent={props.scrollParent}
			sessions={model.sessions}
			showAll={model.showAll}
			totalCount={model.totalCount}
			visibleSessions={model.visibleSessions}
			renderSession={(item) => (
				<DefaultSessionRow
					key={item.key}
					item={item}
					contextMenuEnabled={model.contextMenuEnabled}
					moreLabel={model.labels.more}
					onOpenContextMenu={model.actions.openContextMenu}
					onRename={model.actions.rename}
					onRenameDone={model.actions.renameDone}
					onSelect={model.actions.select}
					onToggleGroup={model.actions.toggleGroup}
				/>
			)}
		/>
	);
});

interface DefaultCompletedSessionsProps extends Omit<DefaultSessionListProps, "loading" | "onNewSession"> {
	/** 只读查看一条会话，不启动它：点一行。 */
	onViewSession: (cwd: string, session: SidebarConversationInfo) => void;
}

/** 「对话」底部的「已完成」：点一行只读查看，悬停「恢复」交给它归属的 Agent 接着做。 */
export const DefaultCompletedSessions = memo(function DefaultCompletedSessions(
	props: DefaultCompletedSessionsProps,
): JSX.Element | null {
	const { t } = useTranslation("project");
	const contentId = useId();
	const fold = useSidebarCompletedFold(props.cwd, props.sessions, props.activeSessionPath);
	// 折叠里的行与上面同一套排序、标签筛选、会话组与「展开更多」，所以再用一份列表模型；点一行改成只读查看。
	const model = useDefaultSessionListModel({ ...props, completed: true, onSelectSession: props.onViewSession });
	const { cwd, onSelectSession, projectOrigins } = props;
	const { resume } = fold;
	const resumeSession = useCallback(
		(session: SidebarConversationInfo) =>
			// 平铺时混进来的项目会话要按它自己项目的 cwd 打开，与列表模型的选中同一口径。
			resume(session, () =>
				onSelectSession(projectOrigins?.get(sidebarConversationKey(session))?.cwd ?? cwd, session),
			),
		[cwd, onSelectSession, projectOrigins, resume],
	);

	if (model.sessionCount === 0) return null;
	return (
		<div className={props.className}>
			<SessionFoldTrigger
				contentId={contentId}
				count={model.sessionCount}
				label={t("sidebar.completed.title")}
				open={fold.open}
				onOpenChange={fold.setOpen}
			/>
			<div id={contentId}>
				{fold.open ? (
					<DefaultSessionListView
						hasMore={model.hasMore}
						labels={model.labels}
						onToggleShowAll={model.actions.toggleShowAll}
						scrollParent={props.scrollParent}
						sessions={model.sessions}
						showAll={model.showAll}
						totalCount={model.totalCount}
						visibleSessions={model.visibleSessions}
						renderSession={(item) => (
							<DefaultSessionRow
								key={item.key}
								item={item}
								contextMenuEnabled={model.contextMenuEnabled}
								moreLabel={model.labels.more}
								onOpenContextMenu={model.actions.openContextMenu}
								onRename={model.actions.rename}
								onRenameDone={model.actions.renameDone}
								onResume={resumeSession}
								onSelect={model.actions.select}
								onToggleGroup={model.actions.toggleGroup}
								resumeDescription={fold.resumeDescriptions.get(item.path)}
								resumeLabel={fold.resumeLabel}
							/>
						)}
					/>
				) : null}
			</div>
		</div>
	);
});
