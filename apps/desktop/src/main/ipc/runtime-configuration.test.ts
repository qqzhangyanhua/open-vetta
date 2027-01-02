import type { IpcRenderer, WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopRuntimeConfigurationCatalog } from "../../preload/api-types/runtime-configuration.js";
import { createRuntimeConfigurationApi } from "../../preload/apis/runtime-configuration.js";
import { RUNTIME_CONFIGURATION_CHANNELS } from "../../shared/runtime-configuration-ipc.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	setCalls: [] as Array<{ configurationId: string; patch: unknown }>,
	catalog: { snapshotId: "snap-1", definitionVersion: 1, entries: [] } as DesktopRuntimeConfigurationCatalog,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../runtime-configuration/runtime-configuration-composition.js", () => ({
	getDesktopRuntimeConfigurationService: () => ({
		list: async () => state.catalog,
		set: async (configurationId: string, patch: unknown) => {
			state.setCalls.push({ configurationId, patch });
			return { ...state.catalog, snapshotId: `snap-${configurationId}` };
		},
	}),
}));

import { registerRuntimeConfigurationIpc } from "./runtime-configuration.js";

describe("runtime-configuration typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.setCalls.length = 0;
	});

	it("wires list/set, validates ids and JSON patches, broadcasts changes, and disposes cleanly", async () => {
		const sent: Array<{ channel: string; payload: unknown }> = [];
		const webContents = {
			isDestroyed: () => false,
			send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
		} as unknown as WebContents;
		const dispose = registerRuntimeConfigurationIpc(webContents);

		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
			on: () => {},
			removeListener: () => {},
		} as unknown as IpcRenderer;
		const { runtimeConfiguration } = createRuntimeConfigurationApi(ipc);

		expect(await runtimeConfiguration.list()).toEqual(state.catalog);
		const updated = await runtimeConfiguration.set("tools", { enabled: true });
		expect(updated.snapshotId).toBe("snap-tools");
		expect(state.setCalls).toEqual([{ configurationId: "tools", patch: { enabled: true } }]);
		expect(sent).toEqual([
			{ channel: RUNTIME_CONFIGURATION_CHANNELS.CHANGED, payload: { configurationId: "tools" } },
		]);

		await expect(ipc.invoke(RUNTIME_CONFIGURATION_CHANNELS.SET, " bad ", { enabled: true })).rejects.toThrow(
			"Invalid Runtime Configuration id",
		);
		await expect(ipc.invoke(RUNTIME_CONFIGURATION_CHANNELS.SET, "tools", { bad: Number.NaN })).rejects.toThrow(
			"Invalid Runtime Configuration patch",
		);

		dispose();
		expect(state.handlers.size).toBe(0);
	});
});
