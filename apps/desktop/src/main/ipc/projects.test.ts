import type { IpcRenderer } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createProjectApi } from "../../preload/apis/project.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	ops: [] as Array<{ op: string; args: unknown[] }>,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../projects/project-service-instance.js", () => ({
	getDesktopProjectService: () => ({
		list: async () => ({ workspacePath: "/ws", projects: [{ path: "/ws/a", name: "a" }], archivedProjects: [] }),
		create: async (name: string, path?: string) => {
			state.ops.push({ op: "create", args: [name, path] });
			return { path: path ?? `/ws/${name}`, name };
		},
		open: async (path: string, name?: string) => {
			state.ops.push({ op: "open", args: [path, name] });
			return { path, name };
		},
		rename: async (path: string, name: string) => {
			state.ops.push({ op: "rename", args: [path, name] });
			return { path, name };
		},
		archive: async (path: string) => state.ops.push({ op: "archive", args: [path] }),
		unarchive: async (path: string) => state.ops.push({ op: "unarchive", args: [path] }),
		remove: async (path: string) => state.ops.push({ op: "remove", args: [path] }),
	}),
}));

import { registerProjectsIpc } from "./projects.js";

describe("projects typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.ops.length = 0;
	});

	it("wires all 7 project CRUD channels through preload and disposes cleanly", async () => {
		const dispose = registerProjectsIpc();
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
			on: () => {},
			removeListener: () => {},
		} as unknown as IpcRenderer;

		const { project } = createProjectApi(ipc);

		expect(await project.list()).toEqual({
			workspacePath: "/ws",
			projects: [{ path: "/ws/a", name: "a" }],
			archivedProjects: [],
		});
		expect(await project.create({ name: "demo" })).toEqual({ path: "/ws/demo", name: "demo" });
		expect(await project.open({ path: "/ws/demo", name: "Demo" })).toEqual({ path: "/ws/demo", name: "Demo" });
		expect(await project.rename({ path: "/ws/demo", name: "Renamed" })).toEqual({
			path: "/ws/demo",
			name: "Renamed",
		});
		await project.archive("/ws/demo");
		await project.unarchive("/ws/demo");
		await project.remove("/ws/demo");

		expect(state.ops).toEqual([
			{ op: "create", args: ["demo", undefined] },
			{ op: "open", args: ["/ws/demo", "Demo"] },
			{ op: "rename", args: ["/ws/demo", "Renamed"] },
			{ op: "archive", args: ["/ws/demo"] },
			{ op: "unarchive", args: ["/ws/demo"] },
			{ op: "remove", args: ["/ws/demo"] },
		]);

		dispose();
		expect(state.handlers.size).toBe(0);
	});
});
