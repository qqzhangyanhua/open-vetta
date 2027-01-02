import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcRenderer, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestFileInfo } from "../../preload/api-types/debug.js";
import { createSystemApi } from "../../preload/apis/system.js";
import { registerDebugIpc } from "./debug.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	listRequests: [] as Array<{ projectName: string; sessionId: string }>,
	requestFiles: [
		{
			filename: "req-1.json",
			path: "/tmp/req-1.json",
			model: "claude-sonnet",
			inputTokens: 100,
			outputTokens: 50,
			costTotal: 0.01,
			timestamp: 1000,
			size: 256,
		},
	] as RequestFileInfo[],
	cleared: 0,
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

vi.mock("../debug-writer.js", () => ({
	listRequestFiles: async (projectName: string, sessionId: string) => {
		fake.listRequests.push({ projectName, sessionId });
		return fake.requestFiles;
	},
	clearDebugDir: async () => {
		fake.cleared += 1;
	},
}));

const INVOKE_CHANNELS = [
	"vetta:debug:parse-tool-calls",
	"vetta:debug:list-request-files",
	"vetta:debug:clear-debug-dir",
];

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	return { api: createSystemApi(ipc, {} as WebUtils).debug, invoke };
}

describe("debug preload/main contract", () => {
	let dispose: () => void = () => {};
	let tempDir = "";

	beforeEach(async () => {
		fake.handlers.clear();
		fake.listRequests = [];
		fake.cleared = 0;
		tempDir = await mkdtemp(join(tmpdir(), "vetta-debug-ipc-"));
		dispose = registerDebugIpc();
	});

	afterEach(async () => {
		dispose();
		await rm(tempDir, { recursive: true, force: true });
	});

	it("registers all debug channels and removes them cleanly on teardown", () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);

		dispose = registerDebugIpc();
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
	});

	it("parses tool calls from a session file, lists request files, and clears the debug dir", async () => {
		const { api } = connectRenderer();
		const sessionPath = join(tempDir, "session.jsonl");
		await writeFile(
			sessionPath,
			[
				JSON.stringify({
					type: "message",
					timestamp: "2026-12-31T00:00:00Z",
					message: {
						role: "assistant",
						content: [
							{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } },
							{ type: "toolCall", id: "call-2", name: "bash", arguments: { command: "ls" } },
						],
					},
				}),
				JSON.stringify({
					type: "message",
					timestamp: "2026-12-31T00:00:01Z",
					message: {
						role: "toolResult",
						toolCallId: "call-1",
						content: [{ type: "text", text: "ok" }],
						isError: false,
					},
				}),
			].join("\n"),
			"utf8",
		);

		expect(await api.parseToolCalls(sessionPath)).toEqual([
			{
				id: "1",
				toolName: "read",
				toolCallId: "call-1",
				timestamp: "2026-12-31T00:00:00Z",
				args: { path: "a.ts" },
				result: [{ type: "text", text: "ok" }],
				isError: false,
			},
			{
				id: "2",
				toolName: "bash",
				toolCallId: "call-2",
				timestamp: "2026-12-31T00:00:00Z",
				args: { command: "ls" },
				result: undefined,
				isError: false,
			},
		]);
		expect(await api.parseToolCalls(join(tempDir, "missing.jsonl"))).toEqual([]);

		expect(await api.listRequestFiles("demo", "s1")).toEqual(fake.requestFiles);
		expect(fake.listRequests).toEqual([{ projectName: "demo", sessionId: "s1" }]);

		await api.clearDebugDir();
		expect(fake.cleared).toBe(1);
	});

	it("rejects empty or non-string arguments", async () => {
		const { invoke } = connectRenderer();

		await expect(invoke("vetta:debug:parse-tool-calls", "")).rejects.toThrow("Invalid sessionPath");
		await expect(invoke("vetta:debug:list-request-files", "", "s1")).rejects.toThrow("Invalid projectName");
		await expect(invoke("vetta:debug:list-request-files", "demo", 42)).rejects.toThrow("Invalid sessionId");
	});
});
