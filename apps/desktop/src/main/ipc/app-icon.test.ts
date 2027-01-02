import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAppIconApi } from "../../preload/apis/app-icon.js";
import type { AppIconId } from "../../shared/app-icon.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	iconId: "default" as AppIconId,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../app-icon/app-icon-service.js", () => ({
	getAppIconId: () => state.iconId,
	setAppIconId: async (raw: unknown) => {
		state.iconId = raw as AppIconId;
		return state.iconId;
	},
}));

import { registerAppIconIpc } from "./app-icon.js";

describe("app-icon typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.iconId = "default";
	});

	it("wires get/set, invokes onChanged callback, and disposes cleanly", async () => {
		let changedCount = 0;
		const dispose = registerAppIconIpc(() => {
			changedCount += 1;
		});
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
			on: () => {},
			removeListener: () => {},
		} as unknown as IpcRenderer;
		const { appIcon } = createAppIconApi(ipc);

		expect(await appIcon.get()).toBe("default");
		expect(await appIcon.set("dark" as AppIconId)).toBe("dark");
		expect(changedCount).toBe(1);

		dispose();
		expect(state.handlers.size).toBe(0);
	});
});
