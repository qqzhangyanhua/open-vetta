import type { WebContents } from "electron";
import type { AutomationTaskEvent, AutomationTaskInput, AutomationTaskPatch } from "../../shared/automation.js";
import { sendIpc } from "../../shared/ipc-contract.js";
import { SCHEDULER_CHANNELS } from "../../shared/scheduler-ipc.js";
import { getDesktopInboundWebhookServiceIfReady } from "../scheduler/inbound-webhook-service.js";
import type { SchedulerService } from "../scheduler/scheduler-service.js";
import { getRunningTaskIds } from "../scheduler/task-executor.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export type TaskEvent = AutomationTaskEvent;

const eventHandlers = new Set<(event: TaskEvent) => void>();

export function emitTaskEvent(event: TaskEvent): void {
	for (const handler of eventHandlers) {
		handler(event);
	}
}

function requireTaskId(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) {
		throw new Error("scheduler: taskId must be a non-empty string");
	}
	return value;
}

function requireObject<T>(value: unknown, label: string): T {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`scheduler: ${label} must be an object`);
	}
	return value as T;
}

export function registerSchedulerIpc(webContents: WebContents, service: SchedulerService): () => void {
	const eventHandler = (event: TaskEvent) => {
		sendIpc(webContents, SCHEDULER_CHANNELS.EVENT, event);
	};
	eventHandlers.add(eventHandler);
	const unsubscribeTasksChanged = service.onTasksChanged(() => {
		emitTaskEvent({ type: "tasks.changed" });
	});

	return composeDisposers(
		unsubscribeTasksChanged,
		() => {
			eventHandlers.delete(eventHandler);
		},
		handleIpc(SCHEDULER_CHANNELS.GET_TASKS, async () => await service.listTasks()),
		handleIpc(
			SCHEDULER_CHANNELS.CREATE_TASK,
			async (_event, task) => await service.createTask(requireObject<AutomationTaskInput>(task, "task")),
		),
		handleIpc(SCHEDULER_CHANNELS.UPDATE_TASK, async (_event, id, patch) => {
			await service.updateTask(requireTaskId(id), requireObject<AutomationTaskPatch>(patch, "patch"));
		}),
		handleIpc(SCHEDULER_CHANNELS.DELETE_TASK, async (_event, id) => {
			await service.deleteTask(requireTaskId(id));
		}),
		handleIpc(SCHEDULER_CHANNELS.TOGGLE_TASK, async (_event, id) => {
			await service.toggleTask(requireTaskId(id));
		}),
		handleIpc(SCHEDULER_CHANNELS.DISABLE_TASK, async (_event, id) => {
			await service.setEnabled(requireTaskId(id), false);
		}),
		handleIpc(
			SCHEDULER_CHANNELS.GET_RECORDS,
			async (_event, taskId) => await service.getHistory(requireTaskId(taskId)),
		),
		handleIpc(SCHEDULER_CHANNELS.GET_RUNNING, async () => getRunningTaskIds()),
		handleIpc(SCHEDULER_CHANNELS.GET_SESSION_LINKS, async () => await service.listSessionLinks()),
		handleIpc(SCHEDULER_CHANNELS.ABORT, async (_event, taskId) => {
			await service.abort(requireTaskId(taskId));
		}),
		handleIpc(SCHEDULER_CHANNELS.RUN_NOW, async (_event, taskId) => {
			await service.runNow(requireTaskId(taskId));
		}),
		handleIpc(SCHEDULER_CHANNELS.INBOUND_WEBHOOK_GET, async (_event, taskId) => {
			const id = requireTaskId(taskId);
			const webhooks = getDesktopInboundWebhookServiceIfReady();
			if (!webhooks) throw new Error("Inbound webhook service is not initialized");
			return await webhooks.getStatus(id);
		}),
		handleIpc(SCHEDULER_CHANNELS.INBOUND_WEBHOOK_SET_ENABLED, async (_event, taskId, enabled) => {
			const id = requireTaskId(taskId);
			if (typeof enabled !== "boolean") throw new Error("scheduler: enabled must be a boolean");
			const webhooks = getDesktopInboundWebhookServiceIfReady();
			if (!webhooks) throw new Error("Inbound webhook service is not initialized");
			return await webhooks.setEnabled(id, enabled);
		}),
		handleIpc(SCHEDULER_CHANNELS.INBOUND_WEBHOOK_REVEAL, async (_event, taskId) => {
			const id = requireTaskId(taskId);
			const webhooks = getDesktopInboundWebhookServiceIfReady();
			if (!webhooks) throw new Error("Inbound webhook service is not initialized");
			return await webhooks.revealSecret(id);
		}),
		handleIpc(SCHEDULER_CHANNELS.INBOUND_WEBHOOK_ROTATE, async (_event, taskId) => {
			const id = requireTaskId(taskId);
			const webhooks = getDesktopInboundWebhookServiceIfReady();
			if (!webhooks) throw new Error("Inbound webhook service is not initialized");
			return await webhooks.rotateSecret(id);
		}),
	);
}
