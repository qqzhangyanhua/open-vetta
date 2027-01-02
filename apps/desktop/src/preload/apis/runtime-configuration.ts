import type { IpcRenderer } from "electron";
import { RUNTIME_CONFIGURATION_CHANNELS } from "../../shared/runtime-configuration-ipc.js";
import type { DesktopRuntimeConfigurationApi } from "../api-types/runtime-configuration.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createRuntimeConfigurationApi(ipc: IpcRenderer): {
	runtimeConfiguration: DesktopRuntimeConfigurationApi;
} {
	return {
		runtimeConfiguration: {
			list: () => invokeIpc(ipc, RUNTIME_CONFIGURATION_CHANNELS.LIST),
			set: (configurationId, patch) => invokeIpc(ipc, RUNTIME_CONFIGURATION_CHANNELS.SET, configurationId, patch),
			onChanged: (handler) => onIpc(ipc, RUNTIME_CONFIGURATION_CHANNELS.CHANGED, handler),
		},
	};
}
