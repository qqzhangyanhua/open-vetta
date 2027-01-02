import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	PLUGIN_REMOTE_VIEW_CHANNELS,
	type PluginRemoteCallResult,
	type PluginRemoteViewSlot,
} from "../../shared/plugin-remote-views-ipc.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

import { registerRemotePluginViewsIpc } from "./remote-plugin-views.js";

describe("remote-plugin-views typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
	});

	it("sanitizes slot lists and call responses and disposes handlers and bridge", async () => {
		const recordedSlots: PluginRemoteViewSlot[][] = [];
		const responses: Array<{ requestId: string; result: PluginRemoteCallResult }> = [];
		let bridgeDisposals = 0;

		const dispose = registerRemotePluginViewsIpc({
			views: { setSlots: (slots) => recordedSlots.push([...slots]) },
			calls: {
				respond: (requestId, result) => responses.push({ requestId, result }),
				dispose: () => {
					bridgeDisposals += 1;
				},
			},
		});

		const setSlots = state.handlers.get(PLUGIN_REMOTE_VIEW_CHANNELS.SET_SLOTS);
		const callResponse = state.handlers.get(PLUGIN_REMOTE_VIEW_CHANNELS.CALL_RESPONSE);
		if (!setSlots || !callResponse) throw new Error("Handlers not registered");

		await setSlots({}, [{ toolName: "bash", pluginId: "demo" }, { toolName: 123 }, null]);
		await callResponse({}, "req-1", { ok: true, value: { count: 2 } });
		await callResponse({}, "req-2", { ok: false, code: "inactive", message: "offline" });
		await callResponse({}, 999, { ok: true });

		expect(recordedSlots).toEqual([[{ toolName: "bash", pluginId: "demo" }]]);
		expect(responses).toEqual([
			{ requestId: "req-1", result: { ok: true, value: { count: 2 } } },
			{ requestId: "req-2", result: { ok: false, code: "inactive", message: "offline" } },
		]);

		dispose();
		expect(state.handlers.size).toBe(0);
		expect(bridgeDisposals).toBe(1);
	});
});
