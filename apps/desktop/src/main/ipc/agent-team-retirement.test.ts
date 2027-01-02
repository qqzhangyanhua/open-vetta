import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentTeamRetirementApi } from "../../preload/apis/agent-team-retirement.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	teamPaths: [] as string[],
	profilePaths: [] as string[],
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("@vetta/action-rpc", () => ({
	getVettaHomePath: () => "/fake-home",
}));

vi.mock("../agent-team-retirement/agent-team-retirement-startup.js", () => ({
	whenLegacyAgentDataRetired: async () => {},
}));

vi.mock("../agent-team-retirement/agent-team-retirement-report.js", () => ({
	takeAgentTeamRetirementNotice: (dir: string) => {
		state.teamPaths.push(dir);
		return null;
	},
}));

vi.mock("../agent-team-retirement/agent-profile-retirement-report.js", () => ({
	takeAgentProfileRetirementNotice: (dir: string) => {
		state.profilePaths.push(dir);
		return null;
	},
}));

import { registerAgentTeamRetirementIpc } from "./agent-team-retirement.js";

describe("agent-team-retirement typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.teamPaths.length = 0;
		state.profilePaths.length = 0;
	});

	it("wires takeNotice and takeProfileNotice through preload and disposes cleanly", async () => {
		const dispose = registerAgentTeamRetirementIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
		} as unknown as IpcRenderer;
		const { agentTeamRetirement } = createAgentTeamRetirementApi(ipc);

		expect(await agentTeamRetirement.takeNotice()).toBeNull();
		expect(await agentTeamRetirement.takeProfileNotice()).toBeNull();
		expect(state.teamPaths).toEqual(["/fake-home/archive/agent-team"]);
		expect(state.profilePaths).toEqual(["/fake-home/archive/agent-profiles"]);

		dispose();
		expect(state.handlers.size).toBe(0);
	});
});
