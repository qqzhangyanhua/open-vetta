import type { IpcRenderer } from "electron";
import { DOWNLOAD_CHANNELS } from "../../shared/downloads-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createDownloadsApi(ipc: IpcRenderer): Pick<DesktopApi, "downloads"> {
	return {
		downloads: {
			start: (params) => invokeIpc(ipc, DOWNLOAD_CHANNELS.START, params),
			pause: (id) => invokeIpc(ipc, DOWNLOAD_CHANNELS.PAUSE, id),
			resume: (id) => invokeIpc(ipc, DOWNLOAD_CHANNELS.RESUME, id),
			cancel: (id) => invokeIpc(ipc, DOWNLOAD_CHANNELS.CANCEL, id),
			remove: (id, deleteFile) => invokeIpc(ipc, DOWNLOAD_CHANNELS.REMOVE, id, deleteFile),
			list: () => invokeIpc(ipc, DOWNLOAD_CHANNELS.LIST),
			openFile: (id) => invokeIpc(ipc, DOWNLOAD_CHANNELS.OPEN_FILE, id),
			showInFolder: (id) => invokeIpc(ipc, DOWNLOAD_CHANNELS.SHOW_IN_FOLDER, id),
			getDefaultDir: () => invokeIpc(ipc, DOWNLOAD_CHANNELS.GET_DEFAULT_DIR),
			onEvent: (handler) => onIpc(ipc, DOWNLOAD_CHANNELS.EVENT, handler),
		},
	};
}
