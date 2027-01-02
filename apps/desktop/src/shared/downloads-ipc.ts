import type { DownloadEvent, DownloadItem, DownloadStartParams } from "../preload/api-types/downloads.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

export const DOWNLOAD_CHANNELS = {
	START: invokeChannel<[params: DownloadStartParams], DownloadItem>("vetta:downloads:start"),
	PAUSE: invokeChannel<[id: string], void>("vetta:downloads:pause"),
	RESUME: invokeChannel<[id: string], void>("vetta:downloads:resume"),
	CANCEL: invokeChannel<[id: string], void>("vetta:downloads:cancel"),
	REMOVE: invokeChannel<[id: string, deleteFile: boolean], void>("vetta:downloads:remove"),
	LIST: invokeChannel<[], DownloadItem[]>("vetta:downloads:list"),
	OPEN_FILE: invokeChannel<[id: string], void>("vetta:downloads:open-file"),
	SHOW_IN_FOLDER: invokeChannel<[id: string], void>("vetta:downloads:show-in-folder"),
	GET_DEFAULT_DIR: invokeChannel<[], string>("vetta:downloads:get-default-dir"),
	EVENT: eventChannel<[event: DownloadEvent]>("vetta:downloads:event"),
} as const;
