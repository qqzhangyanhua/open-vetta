import { type IpcRenderer, webFrame } from "electron";
import { UI_ZOOM_CHANNELS } from "../../shared/ui-zoom-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createUiZoomApi(ipc: IpcRenderer): Pick<DesktopApi, "uiZoom"> {
	return {
		uiZoom: {
			get: () => invokeIpc(ipc, UI_ZOOM_CHANNELS.GET),
			set: (factor: number) => invokeIpc(ipc, UI_ZOOM_CHANNELS.SET, factor),
			// 读写的是渲染进程自己的真实缩放：主进程 webContents.getZoomFactor() 在窗口隐藏后重新显示时
			// 会返回陈旧值，没法据此判断画面到底是不是目标比例。
			getActualZoom: () => webFrame.getZoomFactor(),
			applyZoom: (factor: number) => webFrame.setZoomFactor(factor),
			reportTitlebarCenter: (centerCssPx: number) => ipc.send(UI_ZOOM_CHANNELS.TITLEBAR_CENTER, centerCssPx),
			onChanged: (handler) => onIpc(ipc, UI_ZOOM_CHANNELS.CHANGED, handler),
			onShortcutZoom: (handler) => onIpc(ipc, UI_ZOOM_CHANNELS.HUD, handler),
		},
	};
}
