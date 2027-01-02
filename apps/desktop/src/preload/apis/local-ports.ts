import type { IpcRenderer } from "electron";
import { LOCAL_PORTS_CHANNELS } from "../../shared/local-ports.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createLocalPortsApi(ipc: IpcRenderer): Pick<DesktopApi, "localPorts"> {
	return {
		localPorts: {
			scan: (cwd) => invokeIpc(ipc, LOCAL_PORTS_CHANNELS.scan, cwd),
			listAdvertisedUrls: (cwd) => invokeIpc(ipc, LOCAL_PORTS_CHANNELS.listAdvertised, cwd),
			onAdvertisedUrlsChanged: (listener) => {
				const unsubscribe = onIpc(ipc, LOCAL_PORTS_CHANNELS.advertisedChanged, listener);
				void invokeIpc(ipc, LOCAL_PORTS_CHANNELS.watchAdvertised);
				return unsubscribe;
			},
			terminateProcess: (request) => invokeIpc(ipc, LOCAL_PORTS_CHANNELS.terminateProcess, request),
		},
	};
}
