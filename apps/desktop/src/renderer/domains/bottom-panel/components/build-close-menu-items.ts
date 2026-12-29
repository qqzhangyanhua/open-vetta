import type { ContextMenuNode } from "@vetta-org/theme-ui/shared";

export interface BottomPanelCloseMenuLabels {
	readonly closeTab: string;
	readonly closeOtherTabs: string;
	readonly closePane: string;
	readonly closeOtherPanes: string;
	readonly closeFinished: (count: number) => string;
	readonly closeAll: string;
}

export interface BuildBottomPanelCloseMenuInput {
	readonly targetTabId: string | null;
	readonly leafTabCount: number;
	readonly leafCount: number;
	readonly totalTabCount: number;
	readonly finishedCount: number;
	readonly labels: BottomPanelCloseMenuLabels;
	readonly onCloseTab: (tabId: string) => void;
	readonly onCloseOtherTabs: (keepTabId: string) => void;
	readonly onClosePane: () => void;
	readonly onCloseOtherPanes: () => void;
	readonly onCloseFinished: () => void;
	readonly onCloseAll: () => void;
}

/**
 * 为分屏头部的「更多操作」菜单和标签右键菜单生成同一份关闭项，
 * 按当前分屏数与标签数去重，避免同时出现语义完全相同的两个关闭入口。
 */
export function buildBottomPanelCloseMenuItems({
	targetTabId,
	leafTabCount,
	leafCount,
	totalTabCount,
	finishedCount,
	labels,
	onCloseTab,
	onCloseOtherTabs,
	onClosePane,
	onCloseOtherPanes,
	onCloseFinished,
	onCloseAll,
}: BuildBottomPanelCloseMenuInput): ContextMenuNode[] {
	const items: ContextMenuNode[] = [];
	const multiLeaf = leafCount > 1;
	const multiTabInLeaf = leafTabCount > 1;

	// 多分屏且本格仅剩 1 个标签时，「关闭标签」与「关闭当前分屏」完全等价，只保留更直接的分屏项。
	if (targetTabId && (!multiLeaf || multiTabInLeaf)) {
		items.push({
			kind: "item",
			id: "close-tab",
			label: labels.closeTab,
			iconClassName: "icon-[solar--close-linear]",
			onSelect: () => onCloseTab(targetTabId),
		});
	}
	if (targetTabId && multiTabInLeaf) {
		items.push({
			kind: "item",
			id: "close-other-tabs",
			label: labels.closeOtherTabs,
			iconClassName: "icon-[solar--close-circle-linear]",
			onSelect: () => onCloseOtherTabs(targetTabId),
		});
	}

	if (multiLeaf) {
		if (items.length > 0) items.push({ kind: "separator", id: "sep-pane" });
		items.push({
			kind: "item",
			id: "close-pane",
			label: labels.closePane,
			iconClassName: "icon-[solar--close-linear]",
			onSelect: onClosePane,
		});
		items.push({
			kind: "item",
			id: "close-other-panes",
			label: labels.closeOtherPanes,
			iconClassName: "icon-[solar--close-square-linear]",
			onSelect: onCloseOtherPanes,
		});
	}

	if (totalTabCount > 1) {
		if (items.length > 0) items.push({ kind: "separator", id: "sep-all" });
		// 所有标签都已结束时，「关闭已结束」与「关闭全部」等价，不再重复展示。
		if (finishedCount > 0 && finishedCount < totalTabCount) {
			items.push({
				kind: "item",
				id: "close-finished",
				label: labels.closeFinished(finishedCount),
				iconClassName: "icon-[solar--broom-linear]",
				onSelect: onCloseFinished,
			});
		}
		items.push({
			kind: "item",
			id: "close-all",
			label: labels.closeAll,
			iconClassName: "icon-[solar--trash-bin-minimalistic-linear]",
			danger: true,
			onSelect: onCloseAll,
		});
	}

	return items;
}
