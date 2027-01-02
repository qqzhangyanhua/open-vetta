import type { IpcRenderer } from "electron";
import { EXTERNAL_APPS_CHANNELS } from "../../shared/external-apps.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc } from "./helper.js";

export function createExternalAppsApi(ipc: IpcRenderer): Pick<DesktopApi, "externalApps"> {
	return {
		externalApps: {
			list: (options) => invokeIpc(ipc, EXTERNAL_APPS_CHANNELS.list, options),
			open: (request) => invokeIpc(ipc, EXTERNAL_APPS_CHANNELS.open, request),
		},
	};
}
