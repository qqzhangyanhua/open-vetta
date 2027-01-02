import { join } from "node:path";
import type { AssistantMessage } from "@vetta/ai";
import type {
	CodingAgentRuntimeComposition,
	CodingAgentRuntimeToolRegistration,
} from "@vetta/coding-agent/composition";
import type { RpcSessionInitialization, RpcSessionState } from "@vetta/coding-agent/rpc";
import type { RuntimeHostSession, SessionEvent } from "@vetta/runtime-core";
import { resolveSessionIdFromPath } from "@vetta/runtime-node/conversation";
import { describe, expect, test } from "vitest";
import { type CreateImRpcSessionAdapterOptions, createImRpcSessionAdapter } from "../src/rpc/rpc-session-adapter.js";
import { RpcSessionEventAdapter } from "../src/rpc/rpc-session-event-adapter.js";

describe("IM RPC session adapter", () => {
	test("projects current identity asynchronously and follows rollover for state and memory flush", async () => {
		const fixture = createAdapterFixture();
		const stateCapability = required(fixture.adapter.state);
		const memoryCapability = required(fixture.adapter.memory);

		await expect(stateCapability.readState()).resolves.toMatchObject({
			sessionId: "session-1",
			sessionFile: "session-1.conversation.jsonl",
			steeringMode: "all",
			followUpMode: "one-at-a-time",
			isCompacting: true,
			autoCompactionEnabled: true,
			pendingMessageCount: 2,
		} satisfies Partial<RpcSessionState>);

		fixture.setIdentity("session-2", "session-2.conversation.jsonl");
		await expect(stateCapability.readState()).resolves.toMatchObject({
			sessionId: "session-2",
			sessionFile: "session-2.conversation.jsonl",
		});
		await expect(memoryCapability.flushMemory()).resolves.toBe(4);
		expect(fixture.flushedSessions).toEqual(["session-2"]);
	});

	test("registers the existing IM attachment tool and releases all owned resources once", async () => {
		const fixture = createAdapterFixture();
		await fixture.adapter.initialize(createInitialization());

		expect(fixture.registeredTools).toEqual([
			expect.objectContaining({
				tool: { name: "im_send_attachment" },
				scopeUse: ["im-claw"],
				category: "im",
			}),
		]);

		await fixture.adapter.dispose();
		await fixture.adapter.dispose();
		expect(fixture.unregisteredTools).toEqual(["im_send_attachment"]);
		expect(fixture.sessionDisposals).toBe(1);
		expect(fixture.runtimeDisposals).toBe(1);
	});

	test("keeps RPC admission closed and retries only failed owned resources", async () => {
		const fixture = createAdapterFixture();
		await fixture.adapter.initialize(createInitialization());
		fixture.failNextSessionDispose(new Error("session cleanup failed"));

		const first = fixture.adapter.dispose();
		const concurrent = fixture.adapter.dispose();
		await expect(first).rejects.toThrow("Failed to dispose IM RPC resources");
		await expect(concurrent).rejects.toThrow("Failed to dispose IM RPC resources");
		expect(fixture.unregisteredTools).toEqual(["im_send_attachment"]);
		expect(fixture.runtimeDisposals).toBe(1);

		await expect(fixture.adapter.dispose()).resolves.toBeUndefined();
		expect(fixture.sessionDisposals).toBe(2);
		expect(fixture.unregisteredTools).toEqual(["im_send_attachment"]);
		expect(fixture.runtimeDisposals).toBe(1);
	});

	test("fails closed when the required host bridge is absent", async () => {
		const fixture = createAdapterFixture();
		const initialization = createInitialization();

		await expect(fixture.adapter.initialize({ ...initialization, hostBridge: undefined })).rejects.toThrow(
			"requires a host bridge",
		);
		expect(fixture.registeredTools).toEqual([]);
	});

	test("fails closed when the runtime tool activation scenario is not IM", () => {
		expect(() => createAdapterFixture("cli")).toThrow("requires runtime scenario im-claw, received cli");
	});

	test("delegates session transitions through the active session host", async () => {
		const fixture = createAdapterFixture();
		const sessionCapability = required(fixture.adapter.session);

		await expect(sessionCapability.newSession("parent.conversation.jsonl")).resolves.toBe(true);
		await expect(sessionCapability.switchSession("next.conversation.jsonl")).resolves.toBe(true);
		await expect(sessionCapability.fork("entry-1")).resolves.toEqual({ text: "fork prompt", cancelled: false });

		expect(fixture.newSessionCalls).toEqual([{ parentSession: "parent.conversation.jsonl" }]);
		expect(fixture.switchSessionCalls).toEqual(["next.conversation.jsonl"]);
		expect(fixture.forkCalls).toEqual(["entry-1"]);
	});

	test("keeps RPC success, state and the next prompt on the committed target", async () => {
		const fixture = createAdapterFixture();
		fixture.onNextSwitchSession(async () => {
			fixture.setIdentity("session-2", "session-2.conversation.jsonl");
			return { cancelled: false };
		});

		await expect(required(fixture.adapter.session).switchSession("session-2.conversation.jsonl")).resolves.toBe(true);
		await expect(required(fixture.adapter.state).readState()).resolves.toMatchObject({
			sessionId: "session-2",
			sessionFile: "session-2.conversation.jsonl",
		});
		await expect(required(fixture.adapter.turn).prompt("after cleanup", { source: "rpc" })).resolves.toBeUndefined();
		expect(fixture.promptRequests.at(-1)).toEqual({
			sessionId: "session-2",
			request: {
				text: "after cleanup",
				images: undefined,
				streamingBehavior: undefined,
			},
		});
	});

	test("delivers agent_end only after the active turn command has settled", async () => {
		const fixture = createAdapterFixture();
		const frames: unknown[] = [];
		fixture.adapter.subscribe((frame) => frames.push(frame));
		let finishPrompt: (() => void) | undefined;
		fixture.onNextPrompt(
			() =>
				new Promise((resolve) => {
					finishPrompt = () => resolve({ kind: "started" });
					fixture.emit(sessionEvent({ type: "session.lifecycle", phase: "agent_end" }));
				}),
		);

		const prompt = required(fixture.adapter.turn).prompt("hello", { source: "rpc" });
		await Promise.resolve();
		expect(frames).toEqual([]);

		finishPrompt?.();
		await prompt;
		expect(frames).toEqual([{ type: "agent_end" }]);
	});

	test("reports a failed turn result when no terminal event was emitted", async () => {
		const fixture = createAdapterFixture();
		fixture.onNextPrompt(async () => ({ status: "failed", error: { message: "turn setup failed" } }));

		await expect(required(fixture.adapter.turn).prompt("hello", { source: "rpc" })).rejects.toThrow(
			"turn setup failed",
		);
	});

	test("uses agent_end as the sole outcome when a failed result already emitted the terminal event", async () => {
		const fixture = createAdapterFixture();
		const frames: unknown[] = [];
		fixture.adapter.subscribe((frame) => frames.push(frame));
		fixture.onNextPrompt(async () => {
			fixture.emit(sessionEvent({ type: "session.lifecycle", phase: "agent_end" }));
			return { status: "failed", error: { message: "Provider stream failed" } };
		});

		await expect(required(fixture.adapter.turn).prompt("hello", { source: "rpc" })).resolves.toBeUndefined();
		expect(frames).toEqual([{ type: "agent_end" }]);
	});

	test("uses agent_end as the sole outcome when the turn command throws after the terminal event", async () => {
		const fixture = createAdapterFixture();
		const frames: unknown[] = [];
		fixture.adapter.subscribe((frame) => frames.push(frame));
		fixture.onNextPrompt(async () => {
			fixture.emit(sessionEvent({ type: "session.lifecycle", phase: "agent_end" }));
			throw new Error("late turn rejection");
		});

		await expect(required(fixture.adapter.turn).prompt("hello", { source: "rpc" })).resolves.toBeUndefined();
		expect(frames).toEqual([{ type: "agent_end" }]);
	});

	test("discovers prompt and skill commands without enabling Extension command cutover", () => {
		const fixture = createAdapterFixture();

		expect(required(fixture.adapter.commands).readCommands()).toEqual([
			{
				name: "review",
				description: "Review changes",
				source: "prompt",
				location: "project",
				path: "prompts/review.md",
			},
			{
				name: "skill:deploy",
				description: "Deploy safely",
				source: "skill",
				location: "user",
				path: "skills/deploy/SKILL.md",
			},
		]);
	});

	test("uses an explicitly supplied Extension command host before entering the model turn", async () => {
		const executedExtensionCommands: string[] = [];
		const checkedQueueCommands: string[] = [];
		const fixture = createAdapterFixture("im-claw", {
			tryExecute: async (text: string) => {
				if (!text.startsWith("/extension")) return false;
				executedExtensionCommands.push(text);
				return true;
			},
			throwIfExtensionCommand: (text: string) => {
				checkedQueueCommands.push(text);
				if (text.startsWith("/extension")) throw new Error("cannot queue extension command");
			},
			readCommands: () => [{ name: "extension", source: "extension" }],
		});
		const turn = required(fixture.adapter.turn);

		await expect(turn.prompt("/extension value", { source: "rpc" })).resolves.toBeUndefined();
		expect(executedExtensionCommands).toEqual(["/extension value"]);
		expect(fixture.promptRequests).toEqual([]);
		await expect(turn.prompt("normal", { source: "rpc" })).resolves.toBeUndefined();
		expect(fixture.promptRequests).toHaveLength(1);
		await expect(turn.steer("/extension queued", undefined)).rejects.toThrow("cannot queue extension command");
		await expect(turn.followUp("/extension queued", undefined)).rejects.toThrow("cannot queue extension command");
		expect(checkedQueueCommands).toEqual(["/extension queued", "/extension queued"]);
		expect(required(fixture.adapter.commands).readCommands()[0]).toEqual({
			name: "extension",
			source: "extension",
		});
	});
});

describe("RPC session event compatibility", () => {
	test("adapts a top-level assistant channel event only at the RPC boundary", () => {
		const adapter = new RpcSessionEventAdapter();
		const partial = { role: "assistant", content: [] } as unknown as AssistantMessage;
		const event = {
			schemaVersion: 1,
			channel: "assistant",
			sessionId: "session-1",
			eventId: "event-1",
			timestamp: 100,
			source: "agent",
			turnId: "turn-1",
			modelCallIndex: 0,
			sequence: 2,
			type: "text_delta",
			contentIndex: 0,
			delta: "hello",
			partial,
		} satisfies SessionEvent;

		expect(adapter.map(event)).toEqual([
			{
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello", partial },
			},
		]);
	});

	test("maps the event fields consumed by IM gateway without claiming full legacy parity", () => {
		const adapter = new RpcSessionEventAdapter();
		const frames = [
			...adapter.map(sessionEvent({ type: "session.lifecycle", phase: "agent_start" })),
			...adapter.map(sessionEvent({ type: "session.lifecycle", phase: "turn_start" })),
			...adapter.map(
				sessionEvent({
					type: "tool.start",
					toolCallId: "call-1",
					toolName: "read",
					args: { path: "README.md" },
					startedAt: 10,
				}),
			),
			...adapter.map(
				sessionEvent({
					type: "tool.end",
					toolCallId: "call-1",
					toolName: "read",
					isError: false,
					result: { content: [] },
					startedAt: 10,
					durationMs: 5,
					phases: [],
				}),
			),
			...adapter.map(
				sessionEvent({
					type: "session.path_changed",
					previousSessionId: "session-1",
					previousPath: "one.conversation.jsonl",
					path: "two.conversation.jsonl",
					reason: "rollover",
				}),
			),
			...adapter.map(sessionEvent({ type: "session.lifecycle", phase: "turn_end" })),
			...adapter.map(sessionEvent({ type: "session.lifecycle", phase: "agent_end" })),
		];

		expect(frames).toEqual([
			{ type: "agent_start" },
			{ type: "turn_start", turnIndex: 0, timestamp: 100 },
			{
				type: "tool_execution_start",
				toolCallId: "call-1",
				toolName: "read",
				args: { path: "README.md" },
				startedAt: 10,
			},
			{
				type: "tool_execution_end",
				toolCallId: "call-1",
				toolName: "read",
				isError: false,
				result: { content: [] },
				startedAt: 10,
				durationMs: 5,
				phases: [],
			},
			{
				type: "session_path_changed",
				from: "one.conversation.jsonl",
				to: "two.conversation.jsonl",
				reason: "rollover",
			},
			{ type: "turn_end", turnIndex: 0 },
			{ type: "agent_end" },
		]);
	});
});

describe("Runtime conversation path identity", () => {
	test("accepts only canonical Runtime files directly under the configured repository", () => {
		const root = join("C:\\", "sessions");
		const sessionId = "session/with unsafe path";
		const encoded = Buffer.from(sessionId, "utf8").toString("base64url");

		expect(resolveSessionIdFromPath(root, join(root, `${encoded}.conversation.jsonl`))).toBe(sessionId);
		expect(resolveSessionIdFromPath(root, join(root, "legacy.jsonl"))).toBeUndefined();
		expect(resolveSessionIdFromPath(root, join(root, "nested", `${encoded}.conversation.jsonl`))).toBeUndefined();
		expect(resolveSessionIdFromPath(root, join(root, "..", `${encoded}.conversation.jsonl`))).toBeUndefined();
	});
});

function createAdapterFixture(
	scenario: CodingAgentRuntimeComposition["scenario"] = "im-claw",
	extensionCommandHost?: CreateImRpcSessionAdapterOptions["extensionCommandHost"],
) {
	let sessionId = "session-1";
	let sessionPath = "session-1.conversation.jsonl";
	let listener: ((event: SessionEvent) => void) | undefined;
	const flushedSessions: string[] = [];
	const registeredTools: CodingAgentRuntimeToolRegistration[] = [];
	const unregisteredTools: string[] = [];
	const promptRequests: Array<{ sessionId: string; request: unknown }> = [];
	const newSessionCalls: unknown[] = [];
	const switchSessionCalls: string[] = [];
	const forkCalls: string[] = [];
	let sessionDisposals = 0;
	let runtimeDisposals = 0;
	let nextSessionDisposeError: Error | undefined;
	let nextPromptHandler: ((activeSessionId: string, request: unknown) => Promise<unknown>) | undefined;
	let nextSwitchSessionHandler: ((targetPath: string) => Promise<{ cancelled: boolean }>) | undefined;

	const disposeSession = async () => {
		sessionDisposals += 1;
		if (nextSessionDisposeError) {
			const err = nextSessionDisposeError;
			nextSessionDisposeError = undefined;
			throw err;
		}
	};
	const disposeRuntime = async () => {
		runtimeDisposals += 1;
	};
	const session = {
		get sessionId() {
			return sessionId;
		},
		get sessionPath() {
			return sessionPath;
		},
		prompt: async (request: unknown) => {
			promptRequests.push({ sessionId, request });
			const override = nextPromptHandler;
			nextPromptHandler = undefined;
			return override ? override(sessionId, request) : { kind: "started" };
		},
		abort: async () => {},
		readState: () => ({
			thinkingLevel: "medium",
			isStreaming: false,
			messageCount: 1,
			contextPercent: 10,
			contextWindow: 100,
			activeToolNames: [],
		}),
		readCompactionState: () => ({ isCompacting: true, autoCompactionEnabled: true }),
		readQueueModes: () => ({ steering: "all", followUp: "one-at-a-time" }),
		readPendingMessageCount: () => 2,
		readName: () => undefined,
		readDocument: () => ({
			identity: { sessionId, createdAt: 0 },
			entries: [],
			activeLeafId: null,
		}),
		readAvailableModels: () => [],
		subscribe: (handler: (event: SessionEvent) => void) => {
			listener = handler;
			return () => {
				listener = undefined;
			};
		},
		dispose: disposeSession,
	} as unknown as RuntimeHostSession;
	const runtime = {
		scenario,
		tools: {
			registerTool: (registration: CodingAgentRuntimeToolRegistration) => {
				registeredTools.push(registration);
			},
			unregisterTool: (name: string) => {
				unregisteredTools.push(name);
				return true;
			},
		},
		flushMemory: async (targetSessionId: string) => {
			flushedSessions.push(targetSessionId);
			return 4;
		},
		dispose: disposeRuntime,
	} as unknown as CodingAgentRuntimeComposition;
	const sessionHost = {
		readSession: () => session,
		startActiveSessionOperation: <T>(operation: (active: RuntimeHostSession) => Promise<T>) => operation(session),
		subscribe: (handler: (event: SessionEvent) => void) => session.subscribe(handler),
		newSession: async (options?: { parentSession?: string }) => {
			newSessionCalls.push(options);
			return { cancelled: false };
		},
		switchSession: async (targetPath: string) => {
			switchSessionCalls.push(targetPath);
			const override = nextSwitchSessionHandler;
			nextSwitchSessionHandler = undefined;
			return override ? override(targetPath) : { cancelled: false };
		},
		fork: async (entryId: string) => {
			forkCalls.push(entryId);
			return { text: "fork prompt", cancelled: false };
		},
		dispose: disposeSession,
	};
	const hostToolRegistration = {
		tool: { name: "im_send_attachment" },
		scopeUse: ["im-claw"],
		category: "im",
	} as unknown as CodingAgentRuntimeToolRegistration;
	const resourceLoader = {
		getPrompts: () => ({
			prompts: [
				{
					name: "review",
					description: "Review changes",
					content: "Review the changes",
					source: "project",
					filePath: "prompts/review.md",
				},
			],
			diagnostics: [],
		}),
		getSkills: () => ({
			skills: [
				{
					name: "deploy",
					description: "Deploy safely",
					source: "user",
					filePath: "skills/deploy/SKILL.md",
					baseDir: "skills/deploy",
					disableModelInvocation: false,
					content: "Deploy safely",
				},
			],
			diagnostics: [],
		}),
	} as CreateImRpcSessionAdapterOptions["resourceLoader"];
	return {
		adapter: createImRpcSessionAdapter({
			sessionHost,
			runtime,
			resourceLoader,
			extensionCommandHost,
			createHostToolRegistration: () => hostToolRegistration,
		}),
		flushedSessions,
		registeredTools,
		unregisteredTools,
		promptRequests,
		newSessionCalls,
		switchSessionCalls,
		forkCalls,
		get sessionDisposals() {
			return sessionDisposals;
		},
		get runtimeDisposals() {
			return runtimeDisposals;
		},
		failNextSessionDispose(error: Error) {
			nextSessionDisposeError = error;
		},
		onNextPrompt(handler: (activeSessionId: string, request: unknown) => Promise<unknown>) {
			nextPromptHandler = handler;
		},
		onNextSwitchSession(handler: (targetPath: string) => Promise<{ cancelled: boolean }>) {
			nextSwitchSessionHandler = handler;
		},
		emit(event: SessionEvent) {
			listener?.(event);
		},
		setIdentity(nextSessionId: string, nextSessionPath: string) {
			sessionId = nextSessionId;
			sessionPath = nextSessionPath;
		},
	};
}

function createInitialization(): RpcSessionInitialization {
	return {
		uiContext: {} as RpcSessionInitialization["uiContext"],
		hostBridge: { sendAttachment: async () => ({}) },
		onShutdownRequested: () => {},
		onExtensionError: () => {},
	};
}

function sessionEvent(
	event:
		| { readonly type: "session.lifecycle"; readonly phase: "agent_start" | "turn_start" | "turn_end" | "agent_end" }
		| {
				readonly type: "tool.start";
				readonly toolCallId: string;
				readonly toolName: string;
				readonly args: unknown;
				readonly startedAt: number;
		  }
		| {
				readonly type: "tool.end";
				readonly toolCallId: string;
				readonly toolName: string;
				readonly isError: boolean;
				readonly result: unknown;
				readonly startedAt: number;
				readonly durationMs: number;
				readonly phases: [];
		  }
		| {
				readonly type: "session.path_changed";
				readonly previousSessionId: string;
				readonly previousPath: string;
				readonly path: string;
				readonly reason: string;
		  },
): SessionEvent {
	return {
		schemaVersion: 1,
		sessionId: "session-1",
		eventId: "event-1",
		timestamp: 100,
		source: "runtime-core",
		...event,
	} as SessionEvent;
}

function required<T>(value: T | undefined): T {
	if (!value) throw new Error("Expected capability");
	return value;
}
