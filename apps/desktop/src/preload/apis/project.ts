import type { IpcRenderer } from "electron";
import { PROJECT_CLONE_CHANNELS } from "../../shared/project-clone-ipc.js";
import { PROJECT_EXPORT_CHANNELS } from "../../shared/project-export-ipc.js";
import { PROJECTS_CHANNELS } from "../../shared/projects-ipc.js";
import { SPACES_CHANNELS } from "../../shared/spaces-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createProjectApi(ipc: IpcRenderer): Pick<DesktopApi, "project"> {
	return {
		project: {
			export: (projectDir) => invokeIpc(ipc, PROJECT_EXPORT_CHANNELS.EXPORT, projectDir),
			import: () => invokeIpc(ipc, PROJECT_EXPORT_CHANNELS.IMPORT),
			clone: (input) => invokeIpc(ipc, PROJECT_CLONE_CHANNELS.CLONE, input),
			cancelClone: (requestId) => invokeIpc(ipc, PROJECT_CLONE_CHANNELS.CANCEL, requestId),
			readMeta: (projectDir) => invokeIpc(ipc, PROJECT_EXPORT_CHANNELS.READ_META, projectDir),
			list: () => invokeIpc(ipc, PROJECTS_CHANNELS.LIST),
			create: (input) => invokeIpc(ipc, PROJECTS_CHANNELS.CREATE, input),
			open: (input) => invokeIpc(ipc, PROJECTS_CHANNELS.OPEN, input),
			rename: (input) => invokeIpc(ipc, PROJECTS_CHANNELS.RENAME, input),
			archive: (path) => invokeIpc(ipc, PROJECTS_CHANNELS.ARCHIVE, path),
			unarchive: (path) => invokeIpc(ipc, PROJECTS_CHANNELS.UNARCHIVE, path),
			remove: (path) => invokeIpc(ipc, PROJECTS_CHANNELS.REMOVE, path),
			syncSpaces: (request) => invokeIpc(ipc, SPACES_CHANNELS.SYNC, request),
			saveSpaces: (data) => invokeIpc(ipc, SPACES_CHANNELS.SAVE, data),
			onSpacesChanged: (handler) => onIpc(ipc, SPACES_CHANNELS.CHANGED, handler),
		},
	};
}
