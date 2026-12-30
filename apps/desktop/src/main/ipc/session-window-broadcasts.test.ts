import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import {
	CHANNEL,
	emitMcpTasksChanged,
	emitRunningChanged,
	type FakeRendererContents,
	host,
	type InteractiveSession,
	openInteractiveSession,
	openOtherWindow,
	pendingChanged,
	question,
} from "./session-interactions.testing.js";

const RUNNING_CHANGED = "vetta:session:running-changed";
const MCP_TASKS_CHANGED = "vetta:session:mcp-tasks-changed";
const SET_GLOBAL_AGENT_MODE = "vetta:session:set-global-agent-mode";
const AGENT_MODE_CHANGED = "vetta:session:agent-mode-changed";
const BACKGROUND_SESSION_PATH = "/sessions/background.jsonl";

let session: InteractiveSession;

beforeEach(async () => {
	session = await openInteractiveSession();
});

afterEach(() => {
	session.teardown();
});

/** 关窗途中的窗口：还在窗口列表里，webContents 已经销毁。 */
function openClosingWindow(): FakeRendererContents {
	const contents = openOtherWindow();
	contents.destroyed = true;
	return contents;
}

function on(log: ReadonlyArray<readonly [string, unknown]>, channel: string): Array<readonly [string, unknown]> {
	return log.filter(([candidate]) => candidate === channel);
}

describe("待办计数广播", () => {
	it("有窗口发不出去时，排在后面的窗口照样收到", async () => {
		openClosingWindow();
		openOtherWindow().failingChannels.add(CHANNEL.pendingChanged);
		const healthy = openOtherWindow();
		const result = getDesktopUserQuestionBroker().handle(question("q1"), new AbortController().signal);

		expect(await session.invoke(CHANNEL.questionResponse, "q1", { cancelled: false, answers: [] })).toBeUndefined();

		expect(await result).toEqual({ cancelled: false, answers: [] });
		expect(healthy.received).toEqual([pendingChanged(1), pendingChanged(0)]);
		expect(on(host.log, CHANNEL.pendingChanged)).toEqual([pendingChanged(1), pendingChanged(0)]);
	});
});

describe("运行态广播", () => {
	const started = [RUNNING_CHANGED, { sessionPath: BACKGROUND_SESSION_PATH, running: true, sessionId: "sess-bg" }];

	it("主窗口与其它存活窗口各收到一次，跳过关窗途中的窗口", () => {
		openClosingWindow();
		const other = openOtherWindow();

		emitRunningChanged(BACKGROUND_SESSION_PATH, true, "sess-bg");

		expect(on(host.log, RUNNING_CHANGED)).toEqual([started]);
		expect(other.received).toEqual([started]);
	});

	it("主窗口的 webContents 已销毁时，其它窗口照样收到", () => {
		session.contents.destroyed = true;
		const other = openOtherWindow();

		emitRunningChanged(BACKGROUND_SESSION_PATH, true, "sess-bg");

		expect(on(host.log, RUNNING_CHANGED)).toEqual([]);
		expect(other.received).toEqual([started]);
	});
});

describe("切换新会话默认工作模式", () => {
	it("写入配置并同步给各窗口；关窗途中的窗口跳过，排在后面的窗口照样收到", async () => {
		openClosingWindow();
		const other = openOtherWindow();

		expect(await session.invoke(SET_GLOBAL_AGENT_MODE, "work")).toBeUndefined();

		expect(host.configWrites).toEqual([{ defaultAgentMode: "work" }]);
		expect(on(host.log, AGENT_MODE_CHANGED)).toEqual([[AGENT_MODE_CHANGED, "work"]]);
		expect(other.received).toEqual([[AGENT_MODE_CHANGED, "work"]]);
	});
});

describe("MCP 任务变化", () => {
	it("只推给主窗口；主窗口的 webContents 已销毁时不再推", () => {
		const other = openOtherWindow();
		const event = { tasks: [] };

		emitMcpTasksChanged(event);
		session.contents.destroyed = true;
		emitMcpTasksChanged(event);

		expect(on(host.log, MCP_TASKS_CHANGED)).toEqual([[MCP_TASKS_CHANGED, event]]);
		expect(other.received).toEqual([]);
	});
});
