import type { BrowserWindow } from "electron";
import { APP_SHELL_CHANNELS } from "../../shared/app-shell-ipc.js";
import { sendIpc } from "../../shared/ipc-contract.js";
import { getDesktopHangWatchdog } from "../hang-watchdog/host.js";
import { teardownAllIpc } from "../ipc/index.js";
import { isAppQuitting } from "../quit-cleanup.js";
import { getTray, rebuildTrayContextMenu } from "../tray-manager.js";
import { getMainWindow, setMainWindow } from "../window-manager.js";
import type { MainProcessHandles } from "./types.js";

/**
 * 每个新建的主窗口都要挂上：挂死看门狗、最大化状态推送、点关闭只隐藏；
 * 窗口真正销毁时收掉随窗口注册的 IPC 与后台任务。
 */
export function attachMainWindowLifecycle(mainWindow: BrowserWindow, handles: MainProcessHandles): void {
	const isMac = process.platform === "darwin";
	getDesktopHangWatchdog().attachWindow(mainWindow);
	const sendWindowMaximizedChanged = () => {
		sendIpc(mainWindow.webContents, APP_SHELL_CHANNELS.WINDOW_MAXIMIZED_CHANGED, mainWindow.isMaximized());
	};
	mainWindow.on("maximize", sendWindowMaximizedChanged);
	mainWindow.on("unmaximize", sendWindowMaximizedChanged);

	// On macOS: close button hides window (follows macOS platform convention)
	// On Windows/Linux: close button hides to tray
	mainWindow.on("close", (event) => {
		if (isMac) {
			if (!isAppQuitting()) {
				event.preventDefault();
				getMainWindow()?.hide();
				return;
			}
		} else if (getTray()) {
			if (!isAppQuitting()) {
				event.preventDefault();
				getMainWindow()?.hide();
				rebuildTrayContextMenu();
			}
		}
	});

	mainWindow.on("closed", () => {
		setMainWindow(null);
		if (handles.ipcTeardown) {
			teardownAllIpc(handles.ipcTeardown);
			handles.ipcTeardown = undefined;
		}
		if (handles.teardownSchedulerIpc) {
			handles.teardownSchedulerIpc();
			handles.teardownSchedulerIpc = undefined;
		}
		if (handles.teardownBatchTasksIpc) {
			handles.teardownBatchTasksIpc();
			handles.teardownBatchTasksIpc = undefined;
		}
		handles.stopWorktreeAutoCleanup?.();
		handles.stopWorktreeAutoCleanup = undefined;
		handles.stopWorkingCopyCleanup?.();
		handles.stopWorkingCopyCleanup = undefined;
		if (handles.stopPresetAutoSync) {
			handles.stopPresetAutoSync();
			handles.stopPresetAutoSync = undefined;
		}
	});
}
