// 界面缩放的 IPC 边界：renderer 读取当前比例、设置新比例；变化由 service 广播。

import { type IpcMainEvent, ipcMain } from "electron";
import { UI_ZOOM_CHANNELS } from "../../shared/ui-zoom-ipc.js";
import { getUiZoomFactor, setTitlebarCenter, setUiZoomFactor } from "../ui-zoom/ui-zoom-service.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export const UI_ZOOM_GET_CHANNEL = UI_ZOOM_CHANNELS.GET;
export const UI_ZOOM_SET_CHANNEL = UI_ZOOM_CHANNELS.SET;
export const UI_ZOOM_TITLEBAR_CENTER_CHANNEL = UI_ZOOM_CHANNELS.TITLEBAR_CENTER;

export function registerUiZoomIpc(): () => void {
	const onTitlebarCenter = (_event: IpcMainEvent, raw: unknown): void => {
		setTitlebarCenter(raw);
	};
	ipcMain.on(UI_ZOOM_CHANNELS.TITLEBAR_CENTER, onTitlebarCenter);
	return composeDisposers(
		handleIpc(UI_ZOOM_CHANNELS.GET, () => getUiZoomFactor()),
		handleIpc(UI_ZOOM_CHANNELS.SET, (_event, raw) => setUiZoomFactor(raw)),
		() => ipcMain.removeListener(UI_ZOOM_CHANNELS.TITLEBAR_CENTER, onTitlebarCenter),
	);
}
