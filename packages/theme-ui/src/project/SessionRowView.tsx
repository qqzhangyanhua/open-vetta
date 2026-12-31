import { cn } from "@vetta-org/ui/utils";
import { memo, type JSX, type ReactNode } from "react";
import { AvatarStackView } from "../shared/AvatarStackView";
import { AgentBrandIcon, hasAgentBrandIcon } from "../shared/provider-icon";
import { SessionStatusIcon } from "../sidebar/SessionStatusIcon";
import { sessionAgentIconToneClass, sessionTitleToneClass } from "./session-row-tone";
import { IMMEDIATE_SESSION_SELECTION_STYLE } from "./session-row-transition";
import { SessionRenameInputView } from "./SessionRenameInputView";
import { SessionRowMoreButton } from "./SessionRowMoreButton";
import { SessionTitleMarquee } from "./SessionTitleMarquee";
import { prepareSidebarSelection } from "./useActiveSessionAutoScroll";

export interface SessionRowViewProps {
	active: boolean;
	/** 会话归属的 Agent 标识（内置为 `penguin`，外部 Agent 为其适配器 id）。提供时行首常驻品牌图标且不被状态遮挡。 */
	agentId?: string;
	label: string;
	/** Optional source-specific icon, used by non-session conversation sources such as Agent Teams. */
	iconClassName?: string;
	/** Optional grouped-participant context rendered at the trailing edge. */
	trailingAvatarUrls?: readonly string[];
	/** On-disk session path; used for fly-to-sidebar targeting. */
	sessionPath?: string;
	/** Tooltip / secondary label (e.g. forked-from preview). */
	titleExtra?: string;
	/** Session was forked from another session. */
	forked?: boolean;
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
	/** 已完成或已归档的历史会话：行首 Agent 图标去色降权、标题同步弱化；仍在运行或等待时忽略。 */
	completed?: boolean;
	/** 自动化会话组组头：本组运行次数。存在时整行点击即展开/收起，不提供更多菜单。 */
	groupCount?: number;
	groupExpanded?: boolean;
	/** 会话组展开后的组员行，缩进一级。 */
	nested?: boolean;
	/** 行尾、「更多」之前的操作，如「已完成」里的「恢复」；重命名时不显示。 */
	children?: ReactNode;
}

/**
 * memo：切换会话时只有「上一条」「下一条」两行的 active 变了，其余行的 props 完全一致。
 * 没有 memo 时整份会话列表会跟着重渲染一遍。前提是调用方传的回调引用稳定。
 */
export const SessionRowView = memo(function SessionRowView({
	active,
	agentId,
	label,
	iconClassName,
	trailingAvatarUrls,
	sessionPath,
	titleExtra,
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
	completed = false,
	groupCount,
	groupExpanded,
	nested = false,
	children,
}: SessionRowViewProps): JSX.Element {
	const title = renaming ? undefined : titleExtra ? `${label}\n${titleExtra}` : label;
	const showAgentIcon = Boolean(agentId && hasAgentBrandIcon(agentId));
	const showMore = !renaming && groupCount === undefined;
	return (
		<div
			data-session-row="true"
			className={cn(
				"group/session-row flex items-stretch rounded-lg",
				active ? "bg-accent text-foreground" : "hover:bg-accent/50",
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
				onContextMenu={groupCount !== undefined ? (event) => event.preventDefault() : onOpenContextMenu}
				className={cn(
					// 34px matches ProjectRowView's 10px padding, 16px icon and 8px gap.
					"grid min-w-0 flex-1 grid-cols-[34px_minmax(0,1fr)] items-center rounded-lg py-[6px] pr-2.5 text-left",
					nested && "pl-4",
					showMore && "group-hover/session-row:pr-0",
				)}
			>
				{renaming ? (
					<SessionRenameInputView
						className="col-start-2 min-w-0 truncate rounded-[3px] border border-input bg-accent/50 text-[13px] text-foreground outline-none"
						initialValue={label}
						onCancel={onRenameDone}
						onCommit={onRename}
					/>
				) : (
					<>
						{showAgentIcon && agentId ? (
							<span aria-hidden="true" className="flex items-center justify-end pr-2">
								<span
									data-session-agent-icon={agentId}
									className={cn(
										"flex h-3.5 w-3.5 shrink-0 items-center justify-center",
										sessionAgentIconToneClass({ active, completed, running, waiting }),
									)}
								>
									<AgentBrandIcon agentId={agentId} className="h-3.5 w-3.5" />
								</span>
							</span>
						) : (
							<span aria-hidden="true" className="flex items-center justify-end gap-0.5 pr-1">
								{pinned ? <span className="icon-[solar--pin-linear] h-3.5 w-3.5 shrink-0 text-primary/80" /> : null}
								{waiting ? (
									<SessionStatusIcon active={active} running={running} scheduled={scheduled} waiting />
								) : forked && !running && !scheduled ? (
									<span
										data-session-leading-icon="true"
										className={cn(
											"icon-[mdi--source-fork] h-3.5 w-3.5 shrink-0",
											active ? "text-primary/80" : "text-muted-foreground/60",
										)}
									/>
								) : iconClassName && !running && !scheduled ? (
									<span
										data-session-leading-icon="true"
										className={cn(
											iconClassName,
											"h-3.5 w-3.5 shrink-0",
											active ? "text-foreground/70" : "text-muted-foreground/50",
										)}
									/>
								) : running || scheduled ? (
									<SessionStatusIcon active={active} running={running} scheduled={scheduled} />
								) : null}
							</span>
						)}
						<div className="flex min-w-0 items-center gap-2">
							<SessionTitleMarquee
								className={cn("text-[13px]", sessionTitleToneClass({ active, completed, running, waiting }))}
								label={label}
								title={title}
							/>
							{showAgentIcon ? (
								<>
									{pinned ? (
										<span aria-hidden="true" className="icon-[solar--pin-linear] h-3 w-3 shrink-0 text-primary/80" />
									) : null}
									{waiting ? (
										<SessionStatusIcon active={active} running={running} scheduled={scheduled} waiting />
									) : running || scheduled ? (
										<SessionStatusIcon active={active} running={running} scheduled={scheduled} />
									) : forked ? (
										<span
											aria-hidden="true"
											className={cn(
												"icon-[mdi--source-fork] h-3 w-3 shrink-0",
												active ? "text-primary/80" : "text-muted-foreground/60",
											)}
										/>
									) : iconClassName ? (
										<span
											aria-hidden="true"
											className={cn(
												iconClassName,
												"h-3 w-3 shrink-0",
												active ? "text-foreground/70" : "text-muted-foreground/50",
											)}
										/>
									) : null}
								</>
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
					</>
				)}
			</button>
			{renaming ? null : children}
			{showMore ? (
				<SessionRowMoreButton
					className="rounded-r-lg"
					label={moreLabel}
					onOpen={onOpenContextMenu}
				/>
			) : null}
		</div>
	);
});
