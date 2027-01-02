import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createExternalAppsApi } from "../../preload/apis/external-apps.js";
import { EXTERNAL_APPS_CHANNELS } from "../../shared/external-apps.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	listCalls: [] as unknown[],
	openCalls: [] as unknown[],
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../external-apps/host.js", () => ({
	getExternalAppsService: () => ({
		list: async (options: unknown) => {
			state.listCalls.push(options);
			return [{ id: "vscode", label: "VS Code", kind: "editor" }];
		},
		open: async (request: unknown) => {
			state.openCalls.push(request);
			return { ok: true };
		},
	}),
}));

import { registerExternalAppsIpc } from "./external-apps.js";

describe("external-apps typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.listCalls.length = 0;
		state.openCalls.length = 0;
	});

	it("wires list/open through preload, rejects unknown apps, and disposes cleanly", async () => {
		const dispose = registerExternalAppsIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
		} as unknown as IpcRenderer;
		const { externalApps } = createExternalAppsApi(ipc);

		expect(await externalApps.list({ forceRefresh: true })).toEqual([
			{ id: "vscode", label: "VS Code", kind: "editor" },
		]);
		expect(await externalApps.open({ appId: "vscode", targetPath: "/repo" })).toEqual({ ok: true });
		expect(state.listCalls).toEqual([{ forceRefresh: true }]);
		expect(state.openCalls).toEqual([{ appId: "vscode", targetPath: "/repo" }]);

		await expect(ipc.invoke(EXTERNAL_APPS_CHANNELS.open, { appId: "unknown", targetPath: "/repo" })).rejects.toThrow(
			"unknown external application id",
		);
		await expect(ipc.invoke(EXTERNAL_APPS_CHANNELS.open, { appId: "vscode", targetPath: "  " })).rejects.toThrow(
			"targetPath must be a non-empty string",
		);

		dispose();
		expect(state.handlers.size).toBe(0);
	});
});
