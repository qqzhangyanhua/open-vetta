import { app } from "electron";
import { getAppLogger } from "../logger.js";
import { HangWatchdog } from "./hang-watchdog.js";

let watchdog: HangWatchdog | undefined;

export function getDesktopHangWatchdog(): HangWatchdog {
	if (!watchdog) {
		watchdog = new HangWatchdog({
			appVersion: app.getVersion(),
			logger: getAppLogger("main"),
		});
	}
	return watchdog;
}

export function stopDesktopHangWatchdog(): void {
	watchdog?.stop();
	watchdog = undefined;
}
