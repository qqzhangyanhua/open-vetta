import { describe, expect, it } from "vitest";
import { SessionWaitingPresentation } from "./session-waiting-presentation.js";

function setup() {
	const events: string[] = [];
	const sessionPaths = new Map([["s1", "/sessions/s1.jsonl"]]);
	const sessionCwds = new Map([["s1", "/work/project"]]);
	const waiting = new SessionWaitingPresentation({
		pet: {
			beginWaiting: (sessionId, key) => events.push(`pet begin ${sessionId} ${key}`),
			endWaiting: (sessionId, key) => events.push(`pet end ${sessionId} ${key}`),
		},
		getSessionPath: (sessionId) => sessionPaths.get(sessionId),
		getSessionCwd: (sessionId) => sessionCwds.get(sessionId),
		setPending: (sessionPath, key, pending) => events.push(`pending ${pending} ${sessionPath} ${key}`),
		notifyPending: (sessionPath, cwd) => events.push(`notify ${sessionPath} ${cwd}`),
	});
	return { events, sessionPaths, sessionCwds, waiting };
}

describe("SessionWaitingPresentation", () => {
	it("开始时桌宠等待、标记待办并提醒；结束时桌宠停止等待、清掉待办，不再提醒", () => {
		const { events, waiting } = setup();

		waiting.begin("question", { requestId: "q1", sessionId: "s1" });
		waiting.end("question", { requestId: "q1", sessionId: "s1" });

		expect(events).toEqual([
			"pet begin s1 question:q1",
			"pending true /sessions/s1.jsonl question:q1",
			"notify /sessions/s1.jsonl /work/project",
			"pet end s1 question:q1",
			"pending false /sessions/s1.jsonl question:q1",
		]);
	});

	it("等待键按交互类型区分，同一 requestId 的不同交互互不影响", () => {
		const { events, waiting } = setup();
		waiting.begin("plan-review", { requestId: "r1", sessionId: "s1" });
		waiting.begin("sandbox", { requestId: "r1", sessionId: "s1" });
		events.length = 0;

		waiting.end("sandbox", { requestId: "r1", sessionId: "s1" });

		expect(events).toEqual(["pet end s1 sandbox:r1", "pending false /sessions/s1.jsonl sandbox:r1"]);
	});

	it("结束时用开始时的会话文件路径清待办，即使运行时已不再认得这条会话", () => {
		const { events, sessionPaths, waiting } = setup();
		waiting.begin("mcp-elicitation", { requestId: "m1", sessionId: "s1" });
		sessionPaths.delete("s1");
		events.length = 0;

		waiting.end("mcp-elicitation", { requestId: "m1", sessionId: "s1" });

		expect(events).toEqual(["pet end s1 mcp-elicitation:m1", "pending false /sessions/s1.jsonl mcp-elicitation:m1"]);
	});

	it("会话没有 cwd 时只标记待办不提醒；还没有会话文件时只让桌宠等待", () => {
		const { events, sessionPaths, sessionCwds, waiting } = setup();
		sessionPaths.set("s2", "/sessions/s2.jsonl");
		sessionCwds.set("s3", "/work/other");

		waiting.begin("question", { requestId: "q2", sessionId: "s2" });
		waiting.begin("question", { requestId: "q3", sessionId: "s3" });
		waiting.end("question", { requestId: "q2", sessionId: "s2" });
		waiting.end("question", { requestId: "q3", sessionId: "s3" });

		expect(events).toEqual([
			"pet begin s2 question:q2",
			"pending true /sessions/s2.jsonl question:q2",
			"pet begin s3 question:q3",
			"pet end s2 question:q2",
			"pending false /sessions/s2.jsonl question:q2",
			"pet end s3 question:q3",
		]);
	});

	it("没开始过或已经结束的交互，结束时不做任何事", () => {
		const { events, waiting } = setup();
		waiting.end("plan-review", { requestId: "p1", sessionId: "s1" });
		waiting.begin("plan-review", { requestId: "p2", sessionId: "s1" });
		waiting.end("plan-review", { requestId: "p2", sessionId: "s1" });
		events.length = 0;

		waiting.end("plan-review", { requestId: "p2", sessionId: "s1" });

		expect(events).toEqual([]);
	});
});
