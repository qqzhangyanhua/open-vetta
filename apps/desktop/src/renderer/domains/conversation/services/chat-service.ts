// Re-export hub — 实现按职责拆在同目录的子模块里，引用方继续从这里导入。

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
export { findToolCallMessageIndex, withToolCallEnded, withToolCallPhase, withToolCallStarted } from "./tool-call-items";
export {
	extractToolAudioPreviews,
	extractToolCards,
	extractToolImagePreview,
	extractToolImagePreviews,
	extractToolMcpApp,
	extractToolUiDetails,
} from "./tool-result-details";
