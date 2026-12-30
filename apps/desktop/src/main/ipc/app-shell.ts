// 应用外壳的 IPC 边界：原生主题、系统 shell、主窗口控制与托盘。
// 这些 handler 不跟某个窗口走，app 级常驻：main.ts 在 registerAllIpc 之前注册一次，
// 主窗口关闭时不注销；要操作的窗口一律在调用时经 getMainWindow() 取。

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, dialog, ipcMain, nativeTheme, shell } from "electron";
import { openExternalUrl } from "../open-external.js";
import { getHideToTrayOnClose, getTray, setHideToTrayOnClose } from "../tray-manager.js";
import { getMainWindow } from "../window-manager.js";

function registerThemeIpc(): void {
	ipcMain.handle("vetta:theme:set", (_event, mode: string) => {
		nativeTheme.themeSource = mode as "system" | "light" | "dark";
		const mainWindow = getMainWindow();
		if (mainWindow) {
			mainWindow.setVibrancy("sidebar");
		}
	});

	ipcMain.handle("vetta:theme:get-native", () => {
		return {
			source: nativeTheme.themeSource,
			shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
		};
	});

	nativeTheme.on("updated", () => {
		const mainWindow = getMainWindow();
		if (mainWindow) {
			if (process.platform !== "darwin") {
				mainWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#161616" : "#f5f5f7");
			}
			mainWindow.webContents.send("vetta:theme:native-changed", {
				shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
			});
		}
	});
}

function registerShellIpc(): void {
	ipcMain.handle("vetta:shell:show-in-folder", async (_event, fullPath: string) => {
		await shell.openPath(fullPath);
	});

	ipcMain.handle("vetta:shell:show-item-in-folder", (_event, fullPath: string) => {
		shell.showItemInFolder(fullPath);
	});

	ipcMain.handle("vetta:shell:open-external", async (_event, url: string) => {
		await openExternalUrl(url);
	});
}

function registerWindowIpc(): void {
	ipcMain.handle("vetta:window:minimize", () => {
		getMainWindow()?.minimize();
	});

	ipcMain.handle("vetta:window:maximize", () => {
		const mainWindow = getMainWindow();
		if (mainWindow?.isMaximized()) {
			mainWindow.unmaximize();
		} else {
			mainWindow?.maximize();
		}
	});

	ipcMain.handle("vetta:window:close", () => {
		getMainWindow()?.close();
	});

	ipcMain.handle("vetta:window:is-maximized", () => {
		return getMainWindow()?.isMaximized() ?? false;
	});

	ipcMain.handle("vetta:window:toggle-always-on-top", () => {
		const mainWindow = getMainWindow();
		if (!mainWindow) return false;
		const next = !mainWindow.isAlwaysOnTop();
		mainWindow.setAlwaysOnTop(next);
		return next;
	});

	ipcMain.handle("vetta:window:is-always-on-top", () => {
		return getMainWindow()?.isAlwaysOnTop() ?? false;
	});

	// 截取窗口内指定区域（DIP 坐标）为 PNG 并经保存对话框落盘。
	// 供「移动UI预览」插件导出渲染图：iframe 内容跨源，渲染端画不出来，
	// 只能由 Chromium 合成器整体截屏。返回保存路径，取消返回 null。
	ipcMain.handle(
		"vetta:window:capture-region",
		async (
			event,
			rect: { x: number; y: number; width: number; height: number },
			defaultFileName: string,
		): Promise<string | null> => {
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
		},
	);
}

function registerTrayIpc(): void {
	ipcMain.handle("vetta:tray:set-quit-behavior", (_event, hideToTray: boolean) => {
		setHideToTrayOnClose(hideToTray);
	});

	ipcMain.handle("vetta:tray:get-quit-behavior", () => {
		return getHideToTrayOnClose();
	});

	ipcMain.handle("vetta:tray:set-tooltip", (_event, tooltip: string) => {
		getTray()?.setToolTip(tooltip);
	});
}

/** 注册应用外壳的全部 handler 与原生主题监听。整个 app 生命周期只调用一次。 */
export function registerAppShellIpc(): void {
	registerThemeIpc();
	registerShellIpc();
	registerWindowIpc();
	registerTrayIpc();
}
