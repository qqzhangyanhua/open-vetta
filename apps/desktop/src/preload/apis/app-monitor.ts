import type { IpcRenderer } from "electron";
import { APP_MONITOR_CHANNELS } from "../../shared/app-monitor-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc } from "./helper.js";

export function createAppMonitorApi(ipc: IpcRenderer): Pick<DesktopApi, "appMonitor"> {
	return {
		appMonitor: {
			getAchievementUsage: () => invokeIpc(ipc, APP_MONITOR_CHANNELS.GET_ACHIEVEMENT_USAGE),
			getPromptRefUsage: () => invokeIpc(ipc, APP_MONITOR_CHANNELS.GET_PROMPT_REF_USAGE),
			getUsageReport: () => invokeIpc(ipc, APP_MONITOR_CHANNELS.GET_USAGE_REPORT),
			recordEvent: (event) => ipc.send(APP_MONITOR_CHANNELS.RECORD_EVENT, event),
		},
	};
}
