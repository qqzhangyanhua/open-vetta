import type { ConversationAgentMessageViewModel } from "@shared/conversation";
import type { ChatConversationItem, ToolCallBlock } from "@shared/store/atoms";
import { extractResultText } from "./message-text";
import {
	extractToolAudioPreviews,
	extractToolCards,
	extractToolImagePreviews,
	extractToolMcpApp,
	extractToolUiDetails,
} from "./tool-result-details";

export { toChatErrorDetails } from "./chat-error-details";
export { messageToBlocks } from "./history-blocks";
export type { HistoryChatFold } from "./history-chat-fold";
export { createHistoryChatFold } from "./history-chat-fold";
export { fullHistoryToChat, historyToChat } from "./history-to-chat";
export {
	extractResultText,
	extractText,
	isSystemAttachmentPath,
	isUserImageFile,
	isUserMessageAttachmentPath,
	parseUserPrefixes,
	toMentionedFilesFromPrefixes,
} from "./message-text";
export { nextId, turnStatsCache } from "./streaming-state";
export {
	extractToolAudioPreviews,
	extractToolCards,
	extractToolImagePreview,
	extractToolImagePreviews,
	extractToolMcpApp,
	extractToolUiDetails,
} from "./tool-result-details";

/** Index of the assistant message that owns `toolCallId`, searching newest first. */
export function findToolCallMessageIndex(items: readonly ChatConversationItem[], toolCallId: string): number {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (
			item.kind === "agent" &&
			item.blocks.some((block) => block.type === "tool_call" && block.toolCallId === toolCallId)
		)
			return index;
	}
	return -1;
}

/** Record tool.start on one assistant message; returns the same object when nothing changes. */
export function withToolCallStarted(
	message: ConversationAgentMessageViewModel,
	toolCallId: string,
	toolName: string,
	args: Record<string, unknown>,
	startedAt?: number,
): ConversationAgentMessageViewModel {
	const blocks = [...message.blocks];
	// The block usually exists already from the streamed assistant tool call.
	const existing = blocks.findIndex((b) => b.type === "tool_call" && b.toolCallId === toolCallId);
	if (existing !== -1) {
		const block = blocks[existing] as ToolCallBlock;
		const argsChanged = Object.keys(args).length > 0 && block.args !== args;
		const startedAtChanged = startedAt !== undefined && block.startedAt === undefined;
		if (!argsChanged && !startedAtChanged) return message;
		blocks[existing] = {
			...block,
			args: argsChanged ? args : block.args,
			startedAt: startedAtChanged ? startedAt : block.startedAt,
		};
		return { ...message, blocks };
	}
	blocks.push({
		type: "tool_call",
		toolCallId,
		toolName,
		args,
		status: "pending",
		startedAt,
	});
	return { ...message, blocks };
}

/** Record tool.end on one assistant message; returns the same object when the call is absent. */
export function withToolCallEnded(
	message: ConversationAgentMessageViewModel,
	toolCallId: string,
	result: unknown,
	isError: boolean,
	timing?: { startedAt: number; durationMs: number; phases: Array<{ label: string; atMs: number }> },
): ConversationAgentMessageViewModel {
	const blockIdx = message.blocks.findIndex((b) => b.type === "tool_call" && b.toolCallId === toolCallId);
	if (blockIdx === -1) return message;
	const imagePreviews = extractToolImagePreviews(result, undefined);
	const blocks = [...message.blocks];
	const block = blocks[blockIdx] as ToolCallBlock;
	blocks[blockIdx] = {
		...block,
		status: isError ? "error" : "success",
		result: extractResultText(result),
		imagePreview: imagePreviews[0],
		imagePreviews,
		audioPreviews: extractToolAudioPreviews(result, undefined),
		mcpApp: extractToolMcpApp(result, undefined),
		uiDetails: extractToolUiDetails(result, undefined),
		cards: extractToolCards(result, undefined),
		isError,
		startedAt: timing?.startedAt ?? block.startedAt,
		durationMs: timing?.durationMs ?? block.durationMs,
		phases: timing?.phases ?? block.phases,
		// Clear currentPhase — execution is over, the badge is no longer "live".
		currentPhase: undefined,
	};
	return { ...message, blocks };
}

/**
 * Record tool.phase on one assistant message: append a phase boundary and mark it
 * as the live "currentPhase" for header display. Both are out-of-band metadata —
 * never sent to the LLM.
 */
export function withToolCallPhase(
	message: ConversationAgentMessageViewModel,
	toolCallId: string,
	label: string,
	atMs: number,
): ConversationAgentMessageViewModel {
	const blockIdx = message.blocks.findIndex((b) => b.type === "tool_call" && b.toolCallId === toolCallId);
	if (blockIdx === -1) return message;
	const blocks = [...message.blocks];
	const block = blocks[blockIdx] as ToolCallBlock;
	blocks[blockIdx] = {
		...block,
		phases: [...(block.phases ?? []), { label, atMs }],
		currentPhase: label,
	};
	return { ...message, blocks };
}
