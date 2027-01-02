import type { IpcRenderer } from "electron";
import { ENVIRONMENT_DOCTOR_CHANNELS } from "../../shared/environment-doctor.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc } from "./helper.js";

export function createEnvironmentDoctorApi(ipc: IpcRenderer): Pick<DesktopApi, "environmentDoctor"> {
	return {
		environmentDoctor: {
			scan: (options) => invokeIpc(ipc, ENVIRONMENT_DOCTOR_CHANNELS.scan, options),
			updateCli: (agentId) => invokeIpc(ipc, ENVIRONMENT_DOCTOR_CHANNELS.updateCli, agentId),
		},
	};
}
