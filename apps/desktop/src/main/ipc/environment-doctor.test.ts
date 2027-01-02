import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEnvironmentDoctorApi } from "../../preload/apis/environment-doctor.js";
import { ENVIRONMENT_DOCTOR_CHANNELS } from "../../shared/environment-doctor.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	scanCalls: [] as unknown[],
	updateCalls: [] as string[],
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../environment-doctor/host.js", () => ({
	getEnvironmentDoctorService: () => ({
		scan: async (options: unknown) => {
			state.scanCalls.push(options);
			return { checkedAt: 100, updatesChecked: true, agents: [], checks: [] };
		},
		updateCli: async (agentId: string) => {
			state.updateCalls.push(agentId);
			return { agentId, ok: true, previousVersion: "1.0.0", currentVersion: "1.1.0", output: "ok" };
		},
	}),
}));

vi.mock("./external-invocation.js", () => ({
	invalidateExternalAgentDetectorCache: () => {},
	isExternalAgentRunning: () => false,
}));

import { registerEnvironmentDoctorIpc } from "./environment-doctor.js";

describe("environment-doctor typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.scanCalls.length = 0;
		state.updateCalls.length = 0;
	});

	it("wires scan/updateCli through preload, validates CLI ids, and disposes cleanly", async () => {
		const dispose = registerEnvironmentDoctorIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
		} as unknown as IpcRenderer;
		const { environmentDoctor } = createEnvironmentDoctorApi(ipc);

		const report = await environmentDoctor.scan({ checkUpdates: true });
		expect(report.updatesChecked).toBe(true);
		const updated = await environmentDoctor.updateCli("codex");
		expect(updated).toMatchObject({ agentId: "codex", ok: true, currentVersion: "1.1.0" });
		expect(state.scanCalls).toEqual([{ checkUpdates: true }]);
		expect(state.updateCalls).toEqual(["codex"]);

		await expect(ipc.invoke(ENVIRONMENT_DOCTOR_CHANNELS.updateCli, "unknown-cli")).rejects.toThrow(
			"unknown external CLI id",
		);

		dispose();
		expect(state.handlers.size).toBe(0);
	});
});
