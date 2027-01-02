import { EventEmitter } from "node:events";
import type { IpcRenderer } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	DesktopExternalInvocationEvent,
	DesktopExternalInvocationProgramStatus,
} from "../../preload/api-types/external-invocation.js";
import { createExternalInvocationApi } from "../../preload/apis/external-invocation.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type RendererListener = (event: unknown, ...args: unknown[]) => void;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	disposeHostCount: 0,
	recoverCount: 0,
	listAgentsCount: 0,
	retriedLedgers: [] as string[],
	startedRequests: [] as unknown[],
	writtenInputs: [] as Array<{ invocationId: string; data: string }>,
	resized: [] as Array<{ invocationId: string; cols: number; rows: number }>,
	stopped: [] as string[],
	transcriptLookups: 0,
	sessionSubscribers: new Map<string, Set<(update: DesktopExternalInvocationEvent) => void>>(),
	runningSubscribers: new Set<(sessionIds: readonly string[]) => void>(),
	programStatusSubscribers: new Set<(statuses: readonly DesktopExternalInvocationProgramStatus[]) => void>(),
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Duplicate handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
}));

vi.mock("../external-invocation/host.js", () => ({
	disposeExternalInvocationHost: () => {
		fake.disposeHostCount += 1;
	},
	externalAgentDetector: () => ({
		list: async () => {
			fake.listAgentsCount += 1;
			return [
				{ id: "codex", label: "Codex", executable: "/usr/local/bin/codex", processForm: "interactive" as const },
			];
		},
	}),
	externalInvocationService: () => ({
		recover: async () => {
			fake.recoverCount += 1;
		},
		start: async (request: unknown) => {
			fake.startedRequests.push(request);
			return { invocationId: "inv-1" };
		},
		subscribe: (sessionId: string, listener: (update: DesktopExternalInvocationEvent) => void) => {
			let set = fake.sessionSubscribers.get(sessionId);
			if (!set) {
				set = new Set();
				fake.sessionSubscribers.set(sessionId, set);
			}
			set.add(listener);
			return () => set.delete(listener);
		},
		subscribeRunning: (listener: (sessionIds: readonly string[]) => void) => {
			fake.runningSubscribers.add(listener);
			return () => fake.runningSubscribers.delete(listener);
		},
		subscribeProgramStatuses: (listener: (statuses: readonly DesktopExternalInvocationProgramStatus[]) => void) => {
			fake.programStatusSubscribers.add(listener);
			return () => fake.programStatusSubscribers.delete(listener);
		},
		writeInput: (invocationId: string, data: string) => {
			fake.writtenInputs.push({ invocationId, data });
		},
		resize: (invocationId: string, cols: number, rows: number) => {
			fake.resized.push({ invocationId, cols, rows });
		},
		stop: (invocationId: string) => {
			fake.stopped.push(invocationId);
		},
		readOutput: (sessionId: string, invocationId: string) =>
			sessionId === "sess-1" && invocationId === "inv-1" ? { head: "hi", tail: "bye", discardedBytes: 0 } : null,
		recordedDirectoryExists: (cwd: string) => cwd === "/work/demo",
		origins: () => [{ externalSessionId: "ext-1", sessionId: "sess-1", invocationId: "inv-1" }],
		sessionAgents: () => [{ sessionId: "sess-1", agentId: "codex", externalSessionId: "ext-1" }],
		describe: (sessionId: string, invocationId: string) =>
			sessionId === "sess-1" && invocationId === "inv-1"
				? {
						invocationId,
						agentId: "codex",
						prompt: "check",
						cwd: "/work/demo",
						status: "completed" as const,
						exitCode: 0,
						failureReason: null,
						interruptReason: null,
						discardedBytes: 0,
						outputPath: "/tmp/out.log",
						startedAt: "2026-01-01T00:00:00.000Z",
						endedAt: "2026-01-01T00:01:00.000Z",
						externalSessionId: "ext-1",
						ordinal: 1,
					}
				: null,
	}),
	invalidateExternalAgentDetectorCache: () => {},
	isExternalAgentRunning: () => false,
	resolveExternalSessionsRootForWorkspace: async () => "/sessions",
	retryExternalInvocationLedger: async (sessionId: string) => {
		fake.retriedLedgers.push(sessionId);
	},
}));

vi.mock("../external-invocation/transcript.js", () => ({
	locateExternalInvocationTranscript: async () => {
		fake.transcriptLookups += 1;
		return { state: "found" as const, path: "/sessions/ext-1.jsonl" };
	},
}));

vi.mock("../working-copies/desktop-working-copies.js", () => ({
	getDesktopWorkingCopies: () => ({}),
}));

import { registerExternalInvocationIpc } from "./external-invocation.js";

function connectRenderer(senderId = 10) {
	const listeners = new Map<string, Set<RendererListener>>();
	const senderEvents = new EventEmitter();
	let destroyed = false;
	const sender = Object.assign(senderEvents, {
		id: senderId,
		isDestroyed: () => destroyed,
		send: (channel: string, ...args: unknown[]) => {
			for (const listener of listeners.get(channel) ?? []) listener({}, ...args);
		},
	});
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({ sender }, ...args);
	};
	const ipc = {
		invoke,
		on: (channel: string, listener: RendererListener) => {
			let set = listeners.get(channel);
			if (!set) {
				set = new Set();
				listeners.set(channel, set);
			}
			set.add(listener);
		},
		removeListener: (channel: string, listener: RendererListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;
	return {
		api: createExternalInvocationApi(ipc).externalInvocations,
		invoke,
		destroySender: () => {
			destroyed = true;
			senderEvents.emit("destroyed");
		},
	};
}

describe("external invocation preload/main IPC contract", () => {
	let handle: ReturnType<typeof registerExternalInvocationIpc>;

	beforeEach(() => {
		fake.handlers.clear();
		fake.disposeHostCount = 0;
		fake.recoverCount = 0;
		fake.listAgentsCount = 0;
		fake.retriedLedgers = [];
		fake.startedRequests = [];
		fake.writtenInputs = [];
		fake.resized = [];
		fake.stopped = [];
		fake.transcriptLookups = 0;
		fake.sessionSubscribers.clear();
		fake.runningSubscribers.clear();
		fake.programStatusSubscribers.clear();
		handle = registerExternalInvocationIpc();
	});

	afterEach(() => {
		handle.teardown();
	});

	it("routes agent listing, start, PTY control, output/origin queries, and cached transcript lookup", async () => {
		const { api } = connectRenderer();

		await expect(api.listAgents()).resolves.toEqual([
			{ id: "codex", label: "Codex", executable: "/usr/local/bin/codex", processForm: "interactive" },
		]);
		await expect(
			api.start({
				sessionId: "sess-1",
				cwd: "/work/demo",
				prompt: "fix tests",
				agentId: "codex",
				cols: 120,
				rows: 40,
			}),
		).resolves.toEqual({ invocationId: "inv-1" });
		expect(fake.startedRequests).toHaveLength(1);

		await api.writeInput("inv-1", "ls\n");
		await api.resize("inv-1", 100, 30);
		await api.stop("inv-1");
		expect(fake.writtenInputs).toEqual([{ invocationId: "inv-1", data: "ls\n" }]);
		expect(fake.resized).toEqual([{ invocationId: "inv-1", cols: 100, rows: 30 }]);
		expect(fake.stopped).toEqual(["inv-1"]);

		await expect(api.readOutput("sess-1", "inv-1")).resolves.toEqual({ head: "hi", tail: "bye", discardedBytes: 0 });
		await expect(api.recordedDirectoryExists("/work/demo")).resolves.toBe(true);
		await expect(api.recordedDirectoryExists("")).resolves.toBe(false);
		await expect(api.origins()).resolves.toEqual([
			{ externalSessionId: "ext-1", sessionId: "sess-1", invocationId: "inv-1" },
		]);
		await expect(api.sessionAgents()).resolves.toEqual([
			{ sessionId: "sess-1", agentId: "codex", externalSessionId: "ext-1" },
		]);

		await expect(api.transcript("sess-1", "inv-1")).resolves.toEqual({
			state: "found",
			path: "/sessions/ext-1.jsonl",
		});
		await expect(api.transcript("sess-1", "inv-1")).resolves.toEqual({
			state: "found",
			path: "/sessions/ext-1.jsonl",
		});
		expect(fake.transcriptLookups).toBe(1);
	});

	it("pushes session events filtered by sessionId, running lists, and program statuses", async () => {
		const { api } = connectRenderer();
		const receivedEvents: DesktopExternalInvocationEvent[] = [];
		const receivedRunning: Array<readonly string[]> = [];
		const receivedStatuses: Array<readonly DesktopExternalInvocationProgramStatus[]> = [];

		const unsubSession = api.subscribe("sess-1", (event) => receivedEvents.push(event));
		const unsubRunning = api.subscribeRunning((ids) => receivedRunning.push(ids));
		const unsubStatuses = api.subscribeProgramStatuses?.((statuses) => receivedStatuses.push(statuses));

		await vi.waitFor(() => expect(fake.sessionSubscribers.get("sess-1")?.size).toBe(1));
		await vi.waitFor(() => expect(fake.runningSubscribers.size).toBe(1));
		await vi.waitFor(() => expect(fake.programStatusSubscribers.size).toBe(1));
		expect(fake.retriedLedgers).toEqual(["sess-1"]);

		for (const listener of fake.sessionSubscribers.get("sess-1") ?? []) {
			listener({ type: "output", sessionId: "sess-1", invocationId: "inv-1", chunk: "ok" });
			listener({ type: "output", sessionId: "other", invocationId: "inv-2", chunk: "ignored" });
		}
		for (const listener of fake.runningSubscribers) listener(["sess-1"]);
		for (const listener of fake.programStatusSubscribers) {
			listener([
				{
					sessionId: "sess-1",
					invocationId: "inv-1",
					agentId: "codex",
					facet: { state: "working", message: "running", observedAt: 1000 },
				},
			]);
		}

		expect(receivedEvents).toEqual([{ type: "output", sessionId: "sess-1", invocationId: "inv-1", chunk: "ok" }]);
		expect(receivedRunning).toEqual([["sess-1"]]);
		expect(receivedStatuses).toHaveLength(1);

		unsubSession();
		unsubRunning();
		unsubStatuses?.();
		await vi.waitFor(() => expect(fake.sessionSubscribers.get("sess-1")?.size).toBe(0));
	});

	it("validates arguments, warms once, and cleans up all handlers on teardown and re-registration", async () => {
		const { invoke } = connectRenderer();

		await expect(invoke("external-invocation:write-input", "", "x")).rejects.toThrow(
			"invocationId must be a non-empty string",
		);
		await expect(invoke("external-invocation:write-input", "inv-1", 42)).rejects.toThrow("data must be a string");
		await expect(invoke("external-invocation:resize", "inv-1", "bad", 20)).rejects.toThrow(
			"cols and rows must be numbers",
		);
		await expect(invoke("external-invocation:read-output", "", "inv-1")).rejects.toThrow(
			"sessionId must be a non-empty string",
		);

		handle.warm();
		handle.warm();
		expect(fake.listAgentsCount).toBe(1);
		expect(fake.recoverCount).toBe(1);

		handle.teardown();
		expect(fake.disposeHostCount).toBe(1);
		expect(fake.handlers.size).toBe(0);

		handle = registerExternalInvocationIpc();
		expect(fake.handlers.has("external-invocation:list-agents")).toBe(true);
		expect(fake.handlers.has("external-invocation:restore-working-copy")).toBe(true);
	});
});
