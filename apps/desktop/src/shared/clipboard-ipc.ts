import type { UserMessageClipboardPasteResult, UserMessageClipboardWriteRequest } from "./clipboard.js";
import { invokeChannel } from "./ipc-contract.js";

/** 原生剪贴板读写模块的 IPC 合同（ADR-0198）。 */
export const CLIPBOARD_CHANNELS = {
	WRITE_IMAGE: invokeChannel<[dataUrl: string], void>("vetta:clipboard:write-image"),
	WRITE_USER_MESSAGE: invokeChannel<[request: UserMessageClipboardWriteRequest], void>(
		"vetta:clipboard:write-user-message",
	),
	PASTE_USER_MESSAGE: invokeChannel<[sessionId: string], UserMessageClipboardPasteResult | null>(
		"vetta:clipboard:paste-user-message",
	),
} as const;
