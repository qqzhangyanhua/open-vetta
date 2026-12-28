import {
	type BottomPanelSessionState,
	collectBottomPanelLeaves,
	EXTERNAL_INVOCATION_COMPONENT_ID,
	type ExternalInvocationPanelPayload,
} from "@shared/store/bottom-panel-layout";

export interface RecipientPanelTransition {
	readonly activateTabId?: string;
	readonly filled: boolean;
}

function readExternalPayload(payload: unknown): ExternalInvocationPanelPayload | null {
	if (typeof payload !== "object" || payload === null || !("invocationId" in payload) || !("status" in payload)) {
		return null;
	}
	return payload as ExternalInvocationPanelPayload;
}

/**
 * 决策「发给」接收方变化时，底部面板应切到哪个 tab、是否铺满主区：
 *
 * - 切回 penguin：退出全屏，回到对话流与输入栏。
 * - 挂着历史续跑胶囊：保持对话视图，让用户在输入栏看到胶囊并输入指令。
 * - 切到某个外部 Agent：
 *   1. 若面板里已有该 Agent 运行中的终端，激活并全屏直达；
 *   2. 若当前本就在全屏态且面板里有该 Agent 已结束的终端，切到该 tab 保持全屏；
 *   3. 若面板里还没有该 Agent 的终端，退出全屏露出输入栏（切好「发给该 Agent」），
 *      绝不把其他 Agent（如已结束的 codex）强行铺满全屏，也不把空屏铺满吞掉输入框。
 */
export function resolveRecipientPanelTransition(input: {
	readonly recipient: string;
	readonly panel: BottomPanelSessionState;
	readonly hasHistoryResume: boolean;
	readonly currentlyFilled: boolean;
}): RecipientPanelTransition {
	if (input.recipient === "penguin" || input.hasHistoryResume) {
		return { filled: false };
	}
	const tabs = collectBottomPanelLeaves(input.panel.root).flatMap((leaf) => leaf.tabs);
	let runningMatch: string | undefined;
	let finishedMatch: string | undefined;
	for (const tab of tabs) {
		if (tab.componentId !== EXTERNAL_INVOCATION_COMPONENT_ID) continue;
		const payload = readExternalPayload(tab.payload);
		if (!payload || payload.agentId !== input.recipient) continue;
		if (payload.status === "running") {
			runningMatch = tab.tabId;
			break;
		}
		finishedMatch = tab.tabId;
	}
	if (runningMatch) {
		return { activateTabId: runningMatch, filled: true };
	}
	if (input.currentlyFilled && finishedMatch) {
		return { activateTabId: finishedMatch, filled: true };
	}
	return { filled: false };
}

/** 读取当前激活 tab 归属的外部 Agent ID（仅当激活 tab 为外部调用终端时有值）。 */
export function activeExternalAgentIdOfPanel(panel: BottomPanelSessionState): string | null {
	const activeLeaf = collectBottomPanelLeaves(panel.root).find((leaf) => leaf.id === panel.activeLeafId);
	if (!activeLeaf) return null;
	const activeTab = activeLeaf.tabs.find((tab) => tab.tabId === activeLeaf.activeTabId);
	if (!activeTab || activeTab.componentId !== EXTERNAL_INVOCATION_COMPONENT_ID) return null;
	return readExternalPayload(activeTab.payload)?.agentId ?? null;
}
