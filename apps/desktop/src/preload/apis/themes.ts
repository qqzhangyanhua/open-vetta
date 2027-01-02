import type { IpcRenderer } from "electron";
import { THEMES_CHANNELS } from "../../shared/themes-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createThemesApi(ipc: IpcRenderer): Pick<DesktopApi, "themes"> {
	return {
		themes: {
			list: () => invokeIpc(ipc, THEMES_CHANNELS.LIST),
			storage: {
				getAll: (themeId) => invokeIpc(ipc, THEMES_CHANNELS.STORAGE_GET_ALL, themeId),
				set: (themeId, key, value) => invokeIpc(ipc, THEMES_CHANNELS.STORAGE_SET, themeId, key, value),
				remove: (themeId, key) => invokeIpc(ipc, THEMES_CHANNELS.STORAGE_REMOVE, themeId, key),
				clear: (themeId) => invokeIpc(ipc, THEMES_CHANNELS.STORAGE_CLEAR, themeId),
				onChanged: (handler) => onIpc(ipc, THEMES_CHANNELS.STORAGE_CHANGED, handler),
			},
		},
	};
}
