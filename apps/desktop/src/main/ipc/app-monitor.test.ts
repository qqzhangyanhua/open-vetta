import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppMonitorEvent, UsageReport } from "../../preload/api-types/app-monitor.js";
import { createAppMonitorApi } from "../../preload/apis/app-monitor.js";
import { APP_MONITOR_CHANNELS } from "../../shared/app-monitor-ipc.js";
import { createDefaultAppMonitorData } from "../app-monitor/app-monitor-data.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;
type OnListener = (event: unknown, ...args: unknown[]) => void;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	mainListeners: new Map<string, Set<OnListener>>(),
	recordedEvents: [] as AppMonitorEvent[],
	userActivities: 0,
	usageReport: {
		timeZone: "UTC",
		today: "2026-01-10",
		series: [],
		days: [],
	} as UsageReport,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
		on: (channel: string, listener: OnListener) => {
			let set = state.mainListeners.get(channel);
			if (!set) {
				set = new Set();
				state.mainListeners.set(channel, set);
			}
			set.add(listener);
		},
		removeListener: (channel: string, listener: OnListener) => {
			state.mainListeners.get(channel)?.delete(listener);
		},
	},
}));

vi.mock("../app-monitor/app-monitor-service.js", () => ({
	getAppMonitorSnapshot: () => {
		const data = createDefaultAppMonitorData();
		data.engagement.activeDayStreak = 4;
		data.sessions.messages = 12;
		data.usage.inputTokens = 100;
		data.usage.outputTokens = 50;
		data.inputPromptRefs.byRef["skill:review"] = { kind: "skill", name: "review", used: 3, lastUsedAt: 1234 };
		return data;
	},
	getAppMonitorUsageReport: () => state.usageReport,
	recordAppMonitorEvent: (event: AppMonitorEvent) => state.recordedEvents.push(event),
	recordAppMonitorUserActivity: () => {
		state.userActivities += 1;
	},
}));

import { registerAppMonitorIpc } from "./app-monitor.js";

describe("app-monitor typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.mainListeners.clear();
		state.recordedEvents.length = 0;
		state.userActivities = 0;
	});

	it("wires preload appMonitor API to main handlers, filters malformed events, and disposes cleanly", async () => {
		const dispose = registerAppMonitorIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
			send: (channel: string, ...args: unknown[]) => {
				for (const listener of state.mainListeners.get(channel) ?? []) {
					listener({}, ...args);
				}
			},
		} as unknown as IpcRenderer;

		const { appMonitor } = createAppMonitorApi(ipc);

		const usage = await appMonitor.getAchievementUsage();
		expect(usage.activeDayStreak).toBe(4);
		expect(usage.messages).toBe(12);
		expect(usage.totalTokens).toBe(150);

		const promptRefs = await appMonitor.getPromptRefUsage();
		expect(promptRefs).toEqual({ "skill:review": { used: 3, lastUsedAt: 1234 } });

		const report = await appMonitor.getUsageReport();
		expect(report).toEqual(state.usageReport);

		appMonitor.recordEvent({
			type: "settings.changed",
			tab: "general",
			action: "changed",
			target: "theme",
			value: "dark",
		});
		ipc.send(APP_MONITOR_CHANNELS.RECORD_EVENT, { type: "invalid" });
		ipc.send(APP_MONITOR_CHANNELS.USER_ACTIVITY);

		expect(state.recordedEvents).toEqual([
			{ type: "settings.changed", tab: "general", action: "changed", target: "theme", value: "dark" },
		]);
		expect(state.userActivities).toBe(1);

		dispose();
		expect(state.handlers.size).toBe(0);
		expect(state.mainListeners.get(APP_MONITOR_CHANNELS.USER_ACTIVITY)?.size ?? 0).toBe(0);
		expect(state.mainListeners.get(APP_MONITOR_CHANNELS.RECORD_EVENT)?.size ?? 0).toBe(0);
	});
});
