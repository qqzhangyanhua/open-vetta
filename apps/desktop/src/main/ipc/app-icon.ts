// 应用图标的 IPC 边界：renderer 读取当前图标、设置新图标；变化由 service 广播。

import { APP_ICON_CHANNELS } from "../../shared/app-icon-ipc.js";
import { getAppIconId, setAppIconId } from "../app-icon/app-icon-service.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export const APP_ICON_GET_CHANNEL = APP_ICON_CHANNELS.GET;
export const APP_ICON_SET_CHANNEL = APP_ICON_CHANNELS.SET;

export function registerAppIconIpc(onChanged: () => void): () => void {
	return composeDisposers(
		handleIpc(APP_ICON_CHANNELS.GET, () => getAppIconId()),
		handleIpc(APP_ICON_CHANNELS.SET, async (_event, raw) => {
			const id = await setAppIconId(raw);
			onChanged();
			return id;
		}),
	);
}
