import type { IpcRenderer } from "electron";
import { SCHEDULER_CHANNELS } from "../../shared/scheduler-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createSchedulerApi(ipc: IpcRenderer): Pick<DesktopApi, "scheduler"> {
	return {
		scheduler: {
			getTasks: () => invokeIpc(ipc, SCHEDULER_CHANNELS.GET_TASKS),
			createTask: (task) => invokeIpc(ipc, SCHEDULER_CHANNELS.CREATE_TASK, task),
			updateTask: (id, patch) => invokeIpc(ipc, SCHEDULER_CHANNELS.UPDATE_TASK, id, patch),
			deleteTask: (id) => invokeIpc(ipc, SCHEDULER_CHANNELS.DELETE_TASK, id),
			toggleTask: (id) => invokeIpc(ipc, SCHEDULER_CHANNELS.TOGGLE_TASK, id),
			disableTask: (id) => invokeIpc(ipc, SCHEDULER_CHANNELS.DISABLE_TASK, id),
			getRecords: (taskId) => invokeIpc(ipc, SCHEDULER_CHANNELS.GET_RECORDS, taskId),
			getRunningTaskIds: () => invokeIpc(ipc, SCHEDULER_CHANNELS.GET_RUNNING),
			getSessionLinks: () => invokeIpc(ipc, SCHEDULER_CHANNELS.GET_SESSION_LINKS),
			runTaskNow: (id) => invokeIpc(ipc, SCHEDULER_CHANNELS.RUN_NOW, id),
			abortTask: (id) => invokeIpc(ipc, SCHEDULER_CHANNELS.ABORT, id),
			getInboundWebhook: (taskId) => invokeIpc(ipc, SCHEDULER_CHANNELS.INBOUND_WEBHOOK_GET, taskId),
			setInboundWebhookEnabled: (taskId, enabled) =>
				invokeIpc(ipc, SCHEDULER_CHANNELS.INBOUND_WEBHOOK_SET_ENABLED, taskId, enabled),
			revealInboundWebhookSecret: (taskId) => invokeIpc(ipc, SCHEDULER_CHANNELS.INBOUND_WEBHOOK_REVEAL, taskId),
			rotateInboundWebhookSecret: (taskId) => invokeIpc(ipc, SCHEDULER_CHANNELS.INBOUND_WEBHOOK_ROTATE, taskId),
			onTaskEvent: (handler) => onIpc(ipc, SCHEDULER_CHANNELS.EVENT, handler),
		},
	};
}
