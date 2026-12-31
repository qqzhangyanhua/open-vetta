import type { ConversationAgentMessageViewModel } from "@shared/conversation";
import { createConversationAgentMessage, createConversationUserMessage, withRequestedAt } from "@shared/conversation";
import type { ChatConversationItem, ToolCallBlock } from "@shared/store/atoms";
import type { Usage } from "@vetta/ai";
import type { HistoryEntry, PromptResourceRef } from "@vetta/runtime-core";
import { toChatErrorDetails } from "./chat-error-details";
import { createDeferredHistoryErrors, messageToBlocks } from "./history-blocks";
import { createHistoryChatFold } from "./history-chat-fold";
import { extractText, parseUserPrefixes, toMentionedFilesFromPrefixes } from "./message-text";
import {
	extractToolAudioPreviews,
	extractToolCards,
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
