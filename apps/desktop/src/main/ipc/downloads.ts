import type { WebContents } from "electron";
import type { DownloadStartParams } from "../../preload/api-types/downloads.js";
import { DOWNLOAD_CHANNELS } from "../../shared/downloads-ipc.js";
import { sendIpc } from "../../shared/ipc-contract.js";
import { getDesktopDownloadService } from "../downloads/download-service.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export { DOWNLOAD_CHANNELS };

function requireDownloadId(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) {
		throw new Error("downloads: id must be a non-empty string");
	}
	return value;
}

function requireStartParams(value: unknown): DownloadStartParams {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("downloads: start params must be an object");
	}
	const params = value as Record<string, unknown>;
	if (typeof params.url !== "string" || !params.url.trim()) {
		throw new Error("downloads: url must be a non-empty string");
	}
	return params as unknown as DownloadStartParams;
}

export function registerDownloadsIpc(webContents: WebContents): () => void {
	const downloads = getDesktopDownloadService();
	const detachEventSink = downloads.attachEventSink((event) => {
		if (!webContents.isDestroyed()) sendIpc(webContents, DOWNLOAD_CHANNELS.EVENT, event);
	});

	return composeDisposers(
		detachEventSink,
		handleIpc(DOWNLOAD_CHANNELS.START, (_event, params) => downloads.start(requireStartParams(params))),
		handleIpc(DOWNLOAD_CHANNELS.PAUSE, (_event, id) => downloads.pause(requireDownloadId(id))),
		handleIpc(DOWNLOAD_CHANNELS.RESUME, (_event, id) => downloads.resume(requireDownloadId(id))),
		handleIpc(DOWNLOAD_CHANNELS.CANCEL, (_event, id) => downloads.cancel(requireDownloadId(id))),
		handleIpc(DOWNLOAD_CHANNELS.REMOVE, (_event, id, deleteFile) =>
			downloads.remove(requireDownloadId(id), deleteFile === true),
		),
		handleIpc(DOWNLOAD_CHANNELS.LIST, () => downloads.list()),
		handleIpc(DOWNLOAD_CHANNELS.OPEN_FILE, (_event, id) => downloads.openFile(requireDownloadId(id))),
		handleIpc(DOWNLOAD_CHANNELS.SHOW_IN_FOLDER, (_event, id) => downloads.showInFolder(requireDownloadId(id))),
		handleIpc(DOWNLOAD_CHANNELS.GET_DEFAULT_DIR, () => downloads.getDefaultDir()),
	);
}
