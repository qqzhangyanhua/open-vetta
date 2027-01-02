import type {
	DesktopThemePackage,
	DesktopThemeStorageChangedEvent,
	DesktopThemeStorageValue,
} from "../preload/api-types/themes.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

/** 主题包与主题存储模块的 IPC 合同（ADR-0198）。 */
export const THEMES_CHANNELS = {
	LIST: invokeChannel<[], DesktopThemePackage[]>("vetta:themes:list"),
	STORAGE_GET_ALL: invokeChannel<[themeId: string], Record<string, DesktopThemeStorageValue>>(
		"vetta:themes:storage:get-all",
	),
	STORAGE_SET: invokeChannel<
		[themeId: string, key: string, value: DesktopThemeStorageValue],
		Record<string, DesktopThemeStorageValue>
	>("vetta:themes:storage:set"),
	STORAGE_REMOVE: invokeChannel<[themeId: string, key: string], Record<string, DesktopThemeStorageValue>>(
		"vetta:themes:storage:remove",
	),
	STORAGE_CLEAR: invokeChannel<[themeId: string], Record<string, DesktopThemeStorageValue>>(
		"vetta:themes:storage:clear",
	),
	STORAGE_CHANGED: eventChannel<[event: DesktopThemeStorageChangedEvent]>("vetta:themes:storage:changed"),
} as const;
