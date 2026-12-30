import { describe, expect, it, vi } from "vitest";
import type { ConversationListChangedEvent } from "../conversations/conversation-list-events.js";
import { createExternalInvocationSessionNaming } from "./session-naming.js";

function createHarness(options?: {
	initialName?: string;
	hasMessages?: boolean;
	sessionCwd?: string;
	listCwd?: string;
	generatedTitle?: string | null;
	generateTitleError?: Error;
	externalTitle?: string | null;
	probeDelayMs?: number;
}) {
	let sessionName = options?.initialName;
	const events: ConversationListChangedEvent[] = [];
	const renames: Array<{ sessionId: string; name: string }> = [];
	const generatedPrompts: Array<{ sessionId: string; userText: string }> = [];
	const locatedInputs: Array<{
		agentId: string;
		cwd: string;
		startedAt: number;
		externalSessionId?: string | null;
	}> = [];
	const naming = createExternalInvocationSessionNaming({
		getSessionPath: (sessionId) => `/sessions/${sessionId}.conversation.jsonl`,
		getSessionName: () => sessionName,
		hasMessages: () => options?.hasMessages ?? false,
		readSessionCwd: async () => options?.sessionCwd ?? "/conversations/uuid-1",
		resolveListCwd: () => options?.listCwd ?? "/conversations",
		generateTitle: async (sessionId, userText) => {
			generatedPrompts.push({ sessionId, userText });
			if (options?.generateTitleError) throw options.generateTitleError;
			return options?.generatedTitle ?? null;
		},
		renameSessionById: async (sessionId: string, name: string) => {
			renames.push({ sessionId, name });
			sessionName = name;
		},
		emitListChanged: (event) => events.push(event),
		locateExternalTitle: async (input) => {
			locatedInputs.push(input);
			return options?.externalTitle ?? null;
		},
		now: () => 1_700_000_000_000,
		probeDelayMs: options?.probeDelayMs ?? 10,
	});
	return {
		naming,
		events,
		renames,
		generatedPrompts,
		locatedInputs,
		readSessionName: () => sessionName,
		setSessionName: (name: string | undefined) => {
			sessionName = name;
		},
	};
}

describe("external invocation session naming", () => {
	it("emits an optimistic prompt label immediately and auto-titles an unnamed prompted session", async () => {
		const h = createHarness({ generatedTitle: "排查登录超时" });
		h.naming.onStarted({
			sessionId: "sess-1",
			invocationId: "inv-1",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			prompt: "帮我排查登录超时的问题",
			cwd: "/conversations/uuid-1",
			startedAt: "2026-09-24T06:00:00.000Z",
		});

		await vi.waitFor(() => {
			expect(h.renames).toEqual([{ sessionId: "sess-1", name: "排查登录超时" }]);
		});
		expect(h.events[0]).toEqual({
			cwd: "/conversations",
			sessionPath: "/sessions/sess-1.conversation.jsonl",
			session: {
				id: "sess-1",
				cwd: "/conversations/uuid-1",
				firstMessage: "帮我排查登录超时的问题",
				modifiedAt: 1_700_000_000_000,
			},
		});
		expect(h.events.at(-1)).toEqual({
			cwd: "/conversations",
			sessionPath: "/sessions/sess-1.conversation.jsonl",
		});
		h.naming.dispose();
	});

	it("does not overwrite a manual rename made while auto-title is in flight", async () => {
		let resolveTitle: ((title: string | null) => void) | undefined;
		let sessionName: string | undefined;
		const appliedRenames: Array<{ id: string; name: string }> = [];
		const naming = createExternalInvocationSessionNaming({
			getSessionPath: (id) => `/sessions/${id}.conversation.jsonl`,
			getSessionName: () => sessionName,
			hasMessages: () => false,
			readSessionCwd: async () => "/work/app",
			resolveListCwd: (cwd) => cwd,
			generateTitle: () =>
				new Promise<string | null>((resolve) => {
					resolveTitle = resolve;
				}),
			renameSessionById: async (id: string, name: string) => {
				appliedRenames.push({ id, name });
				sessionName = name;
			},
			emitListChanged: () => {},
		});

		naming.onStarted({
			sessionId: "sess-manual",
			invocationId: "inv-1",
			agentId: "codex",
			agentLabel: "codex",
			prompt: "fix auth",
			cwd: "/work/app",
			startedAt: "2026-09-24T06:00:00.000Z",
		});
		sessionName = "用户手动命名的会话";
		resolveTitle?.("自动生成的标题");
		await Promise.resolve();
		await Promise.resolve();

		expect(sessionName).toBe("用户手动命名的会话");
		expect(appliedRenames).toEqual([]);
		naming.dispose();
	});

	it("applies the resumed external session title when starting an empty-prompt history resume", async () => {
		const h = createHarness();
		h.naming.onStarted({
			sessionId: "sess-resume",
			invocationId: "inv-resume",
			agentId: "grok",
			agentLabel: "Grok",
			prompt: "",
			cwd: "/work/other",
			startedAt: "2026-09-24T06:00:00.000Z",
			historyResumeTitle: "Fix the login bug",
		});

		await vi.waitFor(() => {
			expect(h.renames).toEqual([{ sessionId: "sess-resume", name: "Fix the login bug" }]);
		});
		expect(h.events[0]).toEqual({
			cwd: "/conversations",
			sessionPath: "/sessions/sess-resume.conversation.jsonl",
			session: {
				id: "sess-resume",
				cwd: "/conversations/uuid-1",
				firstMessage: "Fix the login bug",
				modifiedAt: 1_700_000_000_000,
			},
		});
		expect(h.generatedPrompts).toEqual([]);
		h.naming.dispose();
	});

	it("falls back to agentLabel for empty-prompt terminal start and upgrades title when external session writes one", async () => {
		const h = createHarness({ externalTitle: "重构支付超时重试", probeDelayMs: 5 });
		h.naming.onStarted({
			sessionId: "sess-empty",
			invocationId: "inv-empty",
			agentId: "claude-code",
			agentLabel: "Claude Code",
			prompt: "",
			cwd: "/work/app",
			startedAt: "2026-09-24T06:00:00.000Z",
		});

		await vi.waitFor(() => {
			expect(h.events[0]?.session?.firstMessage).toBe("Claude Code");
		});
		expect(h.renames).toEqual([]);

		// User submits input inside the external TUI terminal.
		h.naming.onInput({
			sessionId: "sess-empty",
			invocationId: "inv-empty",
			agentId: "claude-code",
			cwd: "/work/app",
			startedAt: "2026-09-24T06:00:00.000Z",
			data: "重构支付超时重试\r",
		});

		await vi.waitFor(() => {
			expect(h.renames).toEqual([{ sessionId: "sess-empty", name: "重构支付超时重试" }]);
		});
		h.naming.dispose();
	});

	it("discovers external session title on process exit if still unnamed, and skips already-named sessions", async () => {
		const h = createHarness({ externalTitle: "修复单测失败" });
		h.naming.onExited({
			sessionId: "sess-exit",
			invocationId: "inv-exit",
			agentId: "codex",
			cwd: "/work/app",
			startedAt: "2026-09-24T06:00:00.000Z",
			externalSessionId: "codex-42",
		});

		await vi.waitFor(() => {
			expect(h.renames).toEqual([{ sessionId: "sess-exit", name: "修复单测失败" }]);
		});
		expect(h.locatedInputs).toEqual([
			{
				agentId: "codex",
				cwd: "/work/app",
				startedAt: Date.parse("2026-09-24T06:00:00.000Z"),
				externalSessionId: "codex-42",
			},
		]);
		h.naming.dispose();
	});

	it("keeps the session list notified when metadata persistence finishes", async () => {
		const h = createHarness();
		h.naming.onPersisted("sess-1", "/work/app");
		await vi.waitFor(() => {
			expect(h.events).toEqual([{ cwd: "/conversations", sessionPath: "/sessions/sess-1.conversation.jsonl" }]);
		});
		h.naming.dispose();
	});

	it("treats polluted AGENTS.md instruction titles as unnamed and self-heals to the real external prompt", async () => {
		const h = createHarness({
			initialName: "# AGENTS.md instructions for /work/open-vetta <INSTRUCTIONS> #",
			externalTitle: "这个项目架构设计如何",
		});
		h.naming.onExited({
			sessionId: "sess-polluted",
			invocationId: "inv-polluted",
			agentId: "codex",
			cwd: "/work/open-vetta",
			startedAt: "2026-12-30T09:00:00.000Z",
			externalSessionId: "codex-99",
		});

		await vi.waitFor(() => {
			expect(h.renames).toEqual([{ sessionId: "sess-polluted", name: "这个项目架构设计如何" }]);
		});
		h.naming.dispose();
	});
});
