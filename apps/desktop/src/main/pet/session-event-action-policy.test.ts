import type { SessionEvent } from "@vetta/runtime-core";
import { describe, expect, it } from "vitest";
import { mapSessionEventToPetPresentation } from "./session-event-action-policy.js";

const eventBase = {
	schemaVersion: 1,
	sessionId: "session-1",
	eventId: "event-1",
	timestamp: 1,
	source: "runtime-core",
} as const;

describe("mapSessionEventToPetPresentation", () => {
	it("switches to the working animation when a session starts", () => {
		const event: SessionEvent = { ...eventBase, type: "session.lifecycle", phase: "agent_start" };

		expect(mapSessionEventToPetPresentation(event)).toEqual({
			state: "thinking",
			actionId: "penguin_think_chin",
		});
	});

	it("shows working while a tool runs", () => {
		const event: SessionEvent = {
			...eventBase,
			type: "tool.start",
			toolCallId: "tool-1",
			toolName: "read",
			args: { description: "读取配置文件" },
			startedAt: 1,
			source: "tool",
		};

		expect(mapSessionEventToPetPresentation(event)).toEqual({
			state: "working",
			actionId: "stoat_work_laptop_typing_desk_cushion",
		});
	});

	it("keeps the previous state for an assistant final message", () => {
		const event = {
			...eventBase,
			channel: "assistant",
			source: "agent",
			modelCallIndex: 0,
			type: "done",
			reason: "stop",
			message: { role: "assistant", content: [{ type: "text", text: "已完成配置迁移" }] },
		} as unknown as SessionEvent;

		expect(mapSessionEventToPetPresentation(event)).toBeNull();
	});

	it("switches to the error animation on failure", () => {
		const event: SessionEvent = {
			...eventBase,
			type: "error",
			error: { code: "boom", message: "failed", retryable: false, origin: "runtime" },
		};

		expect(mapSessionEventToPetPresentation(event)).toEqual({
			state: "error",
			actionId: "penguin_review_facepalm",
		});
	});

	it("rests its chin on a flipper when a turn starts", () => {
		const event: SessionEvent = { ...eventBase, type: "session.lifecycle", phase: "turn_start" };

		expect(mapSessionEventToPetPresentation(event)?.actionId).toBe("penguin_think_chin");
		expect(mapSessionEventToPetPresentation(event)?.state).toBe("thinking");
	});

	it("naps on the keyboard when the session is aborted", () => {
		const event: SessionEvent = { ...eventBase, type: "session.lifecycle", phase: "aborted" };

		expect(mapSessionEventToPetPresentation(event)?.actionId).toBe("penguin_nap_on_keyboard");
	});

	it("cheers when the session completes", () => {
		const event: SessionEvent = { ...eventBase, type: "session.lifecycle", phase: "agent_end" };

		expect(mapSessionEventToPetPresentation(event)?.actionId).toBe("penguin_tests_passed_cheer");
	});

	it("waits on the spinner while compacting context", () => {
		const event: SessionEvent = { ...eventBase, type: "compaction.start", reason: "threshold" };

		expect(mapSessionEventToPetPresentation(event)?.actionId).toBe("penguin_wait_for_compile");
	});

	it("scratches its head when a retry starts", () => {
		const event: SessionEvent = {
			...eventBase,
			type: "retry.start",
			attempt: 2,
			maxAttempts: 3,
			delayMs: 1_000,
			errorMessage: "timeout",
		};

		expect(mapSessionEventToPetPresentation(event)?.actionId).toBe("penguin_debug_scratch_laptop");
	});

	it("facepalms when a tool fails", () => {
		const event: SessionEvent = {
			...eventBase,
			type: "tool.end",
			toolCallId: "tool-1",
			toolName: "bash",
			isError: true,
			result: "exit 1",
			startedAt: 1,
			durationMs: 2,
			phases: [],
		};

		expect(mapSessionEventToPetPresentation(event)?.actionId).toBe("penguin_review_facepalm");
	});

	it.each<[string, string, unknown, string]>([
		["grep search", "grep", { pattern: "foo" }, "penguin_search_code"],
		["glob search", "glob", { pattern: "*.ts" }, "penguin_search_code"],
		["tool_search", "tool_search", { query: "git" }, "penguin_search_code"],
		["memory recall", "recall", { keyword: "bun" }, "penguin_search_code"],
		["ask user", "ask_user_question", { questions: [] }, "penguin_rubber_duck"],
		["plan mode", "enter_plan_mode", {}, "penguin_rubber_duck"],
		["debug bash", "bash", { command: "node --inspect-brk index.js" }, "penguin_breakpoint"],
		["compile bash", "bash", { command: "bun run build" }, "penguin_wait_for_compile"],
		["test bash", "bash", { command: "bun run test:pkg ai" }, "penguin_watch_terminal"],
		["deploy bash", "bash", { command: "git push origin dev" }, "penguin_ship_deploy"],
	])("maps tool.start (%s) to semantic penguin action", (_label, toolName, args, expectedActionId) => {
		const event: SessionEvent = {
			...eventBase,
			type: "tool.start",
			toolCallId: "tool-semantic",
			toolName,
			args,
			startedAt: 1,
			source: "tool",
		};

		expect(mapSessionEventToPetPresentation(event)).toEqual({
			state: "working",
			actionId: expectedActionId,
		});
	});

	it("maps tool.phase labels and tool.end completions using started tool context", () => {
		const phaseEvent: SessionEvent = {
			...eventBase,
			type: "tool.phase",
			toolCallId: "tool-2",
			toolName: "grep",
			label: "scanning",
			atMs: 50,
			source: "tool",
		};
		expect(mapSessionEventToPetPresentation(phaseEvent)?.actionId).toBe("penguin_search_code");

		const commitEnd: SessionEvent = {
			...eventBase,
			type: "tool.end",
			toolCallId: "tool-3",
			toolName: "bash",
			isError: false,
			result: "[dev 1234] feat: demo",
			startedAt: 1,
			durationMs: 20,
			phases: [],
			source: "tool",
		};
		expect(
			mapSessionEventToPetPresentation(commitEnd, { startedToolArgs: { command: 'git commit -m "feat: demo"' } })
				?.actionId,
		).toBe("penguin_commit_success");

		expect(
			mapSessionEventToPetPresentation(commitEnd, { startedToolArgs: { command: "bun run test:pkg ai" } })?.actionId,
		).toBe("penguin_tests_passed_cheer");
	});
});
