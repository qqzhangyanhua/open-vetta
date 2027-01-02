import type { IpcRenderer } from "electron";
import { ONBOARDING_CHANNELS } from "../../shared/onboarding-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpcEvent } from "./helper.js";

const RELOAD_GESTURE = "vetta:appshot:reload-gesture";
const CAPTURED = "vetta:appshot:captured";
const CAPTURE_ERROR = "vetta:appshot:capture-error";

export function createAppshotApi(ipc: IpcRenderer): Pick<DesktopApi, "appshot"> {
	return {
		appshot: {
			reloadGesture: () => ipc.invoke(RELOAD_GESTURE),
			openOnboarding: () => invokeIpc(ipc, ONBOARDING_CHANNELS.SHOW),
			onCaptured: (handler) => onIpcEvent(ipc, CAPTURED, handler),
			onCaptureError: (handler) => onIpcEvent(ipc, CAPTURE_ERROR, handler),
		},
	};
}
