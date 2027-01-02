import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUiZoomApi } from "../../preload/apis/ui-zoom.js";
import { UI_ZOOM_CHANNELS } from "../../shared/ui-zoom-ipc.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;
type OnListener = (event: unknown, ...args: unknown[]) => void;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	mainListeners: new Map<string, Set<OnListener>>(),
	factor: 1,
	centers: [] as unknown[],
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
	webFrame: {
		getZoomFactor: () => state.factor,
		setZoomFactor: (next: number) => {
			state.factor = next;
		},
	},
}));

vi.mock("../ui-zoom/ui-zoom-service.js", () => ({
	getUiZoomFactor: () => state.factor,
	setUiZoomFactor: async (raw: unknown) => {
		state.factor = typeof raw === "number" ? raw : state.factor;
		return state.factor;
	},
	setTitlebarCenter: (raw: unknown) => state.centers.push(raw),
}));

import { registerUiZoomIpc } from "./ui-zoom.js";

describe("ui-zoom typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.mainListeners.clear();
		state.factor = 1;
		state.centers.length = 0;
	});

	it("wires get/set/titlebarCenter through preload and disposes handlers and listener cleanly", async () => {
		const dispose = registerUiZoomIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
			send: (channel: string, ...args: unknown[]) => {
				for (const listener of state.mainListeners.get(channel) ?? []) listener({}, ...args);
			},
			on: () => {},
			removeListener: () => {},
		} as unknown as IpcRenderer;
		const { uiZoom } = createUiZoomApi(ipc);

		expect(await uiZoom.get()).toBe(1);
		expect(await uiZoom.set(1.25)).toBe(1.25);
		uiZoom.reportTitlebarCenter(20);
		expect(state.centers).toEqual([20]);

		dispose();
		expect(state.handlers.size).toBe(0);
		expect(state.mainListeners.get(UI_ZOOM_CHANNELS.TITLEBAR_CENTER)?.size ?? 0).toBe(0);
	});
});
