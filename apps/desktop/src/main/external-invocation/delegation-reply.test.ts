import { appendFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findExternalSessionFile, readExternalDelegationReply } from "./delegation-reply.js";

const TASK = "Add a unit test for the date parser.\nKeep the public API unchanged.";

function claudeLine(sessionId: string, record: Record<string, unknown>): string {
	return `${JSON.stringify({ sessionId, cwd: "/work/app", timestamp: new Date().toISOString(), ...record })}\n`;
}

function userLine(sessionId: string, content: unknown): string {
	return claudeLine(sessionId, { type: "user", message: { role: "user", content } });
}

function assistantLine(sessionId: string, text: string): string {
	return claudeLine(sessionId, {
		type: "assistant",
		message: { role: "assistant", content: [{ type: "text", text }] },
	});
}

function claudeRoot(): { root: string; write(id: string, body: string): string } {
	const root = mkdtempSync(join(tmpdir(), "vetta-claude-projects-"));
	const project = join(root, "-work-app");
	mkdirSync(project, { recursive: true });
	return {
		root,
		write(id, body) {
			const path = join(project, `${id}.jsonl`);
			writeFileSync(path, body);
			return path;
		},
	};
}

const noWait = async (): Promise<void> => {};

describe("readExternalDelegationReply", () => {
	it("returns the agent's last reply from the session this delegation opened, not the user's own session next to it", async () => {
		const startedAt = Date.now() - 1_000;
		const claude = claudeRoot();
		claude.write(
			"delegated",
			userLine("delegated", TASK) +
				claudeLine("delegated", {
					type: "assistant",
					message: {
						role: "assistant",
						content: [
							{ type: "text", text: "Looking at the parser first." },
							{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "src/date.ts" } },
						],
					},
				}) +
				userLine("delegated", [{ type: "tool_result", tool_use_id: "t1", content: "export function parse() {}" }]) +
				assistantLine("delegated", "Added src/date.test.ts with 4 cases. All tests pass."),
		);
		claude.write("mine", userLine("mine", "Explain the build script") + assistantLine("mine", "It runs tsc."));
		const reply = await readExternalDelegationReply(
			{ tool: "claude-code", sessionsRoot: claude.root, startedAt, task: TASK },
			noWait,
		);
		expect(reply).toBe("Added src/date.test.ts with 4 cases. All tests pass.");
	});

	it("finds the task even when the agent stored it with different line breaks", async () => {
		const claude = claudeRoot();
		claude.write(
			"delegated",
			userLine("delegated", [{ type: "text", text: TASK.replace("\n", "  ") }]) +
				assistantLine("delegated", "Done."),
		);
		const reply = await readExternalDelegationReply(
			{ tool: "claude-code", sessionsRoot: claude.root, startedAt: Date.now() - 1_000, task: TASK },
			noWait,
		);
		expect(reply).toBe("Done.");
	});

	it("returns null instead of borrowing a reply when no session has this task", async () => {
		const claude = claudeRoot();
		claude.write("mine", userLine("mine", "Explain the build script") + assistantLine("mine", "It runs tsc."));
		const reply = await readExternalDelegationReply(
			{ tool: "claude-code", sessionsRoot: claude.root, startedAt: Date.now() - 1_000, task: TASK },
			noWait,
		);
		expect(reply).toBeNull();
	});

	it("skips session files last written before the delegation started", async () => {
		const startedAt = Date.now();
		const claude = claudeRoot();
		const path = claude.write("old", userLine("old", TASK) + assistantLine("old", "An old answer."));
		const before = (startedAt - 60_000) / 1_000;
		utimesSync(path, before, before);
		const reply = await readExternalDelegationReply(
			{ tool: "claude-code", sessionsRoot: claude.root, startedAt, task: TASK },
			noWait,
		);
		expect(reply).toBeNull();
	});

	it("reads again when the final reply lands in the file just after the agent reported done", async () => {
		const claude = claudeRoot();
		const path = claude.write("delegated", userLine("delegated", TASK));
		const waits: number[] = [];
		const reply = await readExternalDelegationReply(
			{ tool: "claude-code", sessionsRoot: claude.root, startedAt: Date.now() - 1_000, task: TASK },
			async (ms) => {
				waits.push(ms);
				appendFileSync(path, assistantLine("delegated", "Finished."));
			},
		);
		expect(reply).toBe("Finished.");
		expect(waits).toEqual([300]);
	});
});

describe("findExternalSessionFile", () => {
	it("returns this call's own session before the agent has replied, not the user's own session next to it", async () => {
		const claude = claudeRoot();
		const own = claude.write("called", userLine("called", TASK));
		claude.write("mine", userLine("mine", "Explain the build script") + assistantLine("mine", "It runs tsc."));
		const path = await findExternalSessionFile({
			tool: "claude-code",
			sessionsRoot: claude.root,
			startedAt: Date.now() - 1_000,
			task: TASK,
		});
		expect(path).toBe(own);
	});

	it("returns null while no session has this task yet", async () => {
		const claude = claudeRoot();
		claude.write("mine", userLine("mine", "Explain the build script"));
		const path = await findExternalSessionFile({
			tool: "claude-code",
			sessionsRoot: claude.root,
			startedAt: Date.now() - 1_000,
			task: TASK,
		});
		expect(path).toBeNull();
	});

	it("recognises the task after the CLI moved the mentioned file in front of the question", async () => {
		const claude = claudeRoot();
		const own = claude.write("sent", userLine("sent", "@src/date.ts\nAdd a unit test for the parser."));
		const path = await findExternalSessionFile({
			tool: "claude-code",
			sessionsRoot: claude.root,
			startedAt: Date.now() - 1_000,
			task: "Add a unit test for @src/date.ts the parser.",
		});
		expect(path).toBe(own);
	});
});
