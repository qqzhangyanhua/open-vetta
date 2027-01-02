import type { IpcRenderer } from "electron";
import { PET_CHANNELS } from "../../shared/pet-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createPetApi(ipc: IpcRenderer): Pick<DesktopApi, "pet"> {
	return {
		pet: {
			getConfig: () => invokeIpc(ipc, PET_CHANNELS.GET_CONFIG),
			setConfig: (patch) => invokeIpc(ipc, PET_CHANNELS.SET_CONFIG, patch),
			onConfigChanged: (listener) => onIpc(ipc, PET_CHANNELS.CONFIG_CHANGED, listener),
			show: () => invokeIpc(ipc, PET_CHANNELS.SHOW),
			hide: () => invokeIpc(ipc, PET_CHANNELS.HIDE),
			setAction: (actionId) => invokeIpc(ipc, PET_CHANNELS.SET_ACTION, actionId),
			getDecorations: () => invokeIpc(ipc, PET_CHANNELS.GET_DECORATIONS),
			getActionVideos: () => invokeIpc(ipc, PET_CHANNELS.GET_ACTION_VIDEOS),
		},
	};
}
