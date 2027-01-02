import { eventChannel, invokeChannel } from "./ipc-contract.js";

export const UI_ZOOM_CHANNELS = {
	GET: invokeChannel<[], number>("vetta:ui-zoom:get"),
	SET: invokeChannel<[factor: number], number>("vetta:ui-zoom:set"),
	// renderer → main 单向 send：上报页头中线（CSS px）用于红绿灯定位
	TITLEBAR_CENTER: "vetta:ui-zoom:titlebar-center",
	CHANGED: eventChannel<[factor: number]>("vetta:ui-zoom:changed"),
	HUD: eventChannel<[factor: number]>("vetta:ui-zoom:hud"),
} as const;
