import type { AppIconId } from "./app-icon.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

export const APP_ICON_CHANNELS = {
	GET: invokeChannel<[], AppIconId>("vetta:app-icon:get"),
	SET: invokeChannel<[id: AppIconId], AppIconId>("vetta:app-icon:set"),
	CHANGED: eventChannel<[id: AppIconId]>("vetta:app-icon:changed"),
} as const;
