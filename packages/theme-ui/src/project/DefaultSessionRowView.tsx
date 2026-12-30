import { cn } from "@vetta-org/ui/utils";
import { memo, type JSX, type ReactNode } from "react";
import { AvatarStackView } from "../shared/AvatarStackView";
import { AgentBrandIcon, hasAgentBrandIcon } from "../shared/provider-icon";
import { SessionStatusIcon } from "../sidebar/SessionStatusIcon";
import { ConversationTagDotsView } from "./ConversationTagDotsView";
import { IMMEDIATE_SESSION_SELECTION_STYLE } from "./session-row-transition";
import { SessionRenameInputView } from "./SessionRenameInputView";
import { SessionRowMoreButton } from "./SessionRowMoreButton";
import { SessionTitleMarquee } from "./SessionTitleMarquee";
import { prepareSidebarSelection } from "./useActiveSessionAutoScroll";

export interface DefaultSessionRowViewProps {
	active: boolean;
	/** 会话归属的 Agent 标识（内置为 `penguin`，外部 Agent 为其适配器 id）。提供时行首常驻品牌图标且不被状态遮挡。 */
	agentId?: string;
	/** When false, context menu is ignored (e.g. claw filter). */
	contextMenuEnabled: boolean;
	label: string;
	/** Optional source-specific icon, used by non-session conversation sources such as Agent Teams. */
	iconClassName?: string;
	/** Optional grouped-participant context rendered at the trailing edge. */
	trailingAvatarUrls?: readonly string[];
	/** On-disk session path; used for fly-to-sidebar targeting. */
	sessionPath?: string;
	/** Tooltip / secondary label (e.g. forked-from preview). */
	titleExtra?: string;
	/** Same-row trailing meta, e.g. last activity and source tool. */
	caption?: string;
	/** 标题后的弱化短文本，例如平铺列表中会话所属的项目名。 */
	secondaryLabel?: string;
	/** Session was forked from another session. */
	forked?: boolean;
	/** Tag colors carried by this conversation; replaces the leading icon when present. */
	tagColors?: readonly string[];
	/** Accessible name for the hover "more" trigger. */
	moreLabel?: string;
	onOpenContextMenu: (event: React.MouseEvent) => void;
	onRename: (name: string) => void;
	onRenameDone: () => void;
	onSelect: () => void;
	pinned?: boolean;
	renaming: boolean;
	running: boolean;
	scheduled: boolean;
	/** 会话正等着用户处理；优先于 running/scheduled，左侧换成停转的琥珀色问号。 */
	waiting?: boolean;
	/** 自动化会话组组头：本组运行次数。存在时整行点击即展开/收起，不提供更多菜单。 */
	groupCount?: number;
	groupExpanded?: boolean;
	/** 会话组展开后的组员行，缩进一级。 */
	nested?: boolean;
	/** 行尾、「更多」之前的操作，如「已完成」里的「恢复」；重命名时不显示。 */
	children?: ReactNode;
}

/** memo：理由同 SessionRowView——切换会话只改两行，其余行 props 未变。 */
export const DefaultSessionRowView = memo(function DefaultSessionRowView({
	active,
	agentId,
	contextMenuEnabled,
	label,
	iconClassName,
	trailingAvatarUrls,
	sessionPath,
	titleExtra,
	caption,
	secondaryLabel,
	forked,
	moreLabel,
	onOpenContextMenu,
	onRename,
	onRenameDone,
	onSelect,
	pinned = false,
	renaming,
	running,
	scheduled,
	waiting = false,
	groupCount,
	groupExpanded,
	nested = false,
	tagColors,
	children,
}: DefaultSessionRowViewProps): JSX.Element {
	const title = renaming ? undefined : titleExtra ? `${label}\n${titleExtra}` : label;
	const showAgentIcon = Boolean(agentId && hasAgentBrandIcon(agentId));
	// 标签色点让位于「等你处理 / 正在运行 / 已排期」这类瞬时状态——它们是需要立刻读到的信号，
	// 标签则是长期归属，挤掉钉住/分叉图标即可。
	const showTagDots = !waiting && !running && !scheduled && tagColors !== undefined && tagColors.length > 0;
	const metaIconClassName = forked
		? "icon-[mdi--source-fork]"
		: pinned
			? "icon-[solar--pin-linear] text-primary/80"
			: iconClassName;
	const leadingIconClassName = running
		? "project-running-icon icon-[solar--refresh-linear] animate-spin motion-reduce:animate-none"
		: scheduled
			? "icon-[solar--clock-circle-linear] text-primary/80"
			: metaIconClassName;
	const showMore = !renaming && contextMenuEnabled && groupCount === undefined;
	return (
		<div
			data-session-row="true"
			className={cn(
				"group/session-row flex items-stretch rounded-md",
				active ? "bg-primary/15 text-foreground" : "hover:bg-accent/50",
			)}
			style={IMMEDIATE_SESSION_SELECTION_STYLE}
		>
			<button
				type="button"
				data-session-active={active ? "true" : undefined}
				aria-expanded={groupCount !== undefined ? groupExpanded === true : undefined}
				data-session-path={sessionPath || undefined}
				onClick={(event) => {
					if (renaming) return;
					prepareSidebarSelection(event.currentTarget);
					onSelect();
				}}
				onContextMenu={(event) => {
					event.preventDefault();
					if (!contextMenuEnabled) return;
					onOpenContextMenu(event);
				}}
				className={cn(
					"flex min-w-0 flex-1 items-center gap-2 rounded-md py-[6px] pr-2.5 text-left",
					nested ? "pl-7" : "pl-2.5",
					showMore && "group-hover/session-row:pr-0",
				)}
			>
				{renaming ? (
					<SessionRenameInputView
						initialValue={label}
						onCancel={onRenameDone}
						onCommit={onRename}
					/>
				) : (
					<div className="flex min-w-0 flex-1 items-center gap-2">
						{showAgentIcon && agentId ? (
							<span
								data-session-agent-icon={agentId}
								aria-hidden="true"
								className={cn(
									"flex h-3.5 w-3.5 shrink-0 items-center justify-center",
									active ? "text-foreground" : "text-muted-foreground/80",
								)}
							>
								<AgentBrandIcon agentId={agentId} className="h-3.5 w-3.5" />
							</span>
						) : waiting ? (
							<SessionStatusIcon active={active} running={running} scheduled={scheduled} waiting />
						) : showTagDots ? (
							<ConversationTagDotsView colors={tagColors} />
						) : leadingIconClassName ? (
							<span
								data-session-leading-icon="true"
								aria-hidden="true"
								className={cn(
									leadingIconClassName,
									"h-3.5 w-3.5 shrink-0",
									active ? "text-foreground/70" : "text-muted-foreground/50",
								)}
							/>
						) : null}
						<SessionTitleMarquee
							className={cn(
								"text-[13px]",
								active ? "font-semibold text-foreground" : "text-foreground",
							)}
							label={label}
							title={title}
						/>
						{showAgentIcon ? (
							waiting ? (
								<SessionStatusIcon active={active} running={running} scheduled={scheduled} waiting />
							) : running || scheduled ? (
								<SessionStatusIcon active={active} running={running} scheduled={scheduled} />
							) : showTagDots ? (
								<ConversationTagDotsView colors={tagColors} />
							) : metaIconClassName ? (
								<span
									aria-hidden="true"
									className={cn(
										metaIconClassName,
										"h-3 w-3 shrink-0",
										active ? "text-foreground/70" : "text-muted-foreground/50",
									)}
								/>
							) : null
						) : null}
						{caption ? (
							<span className="shrink-0 text-[11px] text-muted-foreground/80">{caption}</span>
						) : null}
						{secondaryLabel ? (
							<span className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground/60">
								{secondaryLabel}
							</span>
						) : null}
						{trailingAvatarUrls && trailingAvatarUrls.length > 0 ? (
							<AvatarStackView avatarUrls={trailingAvatarUrls} />
						) : null}
						{groupCount !== undefined ? (
							<>
								<span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/60">{groupCount}</span>
								<span
									aria-hidden="true"
									className={cn(
										"icon-[mdi--chevron-right] h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-transform",
										groupExpanded && "rotate-90",
									)}
								/>
							</>
						) : null}
					</div>
				)}
			</button>
			{renaming ? null : children}
			{showMore ? (
				<SessionRowMoreButton
					className="rounded-r-md"
					label={moreLabel}
					onOpen={onOpenContextMenu}
				/>
			) : null}
		</div>
	);
});
