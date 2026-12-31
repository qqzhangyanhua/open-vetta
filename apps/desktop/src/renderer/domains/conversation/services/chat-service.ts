import {
	type ConversationAgentMessageViewModel,
	createConversationAgentMessage,
	createConversationUserMessage,
	withRequestedAt,
} from "@shared/conversation";
import type { ChatConversationItem, ToolCallBlock } from "@shared/store/atoms";
import type { Usage } from "@vetta/ai";
import type { HistoryEntry, PromptResourceRef } from "@vetta/runtime-core";
import { toChatErrorDetails } from "./chat-error-details";
import { createDeferredHistoryErrors, messageToBlocks } from "./history-blocks";
import { createHistoryChatFold } from "./history-chat-fold";
import { extractResultText, extractText, parseUserPrefixes, toMentionedFilesFromPrefixes } from "./message-text";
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

/**
 * Convert history messages (user, assistant, toolResult) into ChatMessages.
 * Tool results are merged into their corresponding tool_call blocks.
 */
export function historyToChat(
	history: Array<{
		role: string;
		content: unknown;
		timestamp?: number;
		toolCallId?: string;
		toolName?: string;
		isError?: boolean;
		errorMessage?: string;
		stopReason?: string;
		details?: unknown;
		provider?: string;
		model?: string;
		usage?: Usage;
	}>,
): ChatConversationItem[] {
	const messages: ChatConversationItem[] = [];
	const toolCallIndex = new Map<string, ToolCallBlock>();
	const historyErrors = createDeferredHistoryErrors();

	/** Get or create the current assistant message to accumulate blocks into. */
	function currentAssistant(): ConversationAgentMessageViewModel {
		const last = messages.at(-1);
		if (last?.kind === "agent") return last;
		const msg = createConversationAgentMessage({
			id: `hist-asst-${messages.length}`,
			text: "",
			blocks: [],
		});
		messages.push(msg);
		return msg;
	}

	for (const m of history) {
		if (m.role === "user") {
			historyErrors.flush();
			const text = extractText(m.content);
			const parsedUser = parseUserPrefixes(text);
			const legacyPromptRef: PromptResourceRef | undefined =
				parsedUser.skillName && parsedUser.skillType
					? { kind: parsedUser.skillType, name: parsedUser.skillName }
					: undefined;
			const userMsg = createConversationUserMessage({
				id: `hist-user-${messages.length}`,
				text,
				promptRef: legacyPromptRef,
				// Only absolute (panel/system) prefixes; hand-typed @text stays in body.
				// Exclude image-cache so system images/appshot don't become file badges.
				mentionedFiles: toMentionedFilesFromPrefixes(parsedUser.files),
				timestamp: m.timestamp,
			});
			messages.push(userMsg);
		} else if (m.role === "assistant") {
			if (m.stopReason !== "error" && m.stopReason !== "aborted") historyErrors.recover();
			// Merge consecutive assistant messages into one (same agent turn)
			const target = currentAssistant();
			if (target.timestamp === undefined) target.timestamp = m.timestamp;
			if (m.usage) target.usages = [...(target.usages ?? []), m.usage];
			const blocks = withRequestedAt(
				messageToBlocks(m.content, m.stopReason === "aborted" ? "cancelled" : "success", {
					id: target.id,
					startIndex: target.blocks!.length,
				}),
				m.timestamp,
			);
			for (const b of blocks) {
				if (b.type === "tool_call") toolCallIndex.set(b.toolCallId, b);
			}
			target.blocks!.push(...blocks);
			// Accumulate text
			const text = extractText(m.content);
			if (text) target.text = target.text ? `${target.text}\n${text}` : text;
			// Handle error messages (e.g. provider 404)
			if (m.stopReason === "error" && m.errorMessage) {
				historyErrors.defer({
					target,
					message: m.errorMessage,
					details: toChatErrorDetails({ details: m.details, provider: m.provider, modelId: m.model }),
				});
			}
		} else if (m.role === "toolResult" && m.toolCallId) {
			const block = toolCallIndex.get(String(m.toolCallId));
			if (block) {
				block.result = extractText(m.content);
				block.imagePreviews = extractToolImagePreviews(m.content, m.details);
				block.imagePreview = block.imagePreviews[0];
				block.audioPreviews = extractToolAudioPreviews(m.content, m.details);
				block.mcpApp = extractToolMcpApp(m.content, m.details);
				block.uiDetails = extractToolUiDetails(m.content, m.details);
				block.cards = extractToolCards(m.content, m.details);
				block.isError = m.isError === true;
				block.status = m.isError ? "error" : "success";
				block.endedAt = m.timestamp;
			}
		}
	}
	historyErrors.flush();
	return messages;
}

/**
 * Convert full history entries (including compaction boundaries) into ChatMessages.
 * Unlike historyToChat, this preserves the complete conversation across compactions.
 */
export function fullHistoryToChat(entries: readonly HistoryEntry[]): ChatConversationItem[] {
	const fold = createHistoryChatFold();
	for (const entry of entries) fold.push(entry);
	return fold.view();
}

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
