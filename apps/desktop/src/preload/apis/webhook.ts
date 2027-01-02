import type { IpcRenderer } from "electron";
import { WEBHOOK_CHANNELS } from "../../shared/webhook-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc } from "./helper.js";

export function createWebhookApi(ipc: IpcRenderer): Pick<DesktopApi, "webhook"> {
	return {
		webhook: {
			list: () => invokeIpc(ipc, WEBHOOK_CHANNELS.LIST),
			listProviders: () => invokeIpc(ipc, WEBHOOK_CHANNELS.LIST_PROVIDERS),
			create: (input) => invokeIpc(ipc, WEBHOOK_CHANNELS.CREATE, input),
			update: (id, patch) => invokeIpc(ipc, WEBHOOK_CHANNELS.UPDATE, id, patch),
			delete: (id) => invokeIpc(ipc, WEBHOOK_CHANNELS.DELETE, id),
			toggle: (id, enabled) => invokeIpc(ipc, WEBHOOK_CHANNELS.TOGGLE, id, enabled),
			test: (id) => invokeIpc(ipc, WEBHOOK_CHANNELS.TEST, id),
			send: (id, message) => invokeIpc(ipc, WEBHOOK_CHANNELS.SEND, id, message),
		},
	};
}
