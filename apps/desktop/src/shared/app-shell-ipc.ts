import { eventChannel, invokeChannel } from "./ipc-contract.js";

/** 原生主题来源，取值与 Electron `nativeTheme.themeSource` 一致。 */
export type NativeThemeSource = "system" | "light" | "dark";

/** 主窗口内的截图区域，DIP 坐标（如 getBoundingClientRect 所得）。 */
export interface CaptureRegionRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** 应用外壳（原生主题、系统 shell、主窗口控制、托盘）的 IPC 合同（ADR-0198）：preload 和 main 都只从这里取通道。 */
export const APP_SHELL_CHANNELS = {
	THEME_SET: invokeChannel<[mode: NativeThemeSource], void>("vetta:theme:set"),
	THEME_GET_NATIVE: invokeChannel<[], { source: string; shouldUseDarkColors: boolean }>("vetta:theme:get-native"),
	/** main → 主窗口：原生明暗变化（系统外观切换或 themeSource 改变）。 */
	THEME_NATIVE_CHANGED: eventChannel<[info: { shouldUseDarkColors: boolean }]>("vetta:theme:native-changed"),
	SHELL_SHOW_IN_FOLDER: invokeChannel<[fullPath: string], void>("vetta:shell:show-in-folder"),
	SHELL_SHOW_ITEM_IN_FOLDER: invokeChannel<[fullPath: string], void>("vetta:shell:show-item-in-folder"),
	SHELL_OPEN_EXTERNAL: invokeChannel<[url: string], void>("vetta:shell:open-external"),
	WINDOW_MINIMIZE: invokeChannel<[], void>("vetta:window:minimize"),
	WINDOW_MAXIMIZE: invokeChannel<[], void>("vetta:window:maximize"),
	WINDOW_CLOSE: invokeChannel<[], void>("vetta:window:close"),
	WINDOW_IS_MAXIMIZED: invokeChannel<[], boolean>("vetta:window:is-maximized"),
	/** main → 主窗口：最大化状态变化。 */
	WINDOW_MAXIMIZED_CHANGED: eventChannel<[isMaximized: boolean]>("vetta:window:maximized-changed"),
	WINDOW_TOGGLE_ALWAYS_ON_TOP: invokeChannel<[], boolean>("vetta:window:toggle-always-on-top"),
	WINDOW_IS_ALWAYS_ON_TOP: invokeChannel<[], boolean>("vetta:window:is-always-on-top"),
	WINDOW_CAPTURE_REGION: invokeChannel<[rect: CaptureRegionRect, defaultFileName: string], string | null>(
		"vetta:window:capture-region",
	),
	TRAY_SET_QUIT_BEHAVIOR: invokeChannel<[hideToTray: boolean], void>("vetta:tray:set-quit-behavior"),
	TRAY_GET_QUIT_BEHAVIOR: invokeChannel<[], boolean>("vetta:tray:get-quit-behavior"),
	TRAY_SET_TOOLTIP: invokeChannel<[text: string], void>("vetta:tray:set-tooltip"),
} as const;
