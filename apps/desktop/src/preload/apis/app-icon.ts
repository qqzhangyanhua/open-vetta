import type { IpcRenderer } from "electron";
import type { AppIconId } from "../../shared/app-icon.js";
import { APP_ICON_CHANNELS } from "../../shared/app-icon-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createAppIconApi(ipc: IpcRenderer): Pick<DesktopApi, "appIcon"> {
	return {
		appIcon: {
			get: () => invokeIpc(ipc, APP_ICON_CHANNELS.GET),
			set: (id: AppIconId) => invokeIpc(ipc, APP_ICON_CHANNELS.SET, id),
			onChanged: (handler) => onIpc(ipc, APP_ICON_CHANNELS.CHANGED, handler),
		},
	};
}
