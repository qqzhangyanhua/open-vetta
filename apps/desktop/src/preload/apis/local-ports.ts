import type { IpcRenderer } from "electron";
import { LOCAL_PORTS_CHANNELS } from "../../shared/local-ports.js";
import type { DesktopApi } from "../api.js";

export function createLocalPortsApi(ipc: IpcRenderer): Pick<DesktopApi, "localPorts"> {
	return {
		localPorts: {
			scan: (cwd) => ipc.invoke(LOCAL_PORTS_CHANNELS.scan, cwd),
			listAdvertisedUrls: (cwd) => ipc.invoke(LOCAL_PORTS_CHANNELS.listAdvertised, cwd),
			onAdvertisedUrlsChanged: (listener) => {
				const handler = (): void => {
					listener();
				};
				ipc.on(LOCAL_PORTS_CHANNELS.advertisedChanged, handler);
				void ipc.invoke(LOCAL_PORTS_CHANNELS.watchAdvertised);
				return () => {
					ipc.removeListener(LOCAL_PORTS_CHANNELS.advertisedChanged, handler);
				};
			},
			terminateProcess: (request) => ipc.invoke(LOCAL_PORTS_CHANNELS.terminateProcess, request),
		},
	};
}
