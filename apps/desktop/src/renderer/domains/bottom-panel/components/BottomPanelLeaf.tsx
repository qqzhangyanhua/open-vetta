import { Button } from "@shared/components/ui/button";
import {
	type BottomPanelLeaf as BottomPanelLeafState,
	type BottomPanelSessionState,
	collectBottomPanelLeaves,
	collectBottomPanelTabs,
	EXTERNAL_INVOCATION_COMPONENT_ID,
	isFinishedExternalInvocation,
} from "@shared/store/atoms";
import { BottomPanelTabStripView } from "@vetta-org/theme-ui/bottom-panel";
import { ContextMenuView } from "@vetta-org/theme-ui/shared";
import { useAtomValue } from "jotai";
import { type JSX, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { TERMINAL_PANEL_ID } from "../builtins/terminal-panel";
import { BottomPanelInstanceHost } from "../registry/BottomPanelInstanceHost";
import { bottomPanelMetaMapAtom } from "../registry/instance-atoms";
import { BottomPanelCompactHeaderActionsProvider } from "../registry/instance-context";
import { resolveBottomPanelTabs } from "../registry/resolve-bottom-panel-tabs";
import type { BottomPanelComponentDefinition } from "../registry/types";
import { BottomPanelAddMenu } from "./BottomPanelAddMenu";
import { BottomPanelCloseMenu } from "./BottomPanelCloseMenu";
import { buildBottomPanelCloseMenuItems } from "./build-close-menu-items";

export interface BottomPanelLeafProps {
	readonly leaf: BottomPanelLeafState;
	readonly state: BottomPanelSessionState;
	readonly definitions: readonly BottomPanelComponentDefinition[];
	readonly scopeKey: string;
	readonly cwd: string | null;
	/** 是否承载面板级按钮（全屏 / 收起），固定给右上角分屏避免切换焦点时按钮跳动。 */
	readonly showPanelActions: boolean;
	readonly panelCollapsed: boolean;
	readonly canSplit: boolean;
	readonly onSelectTab: (tabId: string) => void;
	readonly onCloseTab: (tabId: string) => void;
	readonly onCloseLeaf: (leafId: string) => void;
	readonly onCloseOtherTabs: (leafId: string, keepTabId: string) => void;
	readonly onCloseOtherLeaves: (keepLeafId: string) => void;
	readonly onCloseFinishedTabs: () => void;
	readonly onCloseAllTabs: () => void;
	readonly onOpenComponent: (definition: BottomPanelComponentDefinition, leafId: string) => void;
	readonly onSplit: (leafId: string, direction: "row" | "column") => void;
	readonly onCollapse: () => void;
	readonly hideCollapse?: boolean;
	readonly filled?: boolean;
	readonly onToggleFill?: () => void;
	readonly onFocus: (leafId: string) => void;
}

/**
 * 一个分屏格子：自己的 tab 条 + 活动 tab 的内容。
 *
 * 非活动 tab 的内容**不卸载**（`hidden` 藏起来）：卸载等于杀掉里面的进程和滚动缓冲，
 * 而切 tab 是高频动作。只有整块被关掉或切换会话时才会真正卸载。
 */
export function BottomPanelLeaf({
	leaf,
	state,
	definitions,
	scopeKey,
	cwd,
	showPanelActions,
	panelCollapsed,
	canSplit,
	onSelectTab,
	onCloseTab,
	onCloseLeaf,
	onCloseOtherTabs,
	onCloseOtherLeaves,
	onCloseFinishedTabs,
	onCloseAllTabs,
	onOpenComponent,
	onSplit,
	onCollapse,
	hideCollapse = false,
	filled = false,
	onToggleFill,
	onFocus,
}: BottomPanelLeafProps): JSX.Element {
	const { t } = useTranslation("chat");
	const metaById = useAtomValue(bottomPanelMetaMapAtom);
	const resolved = resolveBottomPanelTabs({ tabs: leaf.tabs, definitions, metaById });
	const terminalAvailable = definitions.some((definition) => definition.id === TERMINAL_PANEL_ID);
	const [contextMenu, setContextMenu] = useState<{
		readonly tabId: string;
		readonly x: number;
		readonly y: number;
	} | null>(null);

	const leaves = useMemo(() => collectBottomPanelLeaves(state.root), [state.root]);
	const allTabs = useMemo(() => collectBottomPanelTabs(state.root), [state.root]);
	const finishedCount = useMemo(() => allTabs.filter(isFinishedExternalInvocation).length, [allTabs]);
	const leafCount = leaves.length;
	const totalTabCount = allTabs.length;
	const activeTabId = leaf.activeTabId ?? leaf.tabs[0]?.tabId ?? null;

	const closeMenuLabels = useMemo(
		() => ({
			closeTab: t("bottomPanel.closeMenu.closeTab"),
			closeOtherTabs: t("bottomPanel.closeMenu.closeOtherTabs"),
			closePane: t("bottomPanel.closeMenu.closePane"),
			closeOtherPanes: t("bottomPanel.closeMenu.closeOtherPanes"),
			closeFinished: (count: number) => t("bottomPanel.closeMenu.closeFinished", { count }),
			closeAll: t("bottomPanel.closeMenu.closeAll"),
		}),
		[t],
	);

	const toolbarMenuItems = useMemo(
		() =>
			totalTabCount > 1
				? buildBottomPanelCloseMenuItems({
						targetTabId: activeTabId,
						leafTabCount: leaf.tabs.length,
						leafCount,
						totalTabCount,
						finishedCount,
						labels: closeMenuLabels,
						onCloseTab,
						onCloseOtherTabs: (keepTabId) => onCloseOtherTabs(leaf.id, keepTabId),
						onClosePane: () => onCloseLeaf(leaf.id),
						onCloseOtherPanes: () => onCloseOtherLeaves(leaf.id),
						onCloseFinished: onCloseFinishedTabs,
						onCloseAll: onCloseAllTabs,
					})
				: [],
		[
			activeTabId,
			closeMenuLabels,
			finishedCount,
			leaf.id,
			leaf.tabs.length,
			leafCount,
			onCloseAllTabs,
			onCloseFinishedTabs,
			onCloseLeaf,
			onCloseOtherLeaves,
			onCloseOtherTabs,
			onCloseTab,
			totalTabCount,
		],
	);

	const validContextMenu =
		contextMenu && leaf.tabs.some((tab) => tab.tabId === contextMenu.tabId) ? contextMenu : null;

	const contextMenuItems = useMemo(
		() =>
			validContextMenu
				? buildBottomPanelCloseMenuItems({
						targetTabId: validContextMenu.tabId,
						leafTabCount: leaf.tabs.length,
						leafCount,
						totalTabCount,
						finishedCount,
						labels: closeMenuLabels,
						onCloseTab,
						onCloseOtherTabs: (keepTabId) => onCloseOtherTabs(leaf.id, keepTabId),
						onClosePane: () => onCloseLeaf(leaf.id),
						onCloseOtherPanes: () => onCloseOtherLeaves(leaf.id),
						onCloseFinished: onCloseFinishedTabs,
						onCloseAll: onCloseAllTabs,
					})
				: [],
		[
			closeMenuLabels,
			finishedCount,
			leaf.id,
			leaf.tabs.length,
			leafCount,
			onCloseAllTabs,
			onCloseFinishedTabs,
			onCloseLeaf,
			onCloseOtherLeaves,
			onCloseOtherTabs,
			onCloseTab,
			totalTabCount,
			validContextMenu,
		],
	);

	const onlyResolved = leafCount === 1 && resolved.length === 1 ? resolved[0] : null;
	// 全屏单外部终端标签下不再单独占一行 Tab 条，把分屏/新建/全屏/关闭合并进状态栏右侧。
	const compactSingleExternalTab =
		filled && onlyResolved !== null && onlyResolved.definition.id === EXTERNAL_INVOCATION_COMPONENT_ID;

	const paneActions = (
		<>
			<BottomPanelAddMenu
				definitions={definitions}
				state={state}
				onPick={(definition) => onOpenComponent(definition, leaf.id)}
			/>
			<Button
				variant="ghost"
				size="icon-xs"
				disabled={!canSplit}
				aria-label={t("bottomPanel.actions.splitRight")}
				title={canSplit ? t("bottomPanel.actions.splitRight") : t("bottomPanel.actions.splitLimit")}
				onClick={() => onSplit(leaf.id, "row")}
			>
				<span aria-hidden className="icon-[solar--sidebar-minimalistic-linear] h-3.5 w-3.5" />
			</Button>
			<Button
				variant="ghost"
				size="icon-xs"
				disabled={!canSplit}
				aria-label={t("bottomPanel.actions.splitDown")}
				title={canSplit ? t("bottomPanel.actions.splitDown") : t("bottomPanel.actions.splitLimit")}
				onClick={() => onSplit(leaf.id, "column")}
			>
				<span aria-hidden className="icon-[solar--layers-minimalistic-linear] h-3.5 w-3.5" />
			</Button>
			{toolbarMenuItems.length > 0 ? (
				<BottomPanelCloseMenu items={toolbarMenuItems} label={t("bottomPanel.actions.more")} />
			) : null}
			{showPanelActions && onToggleFill ? (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={filled ? t("bottomPanel.actions.exitFill") : t("bottomPanel.actions.fill")}
					title={filled ? t("bottomPanel.actions.exitFill") : t("bottomPanel.actions.fill")}
					onClick={onToggleFill}
				>
					<span
						aria-hidden
						className={
							filled
								? "icon-[solar--minimize-square-linear] h-3.5 w-3.5"
								: "icon-[solar--maximize-square-linear] h-3.5 w-3.5"
						}
					/>
				</Button>
			) : null}
			{showPanelActions && !hideCollapse ? (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("bottomPanel.actions.collapse")}
					title={t("bottomPanel.actions.collapse")}
					onClick={onCollapse}
				>
					<span aria-hidden className="icon-[solar--alt-arrow-down-linear] h-3.5 w-3.5" />
				</Button>
			) : null}
		</>
	);

	const compactActions =
		compactSingleExternalTab && onlyResolved ? (
			<>
				{paneActions}
				<Button
					variant="ghost"
					size="icon-xs"
					title={t("bottomPanel.closeTab")}
					aria-label={`${t("bottomPanel.closeTab")}: ${onlyResolved.view.label}`}
					onClick={() => onCloseTab(onlyResolved.tabId)}
				>
					<span aria-hidden className="icon-[solar--close-linear] h-3.5 w-3.5" />
				</Button>
			</>
		) : null;

	return (
		<div
			className="flex min-h-0 min-w-0 flex-1 flex-col"
			data-bottom-panel-leaf={leaf.id}
			onFocusCapture={() => onFocus(leaf.id)}
		>
			{compactSingleExternalTab ? null : (
				<BottomPanelTabStripView
					tabs={resolved.map((entry) => entry.view)}
					activeTabId={leaf.activeTabId}
					onSelect={onSelectTab}
					onClose={onCloseTab}
					onTabContextMenu={(tabId, point) => {
						onFocus(leaf.id);
						setContextMenu({ tabId, x: point.x, y: point.y });
					}}
					labels={{ tablist: t("bottomPanel.tablist"), close: t("bottomPanel.closeTab") }}
					actions={paneActions}
				/>
			)}
			<div className="relative flex min-h-0 flex-1 flex-col">
				<BottomPanelCompactHeaderActionsProvider value={compactActions}>
					{resolved.map((entry) => {
						const active = entry.tabId === leaf.activeTabId;
						return (
							<div
								key={entry.tabId}
								className={active ? "flex min-h-0 flex-1 flex-col" : "hidden"}
								aria-hidden={active ? undefined : true}
							>
								<BottomPanelInstanceHost
									definition={entry.definition}
									scopeKey={scopeKey}
									tabId={entry.tabId}
									cwd={cwd}
									active={active && !panelCollapsed}
									payload={leaf.tabs.find((tab) => tab.tabId === entry.tabId)?.payload}
									terminalAvailable={terminalAvailable}
								/>
							</div>
						);
					})}
				</BottomPanelCompactHeaderActionsProvider>
			</div>
			{validContextMenu && contextMenuItems.length > 0
				? createPortal(
						<ContextMenuView
							items={contextMenuItems}
							x={validContextMenu.x}
							y={validContextMenu.y}
							onClose={() => setContextMenu(null)}
						/>,
						document.body,
					)
				: null}
		</div>
	);
}
