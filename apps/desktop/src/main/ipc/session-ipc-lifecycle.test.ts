/**
 * session IPC 的注册面与清理路径：注册了哪些 channel；会话事件订阅、常驻通知订阅与只读查看器在退订、
 * 渲染进程崩溃、拆除窗口时是否都还回去；DISPOSE 是否把交互式会话的记账一并忘掉。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CWD,
	emitRunningChanged,
	emitSessionEvent,
	host,
	type InteractiveSession,
	liveRuntimeSubscriptions,
	openInteractiveSession,
	openViewers,
	registeredChannels,
	SESSION_ID,
	SESSION_PATH,
} from "./session-interactions.testing.js";

const CHANNEL = {
	create: "vetta:session:create",
	subscribe: "vetta:session:subscribe",
	attach: "vetta:session:attach",
	unsubscribe: "vetta:session:unsubscribe",
	dispose: "vetta:session:dispose",
	viewerSubscribe: "vetta:session:viewer-subscribe",
	viewerUnsubscribe: "vetta:session:viewer-unsubscribe",
	runningChanged: "vetta:session:running-changed",
} as const;

/** 一个窗口注册的全部 channel，按字典序；swarm 的 channel 由 session-swarm 自己注册，宿主里是空壳。 */
const REGISTERED_CHANNELS = [
	"vetta:plugins:agent-contribution-host-ready",
	"vetta:plugins:agent-hook-response",
	"vetta:plugins:agent-tool-response",
	"vetta:plugins:continuation-response",
	"vetta:plugins:system-prompt-response",
	"vetta:session:abort",
	"vetta:session:attach",
	"vetta:session:auto-title",
	"vetta:session:background-tasks-clear-finished",
	"vetta:session:background-tasks-kill",
	"vetta:session:background-tasks-read-output",
	"vetta:session:cancel-search",
	"vetta:session:clear-default-artifacts",
	"vetta:session:clear-default-conversation",
	"vetta:session:clear-todos",
	"vetta:session:continue",
	"vetta:session:continue-from-external",
	"vetta:session:create",
	"vetta:session:delete",
	"vetta:session:delete-message",
	"vetta:session:dispose",
	"vetta:session:find-external-imports",
	"vetta:session:fork-session",
	"vetta:session:get-agent-modes",
	"vetta:session:get-full-history",
	"vetta:session:get-global-thinking-level",
	"vetta:session:get-messages",
	"vetta:session:get-personalization",
	"vetta:session:get-personas",
	"vetta:session:get-session-path",
	"vetta:session:get-state",
	"vetta:session:goal-clear",
	"vetta:session:goal-get-state",
	"vetta:session:goal-pause",
	"vetta:session:goal-resume",
	"vetta:session:goal-start",
	"vetta:session:list-projects",
	"vetta:session:list-running",
	"vetta:session:list-running-cwds",
	"vetta:session:list-sessions",
	"vetta:session:list-swarm-working",
	"vetta:session:mcp-app-call-tool",
	"vetta:session:mcp-app-read-resource",
	"vetta:session:mcp-app-release",
	"vetta:session:mcp-app-surface-get",
	"vetta:session:mcp-elicitation-list-pending",
	"vetta:session:mcp-elicitation-response",
	"vetta:session:mcp-tasks-cancel",
	"vetta:session:mcp-tasks-clear-finished",
	"vetta:session:mcp-tasks-list",
	"vetta:session:navigate-for-edit",
	"vetta:session:next-prompt-suggestions",
	"vetta:session:pending-question-list",
	"vetta:session:plan-mode-get-state",
	"vetta:session:plan-mode-set-permission-mode",
	"vetta:session:plan-review-list-pending",
	"vetta:session:plan-review-response",
	"vetta:session:prompt",
	"vetta:session:question-list-pending",
	"vetta:session:question-response",
	"vetta:session:queue-clear",
	"vetta:session:queue-context-compaction",
	"vetta:session:queue-recall",
	"vetta:session:queue-remove",
	"vetta:session:queue-reorder",
	"vetta:session:queue-resume",
	"vetta:session:queue-send-now",
	"vetta:session:queue-state",
	"vetta:session:rename",
	"vetta:session:replace-last-user-message",
	"vetta:session:sandbox-grant-list-pending",
	"vetta:session:sandbox-grant-response",
	"vetta:session:sandbox-grants-list",
	"vetta:session:sandbox-grants-revoke",
	"vetta:session:sandbox-grants-revoke-all",
	"vetta:session:search-sessions",
	"vetta:session:set-execution-mode",
	"vetta:session:set-global-agent-mode",
	"vetta:session:set-global-execution-mode",
	"vetta:session:set-global-thinking-level",
	"vetta:session:set-personalization",
	"vetta:session:subagent-interrupt",
	"vetta:session:subscribe",
	"vetta:session:switch-branch",
	"vetta:session:unsubscribe",
	"vetta:session:update-settings",
	"vetta:session:viewer-open",
	"vetta:session:viewer-subscribe",
	"vetta:session:viewer-unsubscribe",
];

/** CREATE 给交互式会话挂的常驻通知订阅。 */
const RESIDENT_SUBSCRIPTION = `subscribe ${SESSION_ID}`;

const TURN_START = { channel: "runtime", type: "session.lifecycle", phase: "turn_start", sessionId: SESSION_ID };
const ASSISTANT_DONE = {
	channel: "assistant",
	type: "done",
	sessionId: SESSION_ID,
	message: { model: "m", provider: "p", api: "a", usage: {}, stopReason: "stop" },
};

let session: InteractiveSession;

beforeEach(async () => {
	session = await openInteractiveSession();
});

afterEach(() => {
	session.teardown();
	vi.useRealTimers();
});

describe("注册面", () => {
	it("一个窗口注册的 channel 与快照一致，没有重复注册", () => {
		expect(registeredChannels().sort()).toEqual(REGISTERED_CHANNELS);
	});
});

describe("会话事件订阅", () => {
	it("SUBSCRIBE 与 ATTACH 各在 runtime 上挂一条订阅，UNSUBSCRIBE 只摘掉对应的那条", async () => {
		const subscribed = (await session.invoke(CHANNEL.subscribe, "sess-2")) as { subscriptionId: string };
		const attached = await session.invoke(CHANNEL.attach, "sess-3");

		expect(subscribed).toEqual({ subscriptionId: expect.stringMatching(/^sess-2:/) });
		expect(attached).toEqual({
			subscriptionId: expect.stringMatching(/^sess-3:/),
			snapshot: { history: [], state: { activeToolNames: [], scenario: "conversation" } },
		});
		expect(liveRuntimeSubscriptions()).toEqual([RESIDENT_SUBSCRIPTION, "subscribe sess-2", "attach sess-3"]);

		await session.invoke(CHANNEL.unsubscribe, subscribed.subscriptionId);
		await session.invoke(CHANNEL.unsubscribe, subscribed.subscriptionId);

		expect(liveRuntimeSubscriptions()).toEqual([RESIDENT_SUBSCRIPTION, "attach sess-3"]);
	});

	it("ATTACH 拿到的订阅也由 UNSUBSCRIBE 摘掉", async () => {
		const { subscriptionId } = (await session.invoke(CHANNEL.attach, "sess-3")) as { subscriptionId: string };

		await session.invoke(CHANNEL.unsubscribe, subscriptionId);

		expect(liveRuntimeSubscriptions()).toEqual([RESIDENT_SUBSCRIPTION]);
	});

	it("渲染进程崩溃时摘掉全部视图订阅，常驻通知订阅留着", async () => {
		await session.invoke(CHANNEL.subscribe, "sess-2");
		await session.invoke(CHANNEL.attach, "sess-3");

		session.contents.emit("render-process-gone");

		expect(liveRuntimeSubscriptions()).toEqual([RESIDENT_SUBSCRIPTION]);
	});

	it("拆除窗口时视图订阅与常驻通知订阅全部摘掉", async () => {
		await session.invoke(CHANNEL.subscribe, "sess-2");
		await session.invoke(CHANNEL.attach, "sess-3");

		session.teardown();

		expect(liveRuntimeSubscriptions()).toEqual([]);
	});
});

describe("常驻通知订阅", () => {
	it("CREATE 给交互式会话挂一条，同一会话再 CREATE 不重复挂；拆除窗口时释放", async () => {
		expect(liveRuntimeSubscriptions()).toEqual([RESIDENT_SUBSCRIPTION]);

		await session.invoke(CHANNEL.create, { cwd: CWD }, "conversation");
		expect(liveRuntimeSubscriptions()).toEqual([RESIDENT_SUBSCRIPTION]);

		session.teardown();
		expect(liveRuntimeSubscriptions()).toEqual([]);
	});
});

describe("DISPOSE", () => {
	it("让 runtime 释放会话，并摘掉常驻通知订阅、忘掉 cwd、桌宠呈现与应用监控", async () => {
		emitRunningChanged(SESSION_PATH, true, SESSION_ID);
		await session.invoke(CHANNEL.dispose, SESSION_ID);
		emitRunningChanged(SESSION_PATH, true, SESSION_ID);

		expect(host.disposedSessions).toEqual([SESSION_ID]);
		expect(liveRuntimeSubscriptions()).toEqual([]);
		expect(host.pet).toEqual([`forget ${SESSION_ID}`]);
		expect(host.monitoringStopped).toEqual([SESSION_ID]);
		expect(host.log.filter(([channel]) => channel === CHANNEL.runningChanged)).toEqual([
			[CHANNEL.runningChanged, { sessionPath: SESSION_PATH, running: true, sessionId: SESSION_ID, cwd: CWD }],
			[CHANNEL.runningChanged, { sessionPath: SESSION_PATH, running: true, sessionId: SESSION_ID }],
		]);
	});

	it("调试模式下按会话给回复编号、记下本轮耗时；DISPOSE 后从 1 重新编号，不沿用旧的轮次开始时间", async () => {
		host.debug.mode = true;
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(1_000);
		await session.invoke(CHANNEL.subscribe, SESSION_ID);

		emitSessionEvent(SESSION_ID, TURN_START);
		vi.setSystemTime(1_500);
		emitSessionEvent(SESSION_ID, ASSISTANT_DONE);
		emitSessionEvent(SESSION_ID, ASSISTANT_DONE);
		await session.invoke(CHANNEL.dispose, SESSION_ID);
		await session.invoke(CHANNEL.create, { cwd: CWD }, "conversation");
		vi.setSystemTime(2_000);
		emitSessionEvent(SESSION_ID, ASSISTANT_DONE);

		expect(host.debug.writes).toEqual([
			{ projectName: "project", sessionId: SESSION_ID, seq: 1, durationMs: 500 },
			{ projectName: "project", sessionId: SESSION_ID, seq: 2, durationMs: 500 },
			{ projectName: "project", sessionId: SESSION_ID, seq: 1, durationMs: 0 },
		]);
	});
});

describe("只读查看器", () => {
	it("每个窗口从 viewer-1 起编号；VIEWER_UNSUBSCRIBE 只关掉对应的那个", async () => {
		const first = await session.invoke(CHANNEL.viewerSubscribe, "/sessions/im-1.jsonl");
		await session.invoke(CHANNEL.viewerSubscribe, "/sessions/im-2.jsonl");

		expect(first).toEqual({ subscriptionId: "viewer-1", initial: { start: 0, entries: [] } });
		expect(openViewers()).toEqual(["/sessions/im-1.jsonl", "/sessions/im-2.jsonl"]);

		await session.invoke(CHANNEL.viewerUnsubscribe, "viewer-1");

		expect(openViewers()).toEqual(["/sessions/im-2.jsonl"]);
	});

	it("渲染进程崩溃时全部关掉", async () => {
		const first = await session.invoke(CHANNEL.viewerSubscribe, "/sessions/im-1.jsonl");
		await session.invoke(CHANNEL.viewerSubscribe, "/sessions/im-2.jsonl");

		session.contents.emit("render-process-gone");

		expect(first).toEqual({ subscriptionId: "viewer-1", initial: { start: 0, entries: [] } });
		expect(openViewers()).toEqual([]);
	});

	it("拆除窗口时全部关掉", async () => {
		await session.invoke(CHANNEL.viewerSubscribe, "/sessions/im-1.jsonl");
		await session.invoke(CHANNEL.viewerSubscribe, "/sessions/im-2.jsonl");

		session.teardown();

		expect(openViewers()).toEqual([]);
	});
});
