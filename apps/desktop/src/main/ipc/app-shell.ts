// 应用外壳的 IPC 边界：原生主题、系统 shell、主窗口控制与托盘。
// 这些 handler 不跟某个窗口走，app 级常驻：main.ts 在 registerAllIpc 之前注册一次，
// 主窗口关闭时不注销；要操作的窗口一律在调用时经 getMainWindow() 取。
// 通道与实参以 shared/app-shell-ipc.ts 的合同为准（ADR-0198）；渲染端和插件都可能传来任意值，先校验再用。

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, dialog, nativeTheme, shell } from "electron";
import type { CaptureRegionRect, NativeThemeSource } from "../../shared/app-shell-ipc.js";
import { APP_SHELL_CHANNELS } from "../../shared/app-shell-ipc.js";
import { sendIpc } from "../../shared/ipc-contract.js";
import { openExternalUrl } from "../open-external.js";
import { getHideToTrayOnClose, getTray, setHideToTrayOnClose } from "../tray-manager.js";
import { getMainWindow } from "../window-manager.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

const NATIVE_THEME_SOURCES: readonly NativeThemeSource[] = ["system", "light", "dark"];

function parseThemeSource(value: unknown): NativeThemeSource {
	const source = NATIVE_THEME_SOURCES.find((candidate) => candidate === value);
	if (source === undefined) throw new Error(`theme mode must be one of: ${NATIVE_THEME_SOURCES.join(", ")}`);
	return source;
}

function requireString(value: unknown, field: string): string {
	if (typeof value !== "string") throw new Error(`${field} must be a string`);
	return value;
}

function requireBoolean(value: unknown, field: string): boolean {
	if (typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
	return value;
}

function requireFiniteNumber(value: unknown, field: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field} must be a finite number`);
	return value;
}

/** 只校验形状：负坐标、零尺寸和小数照常接受，由 capture-region 取整并夹到窗口内。 */
function parseCaptureRect(value: unknown): CaptureRegionRect {
	if (typeof value !== "object" || value === null) throw new Error("rect must be an object");
	const rect = value as Record<string, unknown>;
	return {
		x: requireFiniteNumber(rect.x, "rect.x"),
		y: requireFiniteNumber(rect.y, "rect.y"),
		width: requireFiniteNumber(rect.width, "rect.width"),
		height: requireFiniteNumber(rect.height, "rect.height"),
	};
}

/** 原生明暗变化时推送给主窗口；非 macOS 同时重刷窗口背景色，macOS 的背景由 vibrancy 负责。 */
function subscribeNativeThemeUpdates(): () => void {
	const onUpdated = () => {
		const mainWindow = getMainWindow();
		if (!mainWindow) return;
		if (process.platform !== "darwin") {
			mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#161616" : "#f5f5f7");
		}
		sendIpc(mainWindow.webContents, APP_SHELL_CHANNELS.THEME_NATIVE_CHANGED, {
			shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
		});
	};
	nativeTheme.on("updated", onUpdated);
	return () => nativeTheme.removeListener("updated", onUpdated);
}

function registerThemeIpc(): () => void {
	return composeDisposers(
		handleIpc(APP_SHELL_CHANNELS.THEME_SET, (_event, mode) => {
			nativeTheme.themeSource = parseThemeSource(mode);
			const mainWindow = getMainWindow();
			if (mainWindow) {
				mainWindow.setVibrancy("sidebar");
			}
		}),
		handleIpc(APP_SHELL_CHANNELS.THEME_GET_NATIVE, () => {
			return {
				source: nativeTheme.themeSource,
				shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
			};
		}),
		subscribeNativeThemeUpdates(),
	);
}

function registerShellIpc(): () => void {
	return composeDisposers(
		handleIpc(APP_SHELL_CHANNELS.SHELL_SHOW_IN_FOLDER, async (_event, fullPath) => {
			await shell.openPath(requireString(fullPath, "fullPath"));
		}),
		handleIpc(APP_SHELL_CHANNELS.SHELL_SHOW_ITEM_IN_FOLDER, (_event, fullPath) => {
			shell.showItemInFolder(requireString(fullPath, "fullPath"));
		}),
		handleIpc(APP_SHELL_CHANNELS.SHELL_OPEN_EXTERNAL, async (_event, url) => {
			await openExternalUrl(requireString(url, "url"));
		}),
	);
}

function registerWindowIpc(): () => void {
	return composeDisposers(
		handleIpc(APP_SHELL_CHANNELS.WINDOW_MINIMIZE, () => {
			getMainWindow()?.minimize();
		}),
		handleIpc(APP_SHELL_CHANNELS.WINDOW_MAXIMIZE, () => {
			const mainWindow = getMainWindow();
			if (mainWindow?.isMaximized()) {
				mainWindow.unmaximize();
			} else {
				mainWindow?.maximize();
			}
		}),
		handleIpc(APP_SHELL_CHANNELS.WINDOW_CLOSE, () => {
			getMainWindow()?.close();
		}),
		handleIpc(APP_SHELL_CHANNELS.WINDOW_IS_MAXIMIZED, () => {
			return getMainWindow()?.isMaximized() ?? false;
		}),
		handleIpc(APP_SHELL_CHANNELS.WINDOW_TOGGLE_ALWAYS_ON_TOP, () => {
			const mainWindow = getMainWindow();
			if (!mainWindow) return false;
			const next = !mainWindow.isAlwaysOnTop();
			mainWindow.setAlwaysOnTop(next);
			return next;
		}),
		handleIpc(APP_SHELL_CHANNELS.WINDOW_IS_ALWAYS_ON_TOP, () => {
			return getMainWindow()?.isAlwaysOnTop() ?? false;
		}),
		// 截取窗口内指定区域（DIP 坐标）为 PNG 并经保存对话框落盘。
		// 供「移动UI预览」插件导出渲染图：iframe 内容跨源，渲染端画不出来，
		// 只能由 Chromium 合成器整体截屏。返回保存路径，取消返回 null。
		handleIpc(APP_SHELL_CHANNELS.WINDOW_CAPTURE_REGION, async (event, rawRect, rawDefaultFileName) => {
			const rect = parseCaptureRect(rawRect);
			const defaultFileName = requireString(rawDefaultFileName, "defaultFileName");
			const win = getMainWindow();
			if (!win) return null;
			const image = await event.sender.capturePage({
				x: Math.max(0, Math.round(rect.x)),
				y: Math.max(0, Math.round(rect.y)),
				width: Math.max(1, Math.round(rect.width)),
				height: Math.max(1, Math.round(rect.height)),
			});
			const { canceled, filePath } = await dialog.showSaveDialog(win, {
				defaultPath: join(app.getPath("downloads"), defaultFileName),
				filters: [{ name: "PNG", extensions: ["png"] }],
			});
			if (canceled || !filePath) return null;
			await writeFile(filePath, image.toPNG());
			return filePath;
		}),
	);
}

function registerTrayIpc(): () => void {
	return composeDisposers(
		handleIpc(APP_SHELL_CHANNELS.TRAY_SET_QUIT_BEHAVIOR, (_event, hideToTray) => {
			setHideToTrayOnClose(requireBoolean(hideToTray, "hideToTray"));
		}),
		handleIpc(APP_SHELL_CHANNELS.TRAY_GET_QUIT_BEHAVIOR, () => {
			return getHideToTrayOnClose();
		}),
		handleIpc(APP_SHELL_CHANNELS.TRAY_SET_TOOLTIP, (_event, rawTooltip) => {
			// 先校验再取托盘：可选链会跳过实参求值，没有托盘时坏实参也必须报错。
			const tooltip = requireString(rawTooltip, "tooltip");
			getTray()?.setToolTip(tooltip);
		}),
	);
}

/** 注册应用外壳的全部 handler 与原生主题监听，返回的函数全部注销。main.ts 整个 app 生命周期只注册一次、不注销。 */
export function registerAppShellIpc(): () => void {
	return composeDisposers(registerThemeIpc(), registerShellIpc(), registerWindowIpc(), registerTrayIpc());
}
