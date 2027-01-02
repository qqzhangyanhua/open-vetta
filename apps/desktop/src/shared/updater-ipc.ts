import type { UpdaterState } from "../preload/api-types/updater.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

/** 应用更新模块的 IPC 合同（ADR-0198）：preload、main/ipc 与 updater-service 共用此表。 */
export const UPDATER_CHANNELS = {
	CHECK: invokeChannel<[], UpdaterState>("vetta:updater:check"),
	SYNC: invokeChannel<[], void>("vetta:updater:sync"),
	GET_STATE: invokeChannel<[], UpdaterState>("vetta:updater:get-state"),
	GET_CURRENT_VERSION: invokeChannel<[], string>("vetta:updater:get-current-version"),
	GET_CURRENT_RELEASE_NOTE: invokeChannel<[], string | null>("vetta:updater:get-current-release-note"),
	DOWNLOAD: invokeChannel<[], UpdaterState>("vetta:updater:download"),
	INSTALL: invokeChannel<[], void>("vetta:updater:install"),
	DISMISS: invokeChannel<[], void>("vetta:updater:dismiss"),
	CANCEL: invokeChannel<[], void>("vetta:updater:cancel"),
	STATE_CHANGED: eventChannel<[state: UpdaterState]>("vetta:updater:state"),
} as const;
