import { BrowserWindow } from "electron";
import { sendToRenderer } from "../conversations/renderer-interaction-requests.js";

/**
 * 向所有存活窗口广播一个事件。某个窗口发不出去（webContents 已销毁，或 send 抛错）就跳过它，不往外抛：
 * 广播常在交互结算的收尾里发出，抛错会打断后面的收尾；渲染端重载后靠快照接口收敛。
 */
export function broadcastToAllWindows(channel: string, payload: unknown): void {
	for (const win of BrowserWindow.getAllWindows()) {
		if (win.isDestroyed()) continue;
		sendToRenderer(win.webContents, channel, payload);
	}
}
