// Vetta Computer Use 授权引导窗 IPC：查/请求 helper 权限、拖拽授权、显示/关闭引导窗。
// OPEN_PANE 复用 permissions.ts 已注册的同名全局通道（vetta:permissions:open-pane），
// 本文件不重复注册该 handler。

import { existsSync } from "node:fs";
import { type IpcMainEvent, ipcMain, nativeImage } from "electron";
import { sendIpc } from "../../shared/ipc-contract.js";
import { type HelperPermissions, ONBOARDING_CHANNELS } from "../../shared/onboarding-ipc.js";
import { checkHelperPermissions, requestHelperPermissions } from "../appshot/appshot-service.js";
import { resolveHelperAppBundlePath } from "../appshot/helper-resolver.js";
import { getAppLogger } from "../logger.js";
import { closeOnboardingWindow, getOnboardingWindow, showOnboardingWindow } from "../onboarding-window.js";
import { appIconPngPath } from "../window-manager.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

const log = getAppLogger("onboarding-ipc");

function sendPermissionsUpdated(perms: HelperPermissions): void {
	const win = getOnboardingWindow();
	if (win && !win.isDestroyed()) {
		sendIpc(win.webContents, ONBOARDING_CHANNELS.PERMISSIONS_UPDATED, perms);
	}
}

export function registerOnboardingIpc(): () => void {
	// startDrag 须在 dragstart 事件的同一轮同步调用，走 send/on 而非 invoke/handle。
	const handleStartDrag = (event: IpcMainEvent): void => {
		const file = resolveHelperAppBundlePath();
		if (!existsSync(file)) {
			log.error("start drag failed: helper app bundle not found", { file });
			if (!event.sender.isDestroyed()) sendIpc(event.sender, ONBOARDING_CHANNELS.DRAG_ERROR);
			return;
		}
		try {
			const icon = nativeImage.createFromPath(appIconPngPath);
			event.sender.startDrag({ file, icon });
		} catch (err) {
			log.error("start drag failed", err);
			if (!event.sender.isDestroyed()) sendIpc(event.sender, ONBOARDING_CHANNELS.DRAG_ERROR);
		}
	};
	ipcMain.on(ONBOARDING_CHANNELS.START_DRAG, handleStartDrag);

	return composeDisposers(
		handleIpc(ONBOARDING_CHANNELS.CHECK_PERMISSIONS, async (): Promise<HelperPermissions> => {
			const perms = await checkHelperPermissions();
			sendPermissionsUpdated(perms);
			return perms;
		}),
		handleIpc(ONBOARDING_CHANNELS.REQUEST_PERMISSIONS, async (): Promise<HelperPermissions> => {
			const perms = await requestHelperPermissions();
			sendPermissionsUpdated(perms);
			return perms;
		}),
		() => ipcMain.removeListener(ONBOARDING_CHANNELS.START_DRAG, handleStartDrag),
		handleIpc(ONBOARDING_CHANNELS.CLOSE, (): void => {
			closeOnboardingWindow();
		}),
		handleIpc(ONBOARDING_CHANNELS.SHOW, (): void => {
			showOnboardingWindow();
		}),
	);
}
