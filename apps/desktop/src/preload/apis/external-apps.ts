import type { IpcRenderer } from "electron";
import { EXTERNAL_APPS_CHANNELS } from "../../shared/external-apps.js";
import type { DesktopApi } from "../api.js";

export function createExternalAppsApi(ipc: IpcRenderer): Pick<DesktopApi, "externalApps"> {
	return {
		externalApps: {
			list: (options) => ipc.invoke(EXTERNAL_APPS_CHANNELS.list, options),
			open: (request) => ipc.invoke(EXTERNAL_APPS_CHANNELS.open, request),
		},
	};
}
