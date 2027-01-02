import type { IpcRenderer } from "electron";
import { PROJECT_CLONE_CHANNELS } from "../../shared/project-clone-ipc.js";
import { PROJECT_EXPORT_CHANNELS } from "../../shared/project-export-ipc.js";
import { SPACES_CHANNELS } from "../../shared/spaces-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

const CHANNELS = {
	LIST: "vetta:projects:list",
	CREATE: "vetta:projects:create",
	OPEN: "vetta:projects:open",
	RENAME: "vetta:projects:rename",
	ARCHIVE: "vetta:projects:archive",
	UNARCHIVE: "vetta:projects:unarchive",
	REMOVE: "vetta:projects:remove",
} as const;

export function createProjectApi(ipc: IpcRenderer): Pick<DesktopApi, "project"> {
	return {
		project: {
			export: (projectDir) => invokeIpc(ipc, PROJECT_EXPORT_CHANNELS.EXPORT, projectDir),
			import: () => invokeIpc(ipc, PROJECT_EXPORT_CHANNELS.IMPORT),
			clone: (input) => invokeIpc(ipc, PROJECT_CLONE_CHANNELS.CLONE, input),
			cancelClone: (requestId) => invokeIpc(ipc, PROJECT_CLONE_CHANNELS.CANCEL, requestId),
			readMeta: (projectDir) => invokeIpc(ipc, PROJECT_EXPORT_CHANNELS.READ_META, projectDir),
			list: () => ipc.invoke(CHANNELS.LIST),
			create: (input) => ipc.invoke(CHANNELS.CREATE, input),
			open: (input) => ipc.invoke(CHANNELS.OPEN, input),
			rename: (input) => ipc.invoke(CHANNELS.RENAME, input),
			archive: (path) => ipc.invoke(CHANNELS.ARCHIVE, path),
			unarchive: (path) => ipc.invoke(CHANNELS.UNARCHIVE, path),
			remove: (path) => ipc.invoke(CHANNELS.REMOVE, path),
			syncSpaces: (request) => invokeIpc(ipc, SPACES_CHANNELS.SYNC, request),
			saveSpaces: (data) => invokeIpc(ipc, SPACES_CHANNELS.SAVE, data),
			onSpacesChanged: (handler) => onIpc(ipc, SPACES_CHANNELS.CHANGED, handler),
		},
	};
}
