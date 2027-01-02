import type { IpcRenderer } from "electron";
import { IM_CHANNELS } from "../../shared/im-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc, subscribeById } from "./helper.js";

export function createImApi(ipc: IpcRenderer): Pick<DesktopApi, "im"> {
	return {
		im: {
			getConfig: () => invokeIpc(ipc, IM_CHANNELS.GET_CONFIG),
			setConfig: (payload) => invokeIpc(ipc, IM_CHANNELS.SET_CONFIG, payload),
			getStatus: () => invokeIpc(ipc, IM_CHANNELS.GET_STATUS),
			subscribeStatus: async (statusHandler, logHandler) => {
				let subscriptionId: string | undefined;
				type StatusSnap = Parameters<typeof statusHandler>[0];
				type LogSnap = Parameters<typeof logHandler>[0];
				const pendingStatus: Array<{ id: string; snap: StatusSnap }> = [];
				const pendingLog: Array<{ id: string; snap: LogSnap }> = [];
				const stopStatus = onIpc(ipc, IM_CHANNELS.STATUS_EVENT, (incomingId, snap) => {
					if (subscriptionId === undefined) {
						pendingStatus.push({ id: incomingId, snap });
						return;
					}
					if (incomingId === subscriptionId) statusHandler(snap);
				});
				const stopLog = onIpc(ipc, IM_CHANNELS.LOG_EVENT, (incomingId, snap) => {
					if (subscriptionId === undefined) {
						pendingLog.push({ id: incomingId, snap });
						return;
					}
					if (incomingId === subscriptionId) logHandler(snap);
				});
				const { subscriptionId: id } = await invokeIpc(ipc, IM_CHANNELS.SUBSCRIBE_STATUS);
				subscriptionId = id;
				for (const { id: incomingId, snap } of pendingStatus) {
					if (incomingId === id) statusHandler(snap);
				}
				for (const { id: incomingId, snap } of pendingLog) {
					if (incomingId === id) logHandler(snap);
				}
				pendingStatus.length = 0;
				pendingLog.length = 0;
				return () => {
					stopStatus();
					stopLog();
					void invokeIpc(ipc, IM_CHANNELS.UNSUBSCRIBE_STATUS, id);
				};
			},
			testConnection: (payload) => invokeIpc(ipc, IM_CHANNELS.TEST_CONNECTION, payload),
			restart: () => invokeIpc(ipc, IM_CHANNELS.RESTART),
			getRecentLogs: () => invokeIpc(ipc, IM_CHANNELS.GET_RECENT_LOGS),
			getPaths: () => invokeIpc(ipc, IM_CHANNELS.GET_PATHS),
			clearChannel: (transport) => invokeIpc(ipc, IM_CHANNELS.CLEAR_CHANNEL, transport),
			clearAutomationDeliveryChat: () => invokeIpc(ipc, IM_CHANNELS.CLEAR_AUTOMATION_DELIVERY_CHAT),
			probeAgentModel: (ref) => invokeIpc(ipc, IM_CHANNELS.PROBE_AGENT_MODEL, ref),
			detectLegacy: () => invokeIpc(ipc, IM_CHANNELS.DETECT_LEGACY),
			importLegacy: (detection) => invokeIpc(ipc, IM_CHANNELS.IMPORT_LEGACY, detection),
			onSessionChanged: (handler) => onIpc(ipc, IM_CHANNELS.SESSION_CHANGED, handler),
			startAccessPairing: () => invokeIpc(ipc, IM_CHANNELS.ACCESS_START_PAIRING),
			cancelAccessPairing: () => invokeIpc(ipc, IM_CHANNELS.ACCESS_CANCEL_PAIRING),
			wechat: {
				startBind: () => invokeIpc(ipc, IM_CHANNELS.WECHAT_START_BIND),
				logout: () => invokeIpc(ipc, IM_CHANNELS.WECHAT_LOGOUT),
				subscribeBind: (handler) =>
					subscribeById(
						ipc,
						IM_CHANNELS.WECHAT_SUBSCRIBE,
						IM_CHANNELS.WECHAT_BIND_EVENT,
						IM_CHANNELS.WECHAT_UNSUBSCRIBE,
						handler,
						[],
					),
			},
			whatsapp: {
				startBind: () => invokeIpc(ipc, IM_CHANNELS.WHATSAPP_START_BIND),
				logout: () => invokeIpc(ipc, IM_CHANNELS.WHATSAPP_LOGOUT),
				subscribeBind: (handler) =>
					subscribeById(
						ipc,
						IM_CHANNELS.WHATSAPP_SUBSCRIBE,
						IM_CHANNELS.WHATSAPP_BIND_EVENT,
						IM_CHANNELS.WHATSAPP_UNSUBSCRIBE,
						handler,
						[],
					),
			},
			feishu: {
				startBind: () => invokeIpc(ipc, IM_CHANNELS.FEISHU_START_BIND),
				subscribeBind: (handler) =>
					subscribeById(
						ipc,
						IM_CHANNELS.FEISHU_SUBSCRIBE,
						IM_CHANNELS.FEISHU_BIND_EVENT,
						IM_CHANNELS.FEISHU_UNSUBSCRIBE,
						handler,
						[],
					),
			},
			signal: {
				startBind: () => invokeIpc(ipc, IM_CHANNELS.SIGNAL_START_BIND),
				logout: () => invokeIpc(ipc, IM_CHANNELS.SIGNAL_LOGOUT),
				subscribeBind: (handler) =>
					subscribeById(
						ipc,
						IM_CHANNELS.SIGNAL_SUBSCRIBE,
						IM_CHANNELS.SIGNAL_BIND_EVENT,
						IM_CHANNELS.SIGNAL_UNSUBSCRIBE,
						handler,
						[],
					),
			},
		},
	};
}
