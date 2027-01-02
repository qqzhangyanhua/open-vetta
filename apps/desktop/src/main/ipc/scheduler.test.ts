import type { IpcRenderer, WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSchedulerApi } from "../../preload/apis/scheduler.js";
import type { AutomationTaskEvent, AutomationTaskInput, ScheduledTask } from "../../shared/automation.js";
import { SCHEDULER_CHANNELS } from "../../shared/scheduler-ipc.js";
import type { SchedulerService } from "../scheduler/scheduler-service.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;
type EventListener = (event: unknown, ...args: unknown[]) => void;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	rendererListeners: new Map<string, Set<EventListener>>(),
	runningIds: ["task-1"] as string[],
	webhookReady: true,
	webhookCalls: [] as Array<{ op: string; args: unknown[] }>,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../scheduler/task-executor.js", () => ({
	getRunningTaskIds: () => state.runningIds,
}));

vi.mock("../scheduler/inbound-webhook-service.js", () => ({
	getDesktopInboundWebhookServiceIfReady: () =>
		state.webhookReady
			? {
					getStatus: async (taskId: string) => {
						state.webhookCalls.push({ op: "getStatus", args: [taskId] });
						return { enabled: true, url: "http://127.0.0.1/hook", hasSecret: true };
					},
					setEnabled: async (taskId: string, enabled: boolean) => {
						state.webhookCalls.push({ op: "setEnabled", args: [taskId, enabled] });
						return { enabled, url: "http://127.0.0.1/hook", hasSecret: true };
					},
					revealSecret: async (taskId: string) => {
						state.webhookCalls.push({ op: "revealSecret", args: [taskId] });
						return { secret: "sec-1", url: "http://127.0.0.1/hook" };
					},
					rotateSecret: async (taskId: string) => {
						state.webhookCalls.push({ op: "rotateSecret", args: [taskId] });
						return { secret: "sec-2", url: "http://127.0.0.1/hook" };
					},
				}
			: null,
}));

import { emitTaskEvent, registerSchedulerIpc } from "./scheduler.js";

describe("scheduler typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.rendererListeners.clear();
		state.webhookReady = true;
		state.webhookCalls.length = 0;
	});

	it("wires all 15 invoke handlers, event forwarding, boundary validation, and clean disposal", async () => {
		const ops: Array<{ op: string; args: unknown[] }> = [];
		let onTasksChangedCb: (() => void) | undefined;
		let unsubscribed = false;

		const fakeTask: ScheduledTask = {
			id: "task-1",
			name: "Nightly",
			prompt: "Check logs",
			schedule: { kind: "daily", hour: 9, minute: 0 },
			runTarget: { mode: "new-session", projectCwd: "/repo" },
			enabled: true,
			createdAt: 1,
			updatedAt: 1,
			lastRunAt: null,
			lastRunStatus: null,
		};

		const service = {
			onTasksChanged: (cb: () => void) => {
				onTasksChangedCb = cb;
				return () => {
					unsubscribed = true;
				};
			},
			listTasks: async () => [fakeTask],
			createTask: async (input: AutomationTaskInput) => {
				ops.push({ op: "createTask", args: [input] });
				return fakeTask;
			},
			updateTask: async (id: string, patch: unknown) => ops.push({ op: "updateTask", args: [id, patch] }),
			deleteTask: async (id: string) => ops.push({ op: "deleteTask", args: [id] }),
			toggleTask: async (id: string) => ops.push({ op: "toggleTask", args: [id] }),
			setEnabled: async (id: string, enabled: boolean) => ops.push({ op: "setEnabled", args: [id, enabled] }),
			getHistory: async (taskId: string) => {
				ops.push({ op: "getHistory", args: [taskId] });
				return [];
			},
			listSessionLinks: async () => [],
			abort: async (taskId: string) => ops.push({ op: "abort", args: [taskId] }),
			runNow: async (taskId: string) => ops.push({ op: "runNow", args: [taskId] }),
		} as unknown as SchedulerService;

		const sentEvents: AutomationTaskEvent[] = [];
		const webContents = {
			send: (channel: string, event: AutomationTaskEvent) => {
				if (channel === SCHEDULER_CHANNELS.EVENT) {
					sentEvents.push(event);
					for (const listener of state.rendererListeners.get(channel) ?? []) listener({}, event);
				}
			},
		} as unknown as WebContents;

		const dispose = registerSchedulerIpc(webContents, service);
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
			on: (channel: string, listener: EventListener) => {
				let set = state.rendererListeners.get(channel);
				if (!set) {
					set = new Set();
					state.rendererListeners.set(channel, set);
				}
				set.add(listener);
			},
			removeListener: (channel: string, listener: EventListener) => {
				state.rendererListeners.get(channel)?.delete(listener);
			},
		} as unknown as IpcRenderer;

		const { scheduler } = createSchedulerApi(ipc);
		const receivedByPreload: AutomationTaskEvent[] = [];
		const unsub = scheduler.onTaskEvent((e) => receivedByPreload.push(e));

		expect(await scheduler.getTasks()).toEqual([fakeTask]);
		expect(await scheduler.getRunningTaskIds()).toEqual(["task-1"]);
		expect(await scheduler.getSessionLinks()).toEqual([]);
		await scheduler.createTask({
			name: "Nightly",
			prompt: "Check logs",
			schedule: { kind: "daily", hour: 9, minute: 0 },
			runTarget: { mode: "new-session", projectCwd: "/repo" },
			enabled: true,
		});
		await scheduler.updateTask("task-1", { name: "Renamed" });
		await scheduler.toggleTask("task-1");
		await scheduler.disableTask("task-1");
		await scheduler.getRecords("task-1");
		await scheduler.runTaskNow("task-1");
		await scheduler.abortTask("task-1");
		await scheduler.deleteTask("task-1");

		expect(await scheduler.getInboundWebhook("task-1")).toMatchObject({ enabled: true });
		expect(await scheduler.setInboundWebhookEnabled("task-1", false)).toMatchObject({ enabled: false });
		expect(await scheduler.revealInboundWebhookSecret("task-1")).toMatchObject({ secret: "sec-1" });
		expect(await scheduler.rotateInboundWebhookSecret("task-1")).toMatchObject({ secret: "sec-2" });

		onTasksChangedCb?.();
		emitTaskEvent({ type: "record.updated", taskId: "task-1" });
		expect(receivedByPreload).toEqual([{ type: "tasks.changed" }, { type: "record.updated", taskId: "task-1" }]);
		expect(sentEvents).toHaveLength(2);

		await expect(ipc.invoke(SCHEDULER_CHANNELS.INBOUND_WEBHOOK_SET_ENABLED, "task-1", "yes")).rejects.toThrow(
			"enabled must be a boolean",
		);
		await expect(ipc.invoke(SCHEDULER_CHANNELS.DELETE_TASK, "")).rejects.toThrow("taskId must be a non-empty string");

		unsub();
		dispose();
		expect(unsubscribed).toBe(true);
		expect(state.handlers.size).toBe(0);
	});
});
