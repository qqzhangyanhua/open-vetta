import type { WorkingCopy, WorkingCopyPort } from "@vetta/runtime-node/working-copy";
import type { IpcRenderer } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExternalInvocationApi } from "../../preload/apis/external-invocation.js";
import { registerExternalInvocationIpc } from "./external-invocation.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const BASE_COPY: WorkingCopy = {
	id: "external-inv-1",
	kind: "git-worktree",
	coordinatorDir: "/work/app",
	path: "/copies/external-inv-1/app",
	cwd: "/copies/external-inv-1/app",
	status: "open",
};

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	stopped: [] as string[],
	copyState: "open" as "open" | "discarded" | "gone",
	landed: [] as string[],
	discarded: [] as string[],
	restored: [] as string[],
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
}));

vi.mock("../external-invocation/host.js", () => ({
	disposeExternalInvocationHost: () => {},
	externalAgentDetector: () => ({ list: async () => [] }),
	externalInvocationService: () => ({
		recover: async () => {},
		stop: (invocationId: string) => {
			fake.stopped.push(invocationId);
		},
	}),
	invalidateExternalAgentDetectorCache: () => {},
	isExternalAgentRunning: () => false,
	resolveExternalSessionsRootForWorkspace: async () => null,
	retryExternalInvocationLedger: async () => {},
}));

vi.mock("../working-copies/desktop-working-copies.js", () => ({
	getDesktopWorkingCopies: (): Pick<WorkingCopyPort, "get" | "changes" | "land" | "discard" | "restore"> => ({
		get: async (id) => {
			if (id !== BASE_COPY.id || fake.copyState === "gone") return undefined;
			return { ...BASE_COPY, status: fake.copyState };
		},
		changes: async () => [
			{
				path: "src/app.ts",
				before: { content: Buffer.from("old\n"), executable: false },
				after: { content: Buffer.from("new\n"), executable: false },
			},
		],
		land: async (id) => {
			fake.landed.push(id);
			return { status: "landed", files: ["src/app.ts"], landingId: "land-1" };
		},
		discard: async (id) => {
			fake.discarded.push(id);
			fake.copyState = "discarded";
			return { ...BASE_COPY, status: "discarded" };
		},
		restore: async (id) => {
			fake.restored.push(id);
			fake.copyState = "open";
			return { ...BASE_COPY, status: "open" };
		},
	}),
}));

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	return { api: createExternalInvocationApi(ipc).externalInvocations, invoke };
}

describe("external invocation working-copy preload/main contract", () => {
	let teardown: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.stopped = [];
		fake.copyState = "open";
		fake.landed = [];
		fake.discarded = [];
		fake.restored = [];
		teardown = registerExternalInvocationIpc().teardown;
	});

	afterEach(() => {
		teardown();
	});

	it("reviews, discards, restores, and lands an external working copy through typed IPC", async () => {
		const { api } = connectRenderer();

		const initial = await api.reviewWorkingCopy("inv-1");
		expect(initial).toMatchObject({
			state: "open",
			files: [{ path: "src/app.ts", change: "modified", omitted: null }],
		});

		await api.discardWorkingCopy("inv-1");
		expect(fake.stopped).toEqual(["inv-1"]);
		expect(fake.discarded).toEqual(["external-inv-1"]);
		expect(await api.reviewWorkingCopy("inv-1")).toEqual({ state: "discarded" });

		await api.restoreWorkingCopy("inv-1");
		expect(fake.restored).toEqual(["external-inv-1"]);
		expect(await api.reviewWorkingCopy("inv-1")).toMatchObject({ state: "open" });

		expect(await api.landWorkingCopy("inv-1")).toEqual({ status: "landed", files: ["src/app.ts"] });
		expect(fake.landed).toEqual(["external-inv-1"]);
	});

	it("rejects empty or non-string invocationId on working-copy restore and tears down cleanly", async () => {
		const { invoke } = connectRenderer();

		await expect(invoke("external-invocation:restore-working-copy", "")).rejects.toThrow(
			"invocationId must be a non-empty string",
		);
		await expect(invoke("external-invocation:restore-working-copy", 42)).rejects.toThrow(
			"invocationId must be a non-empty string",
		);
		expect(fake.restored).toEqual([]);

		teardown();
		expect(fake.handlers.has("external-invocation:restore-working-copy")).toBe(false);
	});
});
