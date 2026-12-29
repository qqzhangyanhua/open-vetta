// @vitest-environment jsdom
import type { SessionInfo } from "@shared/store/atoms";
import type { SessionActivity } from "@shared/store/session-activity-atoms";
import { describe, expect, it } from "vitest";
import {
	type CompletedSession,
	type CompletedSessionsInput,
	collectCompletedSessions,
	completedAgentCounts,
	completedSessionResume,
	completedSessionSources,
} from "./completed-sessions";

const IDLE: SessionActivity = { runningPaths: new Set(), waitingPaths: new Map(), attentionPaths: new Set() };
const READ_ONLY = { readHistory: true, resume: false, rename: false, delete: false };

function session(id: string, modifiedAt: number, extra: Partial<SessionInfo> = {}): SessionInfo {
	return { id, path: `/s/${id}.jsonl`, cwd: "/w/app", name: id, firstMessage: "", modifiedAt, ...extra };
}

function grokRecord(id: string, modifiedAt: number): SessionInfo {
	return session(id, modifiedAt, { origin: { tool: "grok", path: `/grok/${id}` } });
}

const chat = { cwd: "/chat", kind: "conversation" } as const;
const alpha = { cwd: "/w/alpha", kind: "project", name: "alpha" } as const;
const tools = { cwd: "/external", kind: "external" } as const;

function input(partial: Partial<CompletedSessionsInput>): CompletedSessionsInput {
	return {
		sources: [chat, alpha, tools],
		sessionsByBucket: new Map(),
		activity: IDLE,
		archivedPaths: new Map(),
		externalAgents: new Map(),
		...partial,
	};
}

function ids(entries: readonly CompletedSession[]): string[] {
	return entries.map((entry) => entry.session.id);
}

describe("completedSessionSources", () => {
	it("lists chats and user projects, skips batch tasks, and adds external tool records only when imported", () => {
		const projects = [
			{ cwd: "/chat", name: "对话", sessionCount: 1, type: "normal", isDefault: true },
			{ cwd: "/w/alpha", name: "alpha", sessionCount: 1, type: "normal" },
			{ cwd: "/batch", name: "nightly", sessionCount: 1, type: "batch" },
		] as const;

		expect(completedSessionSources(projects, "")).toEqual([chat, alpha]);
		expect(completedSessionSources(projects, "/external")).toEqual([chat, alpha, tools]);
	});
});

describe("collectCompletedSessions", () => {
	it("keeps what is no longer in progress or archived, newest first across sources", () => {
		const entries = collectCompletedSessions(
			input({
				sessionsByBucket: new Map([
					["/chat", [session("idle-chat", 30), session("running", 90), session("archived", 80)]],
					["/w/alpha", [session("idle-project", 50), session("waiting", 70), session("unread", 60)]],
				]),
				activity: {
					runningPaths: new Set(["/s/running.jsonl"]),
					waitingPaths: new Map([["/s/waiting.jsonl", 1]]),
					attentionPaths: new Set(["/s/unread.jsonl"]),
				},
				archivedPaths: new Map([["/s/archived.jsonl", 1]]),
			}),
		);

		expect(ids(entries)).toEqual(["idle-project", "idle-chat"]);
		expect(entries[0].source).toBe(alpha);
	});

	it("files a session under the external agent it last handed work to, and the rest under the built-in agent", () => {
		const entries = collectCompletedSessions(
			input({
				sessionsByBucket: new Map([["/chat", [session("handed-off", 20), session("plain", 10)]]]),
				externalAgents: new Map([["handed-off", { agentId: "claude-code", externalSessionId: "claude-7" }]]),
			}),
		);

		expect(entries.map(({ agentId, externalSessionId }) => ({ agentId, externalSessionId }))).toEqual([
			{ agentId: "claude-code", externalSessionId: "claude-7" },
			{ agentId: "penguin", externalSessionId: null },
		]);
	});

	it("files external tool records under their tool, unless a listed session is already continuing that record", () => {
		const entries = collectCompletedSessions(
			input({
				sessionsByBucket: new Map([
					["/chat", [session("host", 30)]],
					["/external", [grokRecord("grok-continued", 20), grokRecord("grok-alone", 10)]],
				]),
				externalAgents: new Map([["host", { agentId: "grok", externalSessionId: "grok-continued" }]]),
			}),
		);

		expect(entries.map(({ session: { id }, agentId }) => `${id}:${agentId}`)).toEqual([
			"host:grok",
			"grok-alone:grok",
		]);
	});
});

describe("completedAgentCounts", () => {
	it("counts each agent once per session, the busiest first", () => {
		const entries = collectCompletedSessions(
			input({
				sessionsByBucket: new Map([
					["/chat", [session("a", 3), session("b", 2)]],
					["/external", [grokRecord("g1", 5), grokRecord("g2", 4), grokRecord("g3", 1)]],
				]),
			}),
		);

		expect(completedAgentCounts(entries)).toEqual([
			{ agentId: "grok", count: 3 },
			{ agentId: "penguin", count: 2 },
		]);
	});
});

describe("completedSessionResume", () => {
	function only(entrySession: SessionInfo, agents: CompletedSessionsInput["externalAgents"] = new Map()) {
		const bucket = entrySession.origin ? "/external" : "/chat";
		const [entry] = collectCompletedSessions(
			input({ sessionsByBucket: new Map([[bucket, [entrySession]]]), externalAgents: agents }),
		);
		return completedSessionResume(entry);
	}

	it("continues a built-in conversation in place, and offers nothing for a read-only one", () => {
		expect(only(session("plain", 1))).toEqual({ kind: "chat" });
		expect(only(session("locked", 1, { access: READ_ONLY }))).toBeNull();
	});

	it("hands the next message to the external agent only when there is a session of it to continue", () => {
		expect(only(session("host", 1), new Map([["host", { agentId: "grok", externalSessionId: "sess-9" }]]))).toEqual({
			kind: "recipient",
			agentId: "grok",
		});
		expect(only(session("tui", 1), new Map([["tui", { agentId: "agy", externalSessionId: null }]]))).toBeNull();
	});

	it("resumes an external tool record in a terminal when the tool supports it", () => {
		expect(only(grokRecord("grok-1", 1))).toEqual({
			kind: "history",
			record: { agentId: "grok", externalSessionId: "grok-1", title: "grok-1", cwd: "/w/app" },
		});
		expect(only(session("pi-1", 1, { origin: { tool: "pi", path: "/pi/1" } }))).toBeNull();
	});
});
