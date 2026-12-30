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

/** 当前会话底部面板里是否已经有归属该外部 Agent 的标签（兼容历史多标签会话）。 */
export function hasExternalInvocationTabForAgent(panel: BottomPanelSessionState | null, agentId: string): boolean {
	if (!panel?.root) return false;
	for (const leaf of collectBottomPanelLeaves(panel.root)) {
		for (const tab of leaf.tabs) {
			if (tab.componentId !== EXTERNAL_INVOCATION_COMPONENT_ID) continue;
			if (readExternalPayload(tab.payload)?.agentId === agentId) return true;
		}
	}
	return false;
}

/**
 * 判断在已有 Vetta 会话中发起一次外部 Agent 调用时，是否应该新建独立的 Vetta 会话，
 * 而不是把新的外部调用塞进当前会话的底部面板标签栏：
 *
 * - 显式要求「开新会话」→ 新建；
 * - 当前会话已有内置 Vetta 对话消息 → 新建（避免把内置与外部 Agent 混成同一条）；
 * - 当前会话已有其他外部 Agent 的标签或历史归属 → 新建（每个外部 Agent 对话独立成条）；
 * - 当前会话尚为空，或原本就属于同一个外部 Agent 且正在续接 → 留在原会话。
 */
export function shouldForkExternalAgentSession(input: {
	readonly targetAgentId: string;
	readonly hasConversationMessages: boolean;
	readonly panel: BottomPanelSessionState | null;
	readonly recordedAgentId: string | null;
	readonly explicitNewSession?: boolean;
}): boolean {
	if (input.targetAgentId === "penguin") return false;
	if (input.explicitNewSession) return true;
	if (input.hasConversationMessages) return true;
	if (input.recordedAgentId !== null && input.recordedAgentId !== input.targetAgentId) return true;
	if (input.panel?.root) {
		for (const leaf of collectBottomPanelLeaves(input.panel.root)) {
			for (const tab of leaf.tabs) {
				if (tab.componentId !== EXTERNAL_INVOCATION_COMPONENT_ID) continue;
				const tabAgentId = readExternalPayload(tab.payload)?.agentId;
				if (tabAgentId && tabAgentId !== input.targetAgentId) return true;
			}
		}
	}
	return false;
}
