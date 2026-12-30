import {
	type BottomPanelSplitContent,
	type BottomPanelSplitDirection,
	bottomPanelStateAtomFamily,
	collectBottomPanelLeaves,
	collectBottomPanelTabs,
	confirmDialogAtom,
	dispatchBottomPanelAtomFamily,
	EXTERNAL_INVOCATION_COMPONENT_ID,
	type ExternalInvocationPanelPayload,
	findBottomPanelTab,
	isFinishedExternalInvocation,
} from "@shared/store/atoms";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { releaseExternalInvocationTerminal } from "../builtins/external-invocation-terminal-pool";
import { TERMINAL_PANEL_ID } from "../builtins/terminal-panel";
import { bottomPanelCloseGuardsAtom } from "../registry/instance-atoms";
import { canOpenBottomPanelComponent } from "../registry/resolve-bottom-panel-tabs";
import { resolveBatchCloseDecision } from "../registry/resolve-close-decision";
import type { BottomPanelCloseReason, BottomPanelComponentDefinition } from "../registry/types";

function newId(prefix: string): string {
	return `${prefix}-${crypto.randomUUID()}`;
}

export interface BottomPanelTabActions {
	openComponent(definition: BottomPanelComponentDefinition, leafId?: string): void;
	activateTab(tabId: string): void;
	focusLeaf(leafId: string): void;
	closeTab(tabId: string, reason?: BottomPanelCloseReason): void;
	closeLeaf(leafId: string): void;
	closeOtherTabsInLeaf(leafId: string, keepTabId: string): void;
	closeOtherLeaves(keepLeafId: string): void;
	closeFinishedTabs(): void;
	closeAllTabs(): void;
	splitLeaf(leafId: string, direction: BottomPanelSplitDirection): void;
	moveTab(tabId: string, targetLeafId: string, targetIndex: number): void;
}

/**
 * tab 的增删与分屏。
 *
 * 新 id 都在这里生成，reducer 只做状态转换——这样 reducer 保持纯函数、可精确断言，
 * 随机源只有这一个入口。
 */
export function useBottomPanelTabs(
	scopeKey: string,
	definitions: readonly BottomPanelComponentDefinition[],
): BottomPanelTabActions {
	const { t } = useTranslation("chat");
	const store = useStore();
	const state = useAtomValue(bottomPanelStateAtomFamily(scopeKey));
	const dispatch = useSetAtom(dispatchBottomPanelAtomFamily(scopeKey));
	const setConfirmDialog = useSetAtom(confirmDialogAtom);

	const openComponent = useCallback(
		(definition: BottomPanelComponentDefinition, leafId?: string) => {
			if (!canOpenBottomPanelComponent(state, definition)) return;
			dispatch({
				type: "open-tab",
				tabId: newId("tab"),
				componentId: definition.id,
				newLeafId: newId("leaf"),
				leafId,
			});
		},
		[state, dispatch],
	);

	const commitCloseTabs = useCallback(
		(tabIds: readonly string[], stopGuardedIds?: ReadonlySet<string>) => {
			if (tabIds.length === 0) return;
			const currentRoot = store.get(bottomPanelStateAtomFamily(scopeKey)).root;
			const foundTabs = tabIds
				.map((tabId) => findBottomPanelTab(currentRoot, tabId)?.tab)
				.filter((tab): tab is NonNullable<typeof tab> => tab !== undefined);

			if (tabIds.length === 1 && tabIds[0]) {
				dispatch({ type: "close-tab", tabId: tabIds[0] });
			} else {
				dispatch({ type: "close-tabs", tabIds });
			}

			for (const tab of foundTabs) {
				if (tab.componentId === TERMINAL_PANEL_ID) {
					void window.vetta?.terminal?.closeBySessionKey?.(tab.tabId);
					continue;
				}
				if (tab.componentId !== EXTERNAL_INVOCATION_COMPONENT_ID) continue;
				releaseExternalInvocationTerminal(tab.tabId);
				if (stopGuardedIds?.has(tab.tabId)) {
					const payload = tab.payload as ExternalInvocationPanelPayload | undefined;
					void window.vetta?.externalInvocations?.stop(payload?.invocationId ?? tab.tabId);
				}
			}
		},
		[dispatch, scopeKey, store],
	);

	const closeTabs = useCallback(
		(tabIds: readonly string[], reason: BottomPanelCloseReason = "user-close-tab") => {
			if (tabIds.length === 0) return;
			void (async () => {
				const guards = store.get(bottomPanelCloseGuardsAtom);
				const outcome = await resolveBatchCloseDecision({
					tabIds,
					guards,
					reason,
					fallbackConfirm: {
						title: t("bottomPanel.closeConfirm.title"),
						message: t("bottomPanel.closeConfirm.message"),
						confirmLabel: t("bottomPanel.closeConfirm.confirm"),
					},
					formatBatchConfirm: ({ totalCount, guardedCount }) => ({
						title: t("bottomPanel.closeBatchConfirm.title", { count: totalCount }),
						message: t("bottomPanel.closeBatchConfirm.message", { running: guardedCount }),
						confirmLabel: t("bottomPanel.closeBatchConfirm.confirm"),
						destructive: true,
					}),
				});
				if (outcome.kind === "noop") return;
				if (outcome.kind === "close") {
					commitCloseTabs(outcome.tabIds);
					return;
				}
				const guardedSet = new Set(outcome.guardedTabIds);
				setConfirmDialog({
					title: outcome.confirm.title,
					message: outcome.confirm.message,
					confirmLabel: outcome.confirm.confirmLabel,
					cancelLabel: outcome.confirm.cancelLabel,
					variant: outcome.confirm.destructive ? "danger" : "default",
					onConfirm: () => {
						setConfirmDialog(null);
						commitCloseTabs(outcome.tabIds, guardedSet);
					},
					onCancel: () => setConfirmDialog(null),
				});
			})();
		},
		[commitCloseTabs, setConfirmDialog, store, t],
	);

	const closeTab = useCallback(
		(tabId: string, reason: BottomPanelCloseReason = "user-close-tab") => {
			closeTabs([tabId], reason);
		},
		[closeTabs],
	);

	const closeLeaf = useCallback(
		(leafId: string) => {
			const leaf = collectBottomPanelLeaves(store.get(bottomPanelStateAtomFamily(scopeKey)).root).find(
				(entry) => entry.id === leafId,
			);
			if (!leaf) return;
			closeTabs(leaf.tabs.map((tab) => tab.tabId));
		},
		[closeTabs, scopeKey, store],
	);

	const closeOtherTabsInLeaf = useCallback(
		(leafId: string, keepTabId: string) => {
			const leaf = collectBottomPanelLeaves(store.get(bottomPanelStateAtomFamily(scopeKey)).root).find(
				(entry) => entry.id === leafId,
			);
			if (!leaf) return;
			closeTabs(leaf.tabs.filter((tab) => tab.tabId !== keepTabId).map((tab) => tab.tabId));
		},
		[closeTabs, scopeKey, store],
	);

	const closeOtherLeaves = useCallback(
		(keepLeafId: string) => {
			const leaves = collectBottomPanelLeaves(store.get(bottomPanelStateAtomFamily(scopeKey)).root);
			const targetIds = leaves
				.filter((leaf) => leaf.id !== keepLeafId)
				.flatMap((leaf) => leaf.tabs.map((tab) => tab.tabId));
			closeTabs(targetIds);
		},
		[closeTabs, scopeKey, store],
	);

	const closeFinishedTabs = useCallback(() => {
		const tabs = collectBottomPanelTabs(store.get(bottomPanelStateAtomFamily(scopeKey)).root);
		closeTabs(tabs.filter(isFinishedExternalInvocation).map((tab) => tab.tabId));
	}, [closeTabs, scopeKey, store]);

	const closeAllTabs = useCallback(() => {
		const tabs = collectBottomPanelTabs(store.get(bottomPanelStateAtomFamily(scopeKey)).root);
		closeTabs(
			tabs.map((tab) => tab.tabId),
			"user-close-panel",
		);
	}, [closeTabs, scopeKey, store]);

	/**
	 * 分屏：格子里有多个 tab 就把当前那个搬过去（用户多半想并排看这两个）；
	 * 只有一个 tab 就在新格子里再开一个同类实例——搬走会把源格子搬空，等于没分。
	 */
	const splitLeaf = useCallback(
		(leafId: string, direction: BottomPanelSplitDirection) => {
			const leaf = collectBottomPanelLeaves(state.root).find((entry) => entry.id === leafId);
			if (!leaf) return;
			const activeTabId = leaf.activeTabId ?? leaf.tabs[0]?.tabId;
			if (!activeTabId) return;

			let content: BottomPanelSplitContent;
			if (leaf.tabs.length >= 2) {
				content = { kind: "move-tab", tabId: activeTabId };
			} else {
				const source = leaf.tabs[0];
				if (!source) return;
				const definition = definitions.find((entry) => entry.id === source.componentId);
				if (!definition || !canOpenBottomPanelComponent(state, definition)) return;
				content = { kind: "new-tab", tabId: newId("tab"), componentId: source.componentId };
			}

			dispatch({
				type: "split-leaf",
				leafId,
				direction,
				newLeafId: newId("leaf"),
				newGroupId: newId("group"),
				content,
			});
		},
		[state, definitions, dispatch],
	);

	return {
		openComponent,
		activateTab: useCallback((tabId: string) => dispatch({ type: "activate-tab", tabId }), [dispatch]),
		focusLeaf: useCallback((leafId: string) => dispatch({ type: "focus-leaf", leafId }), [dispatch]),
		closeTab,
		closeLeaf,
		closeOtherTabsInLeaf,
		closeOtherLeaves,
		closeFinishedTabs,
		closeAllTabs,
		splitLeaf,
		moveTab: useCallback(
			(tabId: string, targetLeafId: string, targetIndex: number) =>
				dispatch({ type: "move-tab", tabId, targetLeafId, targetIndex }),
			[dispatch],
		),
	};
}
