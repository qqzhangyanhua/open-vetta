import { PassThrough } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { createRpcCommandDispatcher } from "../../src/rpc/rpc-command-dispatcher.js";
import { type RpcFrameTransport, runRpcModeWithCapabilities } from "../../src/rpc/rpc-mode.js";
import {
	RPC_FULL_SESSION_PROFILE,
	RPC_IM_SESSION_PROFILE,
	type RpcSessionCapabilities,
	type RpcSessionInitialization,
} from "../../src/rpc/rpc-session-capabilities.js";
import type { RpcCommand, RpcResponse, RpcSessionState, RpcSlashCommand } from "../../src/rpc/rpc-types.js";

describe("RPC command dispatcher", () => {
	test("dispatches the complete valid command surface through grouped capabilities", async () => {
		const { session, log } = createSessionCapabilities();
		const emittedFrames: unknown[] = [];
		const longOperationController = new AbortController();
		const dispatch = createRpcCommandDispatcher(session, (frame) => emittedFrames.push(frame), {
			longOperationSignal: longOperationController.signal,
		});
		const commands: RpcCommand[] = [
			{ id: "prompt", type: "prompt", message: "hello", streamingBehavior: "steer" },
			{ id: "steer", type: "steer", message: "steer" },
			{ id: "follow", type: "follow_up", message: "follow" },
			{ id: "abort", type: "abort" },
			{ id: "new", type: "new_session", parentSession: "parent.jsonl" },
			{ id: "state", type: "get_state" },
			{ id: "model", type: "set_model", provider: "missing", modelId: "missing" },
			{ id: "cycle-model", type: "cycle_model" },
			{ id: "models", type: "get_available_models" },
			{ id: "thinking", type: "set_thinking_level", level: "high" },
			{ id: "cycle-thinking", type: "cycle_thinking_level" },
			{ id: "steering-mode", type: "set_steering_mode", mode: "one-at-a-time" },
			{ id: "follow-mode", type: "set_follow_up_mode", mode: "all" },
			{ id: "compact", type: "compact", customInstructions: "keep facts" },
			{ id: "auto-compact", type: "set_auto_compaction", enabled: false },
			{ id: "flush", type: "flush_memory" },
			{ id: "auto-retry", type: "set_auto_retry", enabled: false },
			{ id: "abort-retry", type: "abort_retry" },
			{ id: "bash", type: "bash", command: "echo ok" },
			{ id: "abort-bash", type: "abort_bash" },
			{ id: "stats", type: "get_session_stats" },
			{ id: "export", type: "export_html", outputPath: "out.html" },
			{ id: "switch", type: "switch_session", sessionPath: "other.jsonl" },
			{ id: "fork", type: "fork", entryId: "entry-1" },
			{ id: "fork-messages", type: "get_fork_messages" },
			{ id: "last-text", type: "get_last_assistant_text" },
			{ id: "name", type: "set_session_name", name: "  named  " },
			{ id: "messages", type: "get_messages" },
			{ id: "commands", type: "get_commands" },
		];

		const responses: RpcResponse[] = [];
		for (const command of commands) {
			responses.push(await dispatch(command));
		}

		expect(responses.map(({ command }) => command)).toEqual(commands.map(({ type }) => type));
		expect(responses.find(({ command }) => command === "set_model")).toMatchObject({
			success: false,
			error: "Model not found: missing/missing",
		});
		expect(responses.find(({ command }) => command === "flush_memory")).toMatchObject({
			success: true,
			data: { written: 3 },
		});
		expect(responses.find(({ command }) => command === "compact")).toMatchObject({
			success: true,
			data: { summary: "summary", firstKeptEntryId: "kept", tokensBefore: 42 },
		});
		expect(responses.find(({ command }) => command === "get_last_assistant_text")).toMatchObject({
			success: true,
			data: { text: undefined },
		});
		expect(log.sessionNames).toEqual(["named"]);
		expect(log.newSessionParents).toEqual(["parent.jsonl"]);
		expect(log.compactCalls).toEqual([{ customInstructions: "keep facts", signal: longOperationController.signal }]);
		expect(log.flushMemorySignals).toEqual([longOperationController.signal]);
		expect(log.bashCalls).toEqual([{ command: "echo ok", signal: longOperationController.signal }]);
		expect(emittedFrames).toEqual([]);
	});

	test("acknowledges prompt immediately and reports its later failure as a correlated response", async () => {
		const { session } = createSessionCapabilities();
		required(session.turn).prompt = async () => {
			throw new Error("provider failed");
		};
		const frames: unknown[] = [];
		const backgroundTasks: Promise<void>[] = [];
		const dispatch = createRpcCommandDispatcher(session, (frame) => frames.push(frame), {
			onBackgroundTask: (task) => backgroundTasks.push(task),
		});

		const response = await dispatch({ id: "p1", type: "prompt", message: "hello" });
		await Promise.all(backgroundTasks);

		expect(response).toEqual({ id: "p1", type: "response", command: "prompt", success: true });
		expect(backgroundTasks).toHaveLength(1);
		expect(frames).toEqual([
			{
				id: "p1",
				type: "response",
				command: "prompt",
				success: false,
				error: "provider failed",
				errorCode: "command_failed",
				phase: "turn",
				recoverability: "continue_session",
			},
		]);
	});

	test("preserves empty session-name validation without invoking the session", async () => {
		const { session, log } = createSessionCapabilities();
		const dispatch = createRpcCommandDispatcher(session, () => {});

		await expect(dispatch({ id: "name", type: "set_session_name", name: "   " })).resolves.toEqual({
			id: "name",
			type: "response",
			command: "set_session_name",
			success: false,
			error: "Session name cannot be empty",
			errorCode: "invalid_request",
			phase: "command",
			recoverability: "user_action",
		});
		expect(log.sessionNames).toEqual([]);
	});

	test("returns a correlated error when a synchronous control command rejects", async () => {
		const { session } = createSessionCapabilities();
		required(session.session).switchSession = async () => {
			throw new Error("target session is locked");
		};
		const dispatch = createRpcCommandDispatcher(session, () => {});

		await expect(
			dispatch({ id: "switch-locked", type: "switch_session", sessionPath: "locked.jsonl" }),
		).resolves.toEqual({
			id: "switch-locked",
			type: "response",
			command: "switch_session",
			success: false,
			error: "target session is locked",
			errorCode: "command_failed",
			phase: "transition",
			recoverability: "continue_session",
		});
	});

	test("rejects commands outside the selected profile without invoking absent capabilities", async () => {
		const session: RpcSessionCapabilities = {
			profile: RPC_IM_SESSION_PROFILE,
			turn: {
				prompt: async () => {},
				steer: async () => {},
				followUp: async () => {},
				abort: async () => {},
			},
			state: {
				readState: async () => createRpcState(),
				readMessages: () => [],
			},
			memory: { flushMemory: async () => 0 },
			commands: { readCommands: () => [] },
			initialize: async () => {},
			subscribe: () => () => {},
			shutdown: async () => {},
			dispose: async () => {},
		};
		const dispatch = createRpcCommandDispatcher(session, () => {});

		await expect(dispatch({ id: "bash", type: "bash", command: "echo no" })).resolves.toEqual({
			id: "bash",
			type: "response",
			command: "bash",
			success: false,
			error: "Command bash is not supported by RPC profile greenfield-im",
			errorCode: "command_not_supported",
			phase: "command",
			recoverability: "user_action",
		});
	});

	test("wires validated JSONL frames, session events and awaited transport cleanup", async () => {
		const { session, log } = createSessionCapabilities();
		let initialization: RpcSessionInitialization | undefined;
		let eventListener: ((event: unknown) => void) | undefined;
		let unsubscribeCount = 0;
		session.initialize = async (input) => {
			initialization = input;
		};
		session.subscribe = (listener) => {
			eventListener = listener;
			return () => {
				unsubscribeCount += 1;
			};
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const chunks: Buffer[] = [];
		output.on("data", (chunk: Buffer) => chunks.push(chunk));
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());

		input.write('{"id":"state","type":"get_state"}\n');
		await vi.waitFor(() => expect(readOutputFrames(chunks)).toHaveLength(1));
		input.write('{"id":"invalid","type":"prompt"}\n');
		await vi.waitFor(() => expect(readOutputFrames(chunks)).toHaveLength(2));
		input.write('{"type":"future_command"}\n');
		await vi.waitFor(() => expect(readOutputFrames(chunks)).toHaveLength(3));
		eventListener?.({ type: "agent_end" });
		await vi.waitFor(() => expect(readOutputFrames(chunks)).toHaveLength(4));

		expect(readOutputFrames(chunks)).toEqual([
			expect.objectContaining({ id: "state", command: "get_state", success: true }),
			expect.objectContaining({
				command: "parse",
				success: false,
				error: "Failed to parse command: Invalid RPC frame",
			}),
			expect.objectContaining({
				command: "future_command",
				success: false,
				error: "Unknown command: future_command",
			}),
			{ type: "agent_end" },
		]);

		input.end();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));
		expect(unsubscribeCount).toBe(1);
		expect(log.disposeCount).toBe(1);
	});

	test("drains an accepted command before disposing after input closes", async () => {
		const { session, log } = createSessionCapabilities();
		let initialization: RpcSessionInitialization | undefined;
		let resolveState: ((state: RpcSessionState) => void) | undefined;
		let readStateCount = 0;
		let unsubscribeCount = 0;
		session.initialize = async (input) => {
			initialization = input;
		};
		session.subscribe = () => () => {
			unsubscribeCount += 1;
		};
		required(session.state).readState = () => {
			readStateCount += 1;
			return new Promise<RpcSessionState>((resolve) => {
				resolveState = resolve;
			});
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const chunks: Buffer[] = [];
		output.on("data", (chunk: Buffer) => chunks.push(chunk));
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());
		input.write('{"id":"drain-state","type":"get_state"}\n');
		await vi.waitFor(() => expect(readStateCount).toBe(1));
		input.end();
		await vi.waitFor(() => expect(unsubscribeCount).toBe(1));
		expect(log.disposeCount).toBe(0);

		required(resolveState)(createRpcState());
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));
		expect(readOutputFrames(chunks)).toEqual([
			expect.objectContaining({ id: "drain-state", command: "get_state", success: true }),
		]);
		expect(log.disposeCount).toBe(1);
	});

	test("cancels transport-scoped long operations before draining handlers and disposing", async () => {
		const { session } = createSessionCapabilities();
		const lifecycle: string[] = [];
		const signals: AbortSignal[] = [];
		required(session.context).compact = (_customInstructions, signal) =>
			settleWhenAborted(
				signal,
				{
					summary: "cancelled compact",
					firstKeptEntryId: "kept",
					tokensBefore: 1,
				},
				() => lifecycle.push("compact-aborted"),
				signals,
			);
		required(session.memory).flushMemory = (signal) =>
			settleWhenAborted(signal, 0, () => lifecycle.push("memory-aborted"), signals);
		required(session.bash).execute = (_command, signal) =>
			settleWhenAborted(
				signal,
				{ output: "", exitCode: undefined, cancelled: true, truncated: false },
				() => lifecycle.push("bash-aborted"),
				signals,
			);
		session.dispose = async () => {
			lifecycle.push("dispose");
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		input.write('{"id":"held-compact","type":"compact"}\n');
		input.write('{"id":"held-memory","type":"flush_memory"}\n');
		input.write('{"id":"held-bash","type":"bash","command":"hold"}\n');
		await vi.waitFor(() => expect(signals).toHaveLength(3));
		input.end();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));

		expect(new Set(signals).size).toBe(1);
		expect(lifecycle).toEqual(["compact-aborted", "memory-aborted", "bash-aborted", "dispose"]);
	});

	test("waits for an accepted prompt background task after session disposal before exiting", async () => {
		const { session, log } = createSessionCapabilities();
		let finishPrompt: (() => void) | undefined;
		let promptCount = 0;
		required(session.turn).prompt = () => {
			promptCount += 1;
			return new Promise<void>((resolve) => {
				finishPrompt = resolve;
			});
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		input.write('{"id":"background-prompt","type":"prompt","message":"hold"}\n');
		await vi.waitFor(() => expect(promptCount).toBe(1));
		input.end();
		await vi.waitFor(() => expect(log.disposeCount).toBe(1));
		expect(exitCodes).toEqual([]);

		required(finishPrompt)();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));
	});

	test("settles a prompt waiting on the Host Bridge before transport exit", async () => {
		const { session } = createSessionCapabilities();
		let initialization: RpcSessionInitialization | undefined;
		session.initialize = async (input) => {
			initialization = input;
		};
		required(session.turn).prompt = async () => {
			await required(required(initialization).hostBridge).sendAttachment({ path: "file.txt", kind: "file" });
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const chunks: Buffer[] = [];
		output.on("data", (chunk: Buffer) => chunks.push(chunk));
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code), true),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());
		input.write('{"id":"host-prompt","type":"prompt","message":"send"}\n');
		await vi.waitFor(() =>
			expect(readOutputFrames(chunks).some((frame) => isFrameType(frame, "host_request"))).toBe(true),
		);
		input.end();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));

		expect(
			readOutputFrames(chunks).filter(
				(frame) => isRpcResponse(frame) && frame.id === "host-prompt" && frame.command === "prompt",
			),
		).toEqual([
			expect.objectContaining({ success: true }),
			expect.objectContaining({ success: false, error: "RPC host bridge closed" }),
		]);
	});

	test("cancels a prompt waiting on Extension UI before transport exit", async () => {
		const { session } = createSessionCapabilities();
		let initialization: RpcSessionInitialization | undefined;
		let confirmation: boolean | undefined;
		session.initialize = async (input) => {
			initialization = input;
		};
		required(session.turn).prompt = async () => {
			confirmation = await required(initialization).uiContext.confirm("Confirm", "Continue?");
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const chunks: Buffer[] = [];
		output.on("data", (chunk: Buffer) => chunks.push(chunk));
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());
		input.write('{"id":"ui-prompt","type":"prompt","message":"confirm"}\n');
		await vi.waitFor(() =>
			expect(readOutputFrames(chunks).some((frame) => isFrameType(frame, "extension_ui_request"))).toBe(true),
		);
		input.end();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));

		expect(confirmation).toBe(false);
		expect(
			readOutputFrames(chunks).filter(
				(frame) => isRpcResponse(frame) && frame.id === "ui-prompt" && frame.command === "prompt",
			),
		).toEqual([expect.objectContaining({ success: true })]);
	});

	test("settles an active prompt during an Extension-requested shutdown", async () => {
		const { session, log } = createSessionCapabilities();
		let initialization: RpcSessionInitialization | undefined;
		let finishPrompt: (() => void) | undefined;
		let promptCount = 0;
		let abortCount = 0;
		session.initialize = async (input) => {
			initialization = input;
		};
		required(session.turn).prompt = () => {
			promptCount += 1;
			return new Promise<void>((resolve) => {
				finishPrompt = resolve;
			});
		};
		required(session.turn).abort = async () => {
			abortCount += 1;
			required(finishPrompt)();
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());
		input.write('{"id":"shutdown-prompt","type":"prompt","message":"hold"}\n');
		await vi.waitFor(() => expect(promptCount).toBe(1));
		required(initialization).onShutdownRequested();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));

		expect(log.shutdownCount).toBe(1);
		expect(abortCount).toBe(1);
		expect(log.disposeCount).toBe(1);
	});

	test("runs an Extension-requested shutdown exactly once across concurrent commands", async () => {
		const { session, log } = createSessionCapabilities();
		let initialization: RpcSessionInitialization | undefined;
		let finishShutdown: (() => void) | undefined;
		let shutdownCount = 0;
		const shutdownGate = new Promise<void>((resolve) => {
			finishShutdown = resolve;
		});
		session.initialize = async (input) => {
			initialization = input;
		};
		session.shutdown = () => {
			shutdownCount += 1;
			return shutdownGate;
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());
		required(initialization).onShutdownRequested();
		input.write('{"id":"shutdown-state-a","type":"get_state"}\n');
		input.write('{"id":"shutdown-state-b","type":"get_state"}\n');
		await vi.waitFor(() => expect(shutdownCount).toBeGreaterThan(0));
		await Promise.resolve();
		required(finishShutdown)();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));

		expect(shutdownCount).toBe(1);
		expect(log.disposeCount).toBe(1);
	});

	test("honors an asynchronous Extension shutdown request without another command", async () => {
		const { session, log } = createSessionCapabilities();
		let initialization: RpcSessionInitialization | undefined;
		session.initialize = async (input) => {
			initialization = input;
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());
		await Promise.resolve();
		required(initialization).onShutdownRequested();
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));

		expect(log.shutdownCount).toBe(1);
		expect(log.disposeCount).toBe(1);
	});

	test("does not re-enter an Extension callback while accepting its shutdown request", async () => {
		const { session, log } = createSessionCapabilities();
		const lifecycle: string[] = [];
		let initialization: RpcSessionInitialization | undefined;
		let shutdownCount = 0;
		session.initialize = async (input) => {
			initialization = input;
		};
		session.shutdown = async () => {
			shutdownCount += 1;
			lifecycle.push("session-shutdown");
		};
		const input = new PassThrough();
		const output = new PassThrough();
		const exitCodes: number[] = [];

		void runRpcModeWithCapabilities(
			session,
			createRpcModeOptions(input, output, (code) => exitCodes.push(code)),
		);
		await vi.waitFor(() => expect(initialization).toBeDefined());
		lifecycle.push("handler-before");
		required(initialization).onShutdownRequested();
		lifecycle.push("handler-after");
		expect(shutdownCount).toBe(0);
		await vi.waitFor(() => expect(exitCodes).toEqual([0]));

		expect(lifecycle).toEqual(["handler-before", "handler-after", "session-shutdown"]);
		expect(shutdownCount).toBe(1);
		expect(log.disposeCount).toBe(1);
	});

	test("disposes capabilities when RPC initialization fails", async () => {
		const { session, log } = createSessionCapabilities();
		session.initialize = async () => {
			throw new Error("initialization failed");
		};

		await expect(
			runRpcModeWithCapabilities(
				session,
				createRpcModeOptions(new PassThrough(), new PassThrough(), () => {}),
			),
		).rejects.toThrow("initialization failed");
		expect(log.disposeCount).toBe(1);
	});
});

function createRpcModeOptions(
	input: PassThrough,
	output: PassThrough,
	exit: (code: number) => void,
	enableHostBridge = false,
): {
	transport: RpcFrameTransport;
	exit: (code: number) => void;
	createRequestId: () => string;
	enableHostBridge?: boolean;
} {
	return {
		transport: new TestRpcFrameTransport(input, output),
		exit,
		createRequestId: () => "test-request-id",
		...(enableHostBridge ? { enableHostBridge: true } : {}),
	};
}

class TestRpcFrameTransport implements RpcFrameTransport {
	private onLine: ((line: string) => void) | undefined;
	private onClose: (() => void) | undefined;
	private buffer = "";
	private pendingLines: string[] = [];
	private closed = false;

	constructor(
		input: PassThrough,
		private readonly output: PassThrough,
	) {
		input.on("data", (chunk: Buffer | string) => {
			this.buffer += chunk.toString();
			const lines = this.buffer.split("\n");
			this.buffer = lines.pop() ?? "";
			for (const rawLine of lines) {
				const line = rawLine.replace(/\r$/, "");
				if (this.onLine) this.onLine(line);
				else this.pendingLines.push(line);
			}
		});
		input.once("end", () => this.close());
	}

	write(frame: unknown): void {
		this.output.write(`${JSON.stringify(frame)}\n`);
	}

	start(onLine: (line: string) => void, onClose: () => void): void {
		if (this.onLine) throw new Error("RPC test transport already started");
		this.onLine = onLine;
		this.onClose = onClose;
		for (const line of this.pendingLines) onLine(line);
		this.pendingLines = [];
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.onClose?.();
	}
}

interface SessionCapabilityLog {
	readonly sessionNames: string[];
	readonly newSessionParents: Array<string | undefined>;
	readonly compactCalls: Array<{ customInstructions: string | undefined; signal: AbortSignal | undefined }>;
	readonly flushMemorySignals: Array<AbortSignal | undefined>;
	readonly bashCalls: Array<{ command: string; signal: AbortSignal | undefined }>;
	shutdownCount: number;
	disposeCount: number;
}

function createSessionCapabilities(): { session: RpcSessionCapabilities; log: SessionCapabilityLog } {
	const log: SessionCapabilityLog = {
		sessionNames: [],
		newSessionParents: [],
		compactCalls: [],
		flushMemorySignals: [],
		bashCalls: [],
		shutdownCount: 0,
		disposeCount: 0,
	};
	const session: RpcSessionCapabilities = {
		profile: RPC_FULL_SESSION_PROFILE,
		turn: {
			prompt: async () => {},
			steer: async () => {},
			followUp: async () => {},
			abort: async () => {},
		},
		state: {
			readState: async () => createRpcState(),
			readMessages: () => [],
		},
		model: {
			selectModel: async () => undefined,
			cycleModel: async () => undefined,
			readAvailableModels: async () => [],
			setThinkingLevel: () => {},
			cycleThinkingLevel: () => undefined,
		},
		queue: {
			setSteeringMode: () => {},
			setFollowUpMode: () => {},
		},
		context: {
			compact: async (customInstructions, signal) => {
				log.compactCalls.push({ customInstructions, signal });
				return {
					summary: "summary",
					firstKeptEntryId: "kept",
					tokensBefore: 42,
				};
			},
			setAutoCompactionEnabled: () => {},
		},
		memory: {
			flushMemory: async (signal) => {
				log.flushMemorySignals.push(signal);
				return 3;
			},
		},
		retry: {
			setAutoRetryEnabled: () => {},
			abortRetry: () => {},
		},
		bash: {
			execute: async (command, signal) => {
				log.bashCalls.push({ command, signal });
				return {
					output: "ok",
					exitCode: 0,
					cancelled: false,
					truncated: false,
				};
			},
			abort: () => {},
		},
		session: {
			newSession: async (parentSession) => {
				log.newSessionParents.push(parentSession);
				return true;
			},
			switchSession: async () => true,
			fork: async () => ({ text: "fork text", cancelled: false }),
			readForkMessages: () => [{ entryId: "entry-1", text: "prompt" }],
			readLastAssistantText: () => undefined,
			setName: (name) => {
				log.sessionNames.push(name);
			},
			readStats: () => ({
				sessionFile: "session.jsonl",
				sessionId: "session-1",
				userMessages: 1,
				assistantMessages: 1,
				toolCalls: 0,
				toolResults: 0,
				totalMessages: 2,
				tokens: {
					input: 1,
					output: 1,
					cacheRead: 0,
					cacheWrite: 0,
					total: 2,
				},
				cost: 0,
			}),
			exportHtml: async () => "out.html",
		},
		commands: {
			readCommands: () => [{ name: "skill:test", source: "skill" }] satisfies RpcSlashCommand[],
		},
		initialize: async () => {},
		subscribe: () => () => {},
		shutdown: async () => {
			log.shutdownCount += 1;
		},
		dispose: async () => {
			log.disposeCount += 1;
		},
	};
	return { session, log };
}

function createRpcState(): RpcSessionState {
	return {
		thinkingLevel: "medium",
		isStreaming: false,
		isCompacting: false,
		steeringMode: "all",
		followUpMode: "all",
		sessionId: "session-1",
		autoCompactionEnabled: true,
		messageCount: 0,
		pendingMessageCount: 0,
	};
}

function readOutputFrames(chunks: readonly Buffer[]): unknown[] {
	return Buffer.concat(chunks)
		.toString("utf8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function isFrameType(frame: unknown, type: string): boolean {
	return typeof frame === "object" && frame !== null && Reflect.get(frame, "type") === type;
}

function isRpcResponse(frame: unknown): frame is RpcResponse {
	return isFrameType(frame, "response");
}

function settleWhenAborted<T>(
	signal: AbortSignal | undefined,
	value: T,
	onAbort: () => void,
	signals: AbortSignal[],
): Promise<T> {
	if (!signal) throw new Error("Expected long-operation abort signal");
	signals.push(signal);
	return new Promise((resolve) => {
		const settle = () => {
			onAbort();
			resolve(value);
		};
		if (signal.aborted) {
			settle();
		} else {
			signal.addEventListener("abort", settle, { once: true });
		}
	});
}

function required<T>(value: T | undefined): T {
	if (!value) throw new Error("Expected RPC capability");
	return value;
}
