import { useSidebarState } from "@shared/app-shell/sidebar-state";
import { ExternalAgentMark } from "@shared/components/external-agent-mark/ExternalAgentMark";
import { ResizeHandle } from "@shared/components/ResizeHandle";
import { Button } from "@shared/components/ui/button";
import { useNarrowScreen } from "@shared/hooks/useNarrowScreen";
import { cn } from "@shared/lib/utils";
import { activityPanelOpenAtom, collectBottomPanelLeaves, topRightBottomPanelLeafId } from "@shared/store/atoms";
import { rememberExternalRecipient } from "@shared/store/external-recipient";
import { BottomPanelEmptyPicker, BottomPanelEmptyState, BottomPanelFrame } from "@vetta-org/theme-ui/bottom-panel";
import { useAtomValue } from "jotai";
import { type JSX, memo, useCallback, useRef } from "react";
import type { WorkSurfaceScope } from "@shared/workspace/work-surface";
import { useTranslation } from "react-i18next";
import { useBottomPanelModel } from "../hooks/useBottomPanelModel";
import { useExternalAgentMenuItems } from "../hooks/useExternalAgentMenuItems";
import { canOpenBottomPanelComponent } from "../registry/resolve-bottom-panel-tabs";
import {
	BottomPanelFillProvider,
	BottomPanelScopeKeyProvider,
	BottomPanelWorkspaceIdProvider,
} from "../registry/instance-context";
import { BottomPanelLeaf } from "./BottomPanelLeaf";
import { BottomPanelSplitView } from "./BottomPanelSplitView";

/**
 * 会话页底部面板。
 *
 * 挂在消息列内部的底部，只占消息列的宽度，不压到右侧活动面板下方——活动面板是与消息流
 * 并列的独立一列，被底部面板截断会让两者看起来是同一块区域。
 * 折叠或没有任何 tab 时整块不渲染——此时 tab 以 pill 的形式出现在输入框下方。
 */
export const BottomPanelHost = memo(function BottomPanelHost({
	fill = false,
	scope,
	workspaceId,
}: {
	readonly fill?: boolean;
	readonly scope: WorkSurfaceScope | null;
	readonly workspaceId?: string | null;
}): JSX.Element | null {
	const { t } = useTranslation("chat");
	const model = useBottomPanelModel(scope ?? { key: "bottom-panel:unbound", cwd: null }, Boolean(scope));
	const needsEmptyPicker = Boolean(scope) && model.state.root === null && (!model.state.collapsed || fill);
	const agentItems = useExternalAgentMenuItems(scope?.key, needsEmptyPicker);
	const activityPanelOpen = useAtomValue(activityPanelOpenAtom);
	const narrow = useNarrowScreen();
	// 窄屏下活动面板改为底部浮层，同行没有 <aside> 与 flex gap-2，底部面板也不需要收成卡片。
	const dockedActivityOpen = activityPanelOpen && !narrow;
	// 左缘是否已经被侧边栏占住，决定那 8px 是要补还是要抵消。读 useSidebarState 而不是
	// sidebarCollapsedAtom：窄屏时侧边栏改走悬浮层、同样不占左栏，两个来源合成才是真相。
	const sidebarVisible = useSidebarState().visible;
	const containerRef = useRef<HTMLDivElement | null>(null);

	const onHeightResize = useCallback(
		(deltaPx: number) => {
			const available = containerRef.current?.parentElement?.getBoundingClientRect().height ?? 0;
			model?.sizing.onHeightResize(deltaPx, available);
		},
		[model],
	);

	if (!scope) return null;
	const { state, definitions, cwd, canSplit, sizing, tabs, setCollapsed, setFilled } = model;
	const root = state.root;
	const collapsed = state.collapsed;
	// 折叠时用 hidden 藏起来而不是卸载：卸载会把每个 tab 里的进程和滚动缓冲一起带走，
	// 而折叠是高频动作。真正的卸载只发生在整块被关掉或切换会话时。
	// 藏起来后容器尺寸是 0，终端里的 fit 有下限保护，不会算出 0 行。
	if (!fill && collapsed && !root) return null;
	const leaves = root ? collectBottomPanelLeaves(root) : [];
	const topRightLeafId = topRightBottomPanelLeafId(root);
	const emptyPicker = (
		<BottomPanelEmptyPicker
			label={t("bottomPanel.empty.pickerLabel")}
			choices={[
				...definitions
					.filter((definition) => !definition.omitFromAddMenu)
					.map((definition) => ({
						id: definition.id,
						label: definition.defaultMeta.label,
						icon: definition.defaultMeta.icon,
						hint: definition.pluginName,
						disabled: !canOpenBottomPanelComponent(state, definition),
						disabledReason: t("bottomPanel.addMenu.instanceLimit"),
					})),
				...agentItems.map((item) => ({
					id: item.id,
					label: item.label,
					icon: <ExternalAgentMark agentId={item.agentId} />,
					disabled: item.disabled,
					disabledReason: item.disabledReason,
				})),
			]}
			onPick={(id) => {
				const agent = agentItems.find((item) => item.id === id);
				if (agent) {
					agent.pick();
					return;
				}
				const definition = definitions.find((entry) => entry.id === id);
				if (definition) tabs.openComponent(definition);
			}}
		/>
	);

	return (
		<BottomPanelScopeKeyProvider value={scope.key}>
		<BottomPanelWorkspaceIdProvider value={workspaceId ?? scope.cwd}>
		<div
			ref={containerRef}
			hidden={collapsed && !fill}
			className={cn(
				fill ? "relative min-h-0 flex-1" : "relative shrink-0",
				// 非沉浸页由 AppFrame.p-2 贡献四周 8px；沉浸页（[data-header-overlay=true]）的
				// .app-main-frame 已通过 margin:-0.5rem 自行铺满窗口边缘。
				dockedActivityOpen
					// 活动面板在右侧停靠展开时收成卡片，四边留白与活动面板到窗口的距离对齐，不压进中间 gap-2。
					? cn(
							sidebarVisible && "ml-2",
							"[[data-header-overlay=true]_&]:mb-2",
							!sidebarVisible && "[[data-header-overlay=true]_&]:ml-2",
						)
					: narrow
						// 窄屏下没有右侧 <aside> 兄弟节点与 flex gap-2，沉浸页直接贴边，绝不再叠 -mr-2。
						? cn(
								"-mr-2 -mb-2",
								!sidebarVisible && "-ml-2",
								"[[data-header-overlay=true]_&]:m-0",
							)
						// 桌面端活动面板收起时铺到窗口边缘：沉浸页下仅需 -mr-2 抵消 flex gap-2（与 0 宽 ActivityPanel 之间）。
						: cn(
								"-mr-4 -mb-2",
								!sidebarVisible && "-ml-2",
								"[[data-header-overlay=true]_&]:-mr-2 [[data-header-overlay=true]_&]:mb-0 [[data-header-overlay=true]_&]:ml-0",
							),
			)}
			style={fill ? undefined : { height: `${Math.round(state.heightRatio * 100)}%` }}
			data-bottom-panel-root
			data-bottom-panel-fill={fill ? "true" : undefined}
		>
			{fill ? null : (
				<ResizeHandle
					side="top"
					onResizeStart={sizing.onHeightResizeStart}
					onResize={onHeightResize}
					onResizeEnd={sizing.onHeightResizeEnd}
				/>
			)}
			<BottomPanelFillProvider value={fill}>
			<BottomPanelFrame
				className={cn(
					"h-full border-border",
					// 铺到边缘时只画上边框；活动面板停靠展开时收成卡片，画整圈边框和圆角。
					dockedActivityOpen ? "rounded-xl border" : "border-t",
				)}
			>
				{/*
				 * 没有任何 tab 时也要把面板画出来：全屏态同样提供可一键启动的摊平选择器与返回对话入口，
				 * 避免出现找不到「+」按钮的死胡同空屏。
				 */}
				{root === null ? (
					<BottomPanelEmptyState
						title={fill ? t("externalInvocation.fullPageEmptyTitle") : t("bottomPanel.empty.title")}
						description={fill ? t("externalInvocation.fullPageEmpty") : t("bottomPanel.empty.description")}
						action={
							<div className="flex flex-col items-center gap-3">
								{emptyPicker}
								{fill ? (
									<Button
										variant="outline"
										size="sm"
										onClick={() => {
											rememberExternalRecipient(scope.key, "penguin");
											setFilled(false);
										}}
									>
										{t("externalInvocation.backToChat")}
									</Button>
								) : null}
							</div>
						}
					/>
				) : (
				<BottomPanelSplitView
					node={root}
					onResizeStart={sizing.onSplitResizeStart}
					onResize={sizing.onSplitResize}
					onResizeEnd={sizing.onSplitResizeEnd}
					renderLeaf={(leafId) => {
						const leaf = leaves.find((entry) => entry.id === leafId);
						if (!leaf) return null;
						return (
							<BottomPanelLeaf
								leaf={leaf}
								scopeKey={scope.key}
								state={state}
								definitions={definitions}
								cwd={cwd}
								showPanelActions={topRightLeafId === leaf.id}
								panelCollapsed={state.collapsed}
								canSplit={canSplit}
								onSelectTab={tabs.activateTab}
								onCloseTab={tabs.closeTab}
								onCloseLeaf={tabs.closeLeaf}
								onCloseOtherTabs={tabs.closeOtherTabsInLeaf}
								onCloseOtherLeaves={tabs.closeOtherLeaves}
								onCloseFinishedTabs={tabs.closeFinishedTabs}
								onCloseAllTabs={tabs.closeAllTabs}
								onOpenComponent={tabs.openComponent}
								onSplit={tabs.splitLeaf}
								onCollapse={() => setCollapsed(true)}
								hideCollapse={fill}
								filled={fill}
								onToggleFill={() => setFilled(!fill)}
								onFocus={tabs.focusLeaf}
							/>
						);
					}}
				/>
				)}
			</BottomPanelFrame>
			</BottomPanelFillProvider>
		</div>
		</BottomPanelWorkspaceIdProvider>
		</BottomPanelScopeKeyProvider>
	);
});
