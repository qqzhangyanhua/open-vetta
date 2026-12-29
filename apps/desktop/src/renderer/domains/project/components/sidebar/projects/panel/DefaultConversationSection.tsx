import type { DefaultConversationFilter, Project } from "@shared/store/atoms";
import { cn } from "@shared/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DefaultConversationSectionView } from "@vetta-org/theme-ui/project/DefaultConversationSectionView";
import { Button } from "@vetta-org/ui/button";
import { DefaultConversationFilterSelect } from "../../filters/DefaultConversationFilterSelect";
import { useDefaultConversationSectionModel } from "../../../../hooks/useDefaultConversationSectionModel";
import { useSidebarScopedSessions } from "../../../../hooks/useSidebarScopedSessions";
import { DefaultSessionList } from "./DefaultSessionList";
import type { SidebarConversationInfo } from "../../../../services/sidebar-conversation-projection";
import type { SidebarConversationOrigin } from "../../../../services/sidebar-flat-conversations";

interface DefaultConversationSectionProps {
	activeSessionPath: string;
	className?: string;
	defaultConversationFilter: DefaultConversationFilter;
	/** 标题行上额外的操作（如平铺时的「添加项目」）。 */
	headerActions?: ReactNode;
	listClassName?: string;
	onNewSession: (cwd: string) => void;
	onRenameSession: (cwd: string, sessionPath: string, name: string) => void;
	onSelectSession: (cwd: string, session: SidebarConversationInfo) => void;
	project: Project;
	/** 平铺展示时混入的项目会话来源；按项目分组时缺省。 */
	projectOrigins?: ReadonlyMap<string, SidebarConversationOrigin>;
	scrollParent: HTMLElement | null;
	sessions: SidebarConversationInfo[];
	/**
	 * `sessions` 真正所属的 cwd。claw 过滤下会话来自 im-gateway 的 cwd（ADR-0005），
	 * 与 `project.cwd` 是两个物理目录；选中 / 重命名必须用这个值，否则按 project.cwd
	 * 查不到会话，access 缺失后会错误地走交互式恢复而进不了只读视图。
	 */
	sessionsCwd: string;
	sessionsLoading: boolean;
}

export function DefaultConversationSection(
	props: DefaultConversationSectionProps,
): JSX.Element {
	const model = useDefaultConversationSectionModel({
		project: props.project,
		defaultConversationFilter: props.defaultConversationFilter,
		onNewSession: props.onNewSession,
	});
	const isEmpty = !props.sessionsLoading && props.sessions.length === 0;
	// Claw 与外部工具是只读来源，用户专门切过去翻，不按进行中收窄。
	const { sessions, activeOnly } = useSidebarScopedSessions(
		props.sessions,
		props.activeSessionPath,
		props.defaultConversationFilter !== "claw" && props.defaultConversationFilter !== "external",
	);
	// 对话都收起来了：说清是没有进行中的，不是对话没了。
	const noActive = activeOnly && !props.sessionsLoading && sessions.length === 0 && props.sessions.length > 0;
	return (
		<DefaultConversationSectionView
			actionsAlwaysVisible={isEmpty && model.showNewSession}
			className={props.className}
			filterSelect={<DefaultConversationFilterSelect />}
			headerActions={props.headerActions}
			labels={model.labels}
			list={
				noActive ? (
					<NoActiveConversations />
				) : (
					<DefaultSessionList
						activeSessionPath={props.activeSessionPath}
						className={cn("project-list-containment -mx-1.5 px-1.5", props.listClassName)}
						cwd={props.sessionsCwd || props.project.cwd}
						filter={props.defaultConversationFilter}
						onNewSession={model.actions.newSession}
						projectOrigins={props.projectOrigins}
						scrollParent={props.scrollParent}
						onRenameSession={props.onRenameSession}
						onSelectSession={props.onSelectSession}
						sessions={sessions}
						loading={props.sessionsLoading}
					/>
				)
			}
			onMoreClick={model.actions.openMoreMenu}
			onNewSession={model.actions.newSession}
			onOpenContextMenu={model.actions.openContextMenu}
			showNewSession={model.showNewSession}
		/>
	);
}

/** 跑完看过的对话收在会话总览「已完成」里；「对话」没有自己的页面，从这里指过去。 */
function NoActiveConversations(): JSX.Element {
	const { t } = useTranslation("project");
	const navigate = useNavigate();
	return (
		<div className="flex items-center gap-1 py-1 pl-2.5 pr-1 text-[12px] text-muted-foreground">
			<span className="min-w-0 flex-1 truncate">{t("sidebar.defaultConversation.noActive")}</span>
			<Button
				type="button"
				variant="ghost"
				size="xs"
				onClick={() => void navigate({ to: "/sessions", search: { view: "completed" } })}
			>
				{t("sidebar.defaultConversation.showCompleted")}
			</Button>
		</div>
	);
}
