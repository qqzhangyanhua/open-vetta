import type { UserMessageClipboardWriteRequest } from "../../shared/clipboard.js";
import { CLIPBOARD_CHANNELS } from "../../shared/clipboard-ipc.js";
import { writeClipboardImage } from "../clipboard/image-clipboard.js";
import { pasteUserMessageClipboard, writeUserMessageClipboard } from "../clipboard/user-message-clipboard.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

function isUserMessageClipboardWriteRequest(value: unknown): value is UserMessageClipboardWriteRequest {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as { text?: unknown; images?: unknown };
	return (
		typeof candidate.text === "string" &&
		Array.isArray(candidate.images) &&
		candidate.images.every((image) => {
			if (typeof image !== "object" || image === null) return false;
			const source = image as { kind?: unknown; dataUrl?: unknown; path?: unknown };
			return (
				(source.kind === "data-url" &&
					typeof source.dataUrl === "string" &&
					source.dataUrl.startsWith("data:image/")) ||
				(source.kind === "file-path" && typeof source.path === "string" && source.path.trim().length > 0)
			);
		})
	);
}

/**
 * System clipboard writes that the renderer cannot do reliably. Text goes
 * through `navigator.clipboard.writeText` in the renderer; images need the
 * native clipboard because `ClipboardItem` support varies by platform.
 */
export function registerClipboardIpc(): () => void {
	return composeDisposers(
		handleIpc(CLIPBOARD_CHANNELS.WRITE_IMAGE, async (_event, dataUrl) => {
			if (typeof dataUrl !== "string") throw new Error("Invalid image data URL");
			writeClipboardImage(dataUrl);
		}),
		handleIpc(CLIPBOARD_CHANNELS.WRITE_USER_MESSAGE, async (_event, request) => {
			if (!isUserMessageClipboardWriteRequest(request)) {
				throw new Error("Invalid user message clipboard request");
			}
			await writeUserMessageClipboard(request);
		}),
		handleIpc(CLIPBOARD_CHANNELS.PASTE_USER_MESSAGE, async (_event, sessionId) => {
			if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
				throw new Error("Invalid clipboard image cache session");
			}
			return pasteUserMessageClipboard(sessionId);
		}),
	);
}
