import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { locateExternalInvocationTranscript } from "./transcript.js";

const TASK = "Add a unit test for the date parser.";

function claudeSessions(): { root: string; write(id: string, task: string): string } {
	const root = mkdtempSync(join(tmpdir(), "vetta-claude-projects-"));
	const project = join(root, "-work-app");
	mkdirSync(project, { recursive: true });
	return {
		root,
		write(id, task) {
			const path = join(project, `${id}.jsonl`);
			const record = {
				sessionId: id,
				cwd: "/work/app",
				timestamp: new Date().toISOString(),
				type: "user",
				message: { role: "user", content: task },
			};
			writeFileSync(path, `${JSON.stringify(record)}\n`);
			return path;
		},
	};
}

function call(overrides: Partial<{ agentId: string; prompt: string; status: "running" | "completed" }> = {}) {
	return {
		agentId: "claude-code",
		prompt: TASK,
		startedAt: new Date(Date.now() - 1_000).toISOString(),
		status: "running" as const,
		...overrides,
	};
}

describe("locateExternalInvocationTranscript", () => {
	it("finds the session this call opened", async () => {
		const sessions = claudeSessions();
		sessions.write("mine", "Explain the build script");
		const own = sessions.write("called", TASK);
		const transcript = await locateExternalInvocationTranscript(call(), async () => sessions.root);
		expect(transcript).toEqual({ state: "found", path: own });
	});

	it("waits while the call runs and the agent has not written its session yet", async () => {
		const sessions = claudeSessions();
		expect(await locateExternalInvocationTranscript(call(), () => sessions.root)).toEqual({ state: "waiting" });
		// 第一次用这个 CLI 时，会话目录要等它写第一个会话才出现。
		expect(await locateExternalInvocationTranscript(call(), () => null)).toEqual({ state: "waiting" });
	});

	it("gives up once the call ended without a session of its own", async () => {
		const sessions = claudeSessions();
		sessions.write("mine", "Explain the build script");
		const transcript = await locateExternalInvocationTranscript(call({ status: "completed" }), () => sessions.root);
		expect(transcript).toEqual({ state: "unavailable" });
	});

	it("cannot tell the session of a call without a task, or of an agent whose sessions it cannot read", async () => {
		const sessions = claudeSessions();
		sessions.write("tui", TASK);
		const tuiOnly = await locateExternalInvocationTranscript(call({ prompt: "  " }), () => sessions.root);
		expect(tuiOnly).toEqual({ state: "unavailable" });
		const unreadable = await locateExternalInvocationTranscript(call({ agentId: "agy" }), () => sessions.root);
		expect(unreadable).toEqual({ state: "unavailable" });
	});
});
