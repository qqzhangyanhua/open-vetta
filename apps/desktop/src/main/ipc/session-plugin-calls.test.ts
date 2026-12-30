import { getEventListeners } from "node:events";
import type { AgentPluginSystemPromptInvocation } from "@vetta/coding-agent/plugin-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import {
	CANCELLED_QUESTION,
	CHANNEL,
	host,
	type InteractiveSession,
	openInteractiveSession,
	pluginCatalog,
	pluginRuntime,
	question,
} from "./session-interactions.testing.js";
import {
	continuationKind,
	continuationRequest,
	hookKind,
	kinds,
	lastRequestId,
	MAIN_FRAME_NAVIGATION,
	normalizedUnitsBlock,
	type Outcome,
	PLUGIN_CHANNEL,
	PLUGIN_ID,
	type PluginCallKind,
	RENDER_FRAME_GONE,
	requestsOn,
	soon,
	systemPromptCall,
	systemPromptKind,
	tick,
	toolCall,
	toolKind,
	toolToggle,
	track,
	unitsBlock,
} from "./session-plugin-calls.testing.js";

let session: InteractiveSession;

beforeEach(async () => {
	session = await openInteractiveSession();
	pluginCatalog.plugins.push({ id: PLUGIN_ID, permissions: [], grantedPermissions: [] });
	await session.invoke(PLUGIN_CHANNEL.hostReady);
});

afterEach(() => {
	vi.useRealTimers();
	session.contents.failingChannels.clear();
	session.teardown();
});

function respond(kind: PluginCallKind, response: unknown): Promise<unknown> {
	return session.invoke(kind.responseChannel, lastRequestId(kind.requestChannel), response);
}

describe.each(kinds.map((kind) => [kind.name, kind] as const))("插件%s调用", (_name, kind) => {
	it("带上 requestId 发给宿主渲染端，按回包结算", async () => {
		const result = track(kind.call());
		await tick();
		expect(requestsOn(kind.requestChannel)).toEqual([{ ...kind.sent, requestId: expect.any(String) }]);

		await respond(kind, kind.answer);
		expect(await result).toEqual(kind.answered);
	});

	it("调用前 handler 已不可用：不发请求，以拒绝原因 reject", async () => {
		pluginCatalog.rejections.set(kind.rejection, "Handler was revoked");
		expect(await track(kind.call())).toEqual({ rejected: "Handler was revoked" });
		expect(requestsOn(kind.requestChannel)).toEqual([]);
	});

	it("回包时 handler 已不可用：以拒绝原因 reject", async () => {
		const result = track(kind.call());
		await tick();
		pluginCatalog.rejections.set(kind.rejection, "Handler was revoked");
		await respond(kind, kind.answer);
		expect(await result).toEqual({ rejected: "Handler was revoked" });
	});

	it("回包带 error：以它 reject，error 为空时用缺省信息", async () => {
		const named = track(kind.call());
		await tick();
		await respond(kind, { error: "Quota exceeded" });
		const unnamed = track(kind.call());
		await tick();
		await respond(kind, { error: null });

		expect([await named, await unnamed]).toEqual([{ rejected: "Quota exceeded" }, { rejected: kind.failed }]);
	});

	it("请求发出后中断：按中断结算，迟到的回包被忽略", async () => {
		const controller = new AbortController();
		const result = track(kind.call(controller.signal));
		await tick();
		controller.abort();
		await respond(kind, kind.answer);
		expect(await result).toEqual(kind.aborted);
	});

	it("调用前已中断：不发请求，按中断结算", async () => {
		const controller = new AbortController();
		controller.abort();
		expect(await track(kind.call(controller.signal))).toEqual(kind.aborted);
		expect(requestsOn(kind.requestChannel)).toEqual([]);
	});

	it("主窗口已销毁：不发请求", async () => {
		session.contents.destroyed = true;
		expect(await track(kind.call())).toEqual(kind.destroyed);
		expect(host.log).toEqual([]);
	});

	it("渲染端发不出请求：以发送错误 reject", async () => {
		session.contents.failingChannels.add(kind.requestChannel);
		expect(await track(kind.call())).toEqual({ rejected: RENDER_FRAME_GONE });
	});

	it("渲染端发不出请求：不留中断监听", async () => {
		session.contents.failingChannels.add(kind.requestChannel);
		const controller = new AbortController();
		await track(kind.call(controller.signal));
		expect(getEventListeners(controller.signal, "abort")).toEqual([]);
	});

	it("页面加载中发起的调用等宿主就绪才发出", async () => {
		session.contents.emit("did-start-navigation", MAIN_FRAME_NAVIGATION);
		const result = track(kind.call());
		await tick();
		expect(requestsOn(kind.requestChannel)).toEqual([]);

		await session.invoke(PLUGIN_CHANNEL.hostReady);
		await tick();
		await respond(kind, kind.answer);
		expect(await result).toEqual(kind.answered);
	});

	it("等宿主就绪超过 10 秒：工具以 loading 拒绝，其余照常发出", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		session.contents.emit("did-start-navigation", MAIN_FRAME_NAVIGATION);
		const result = track(kind.call());
		await vi.advanceTimersByTimeAsync(10_000);
		await tick();

		if (kind.loadingTimedOut === "sent") {
			await respond(kind, kind.answer);
			expect(await result).toEqual(kind.answered);
		} else {
			expect(await result).toEqual(kind.loadingTimedOut);
			expect(requestsOn(kind.requestChannel)).toEqual([]);
		}
	});

	it("进行中的调用遇到页面重新加载：只有工具被作废", async () => {
		const result = track(kind.call());
		await tick();
		session.contents.emit("did-start-navigation", MAIN_FRAME_NAVIGATION);
		expect(await soon(result)).toEqual(kind.navigated);
	});

	it("渲染进程崩溃时结算进行中的调用", async () => {
		const result = track(kind.call());
		await tick();
		session.contents.emit("render-process-gone");
		expect(await result).toEqual(kind.renderGone);
	});

	it("渲染进程崩溃时待办计数广播发不出去：进行中的调用照常结算", async () => {
		const waiting = getDesktopUserQuestionBroker().handle(question("q1"), new AbortController().signal);
		const result = track(kind.call());
		await tick();
		session.contents.failingChannels.add(CHANNEL.pendingChanged);

		session.contents.emit("render-process-gone");

		expect(await result).toEqual(kind.renderGone);
		expect(await waiting).toEqual(CANCELLED_QUESTION);
	});

	it("拆除时结算进行中的调用，之后的调用不再进渲染端", async () => {
		const pending = track(kind.call());
		await tick();
		session.teardown();
		expect(await soon(pending)).toEqual(kind.tornDown);
		expect(await track(kind.call())).toEqual(kind.afterTeardown);
		expect(requestsOn(kind.requestChannel)).toHaveLength(1);
	});
});

describe("插件工具调用", () => {
	it("干活期间关掉主窗口后台节流，结算后恢复", async () => {
		const result = track(toolKind.call());
		await tick();
		expect(host.log).toEqual([
			["background-throttling", false],
			[PLUGIN_CHANNEL.toolRequest, { ...toolCall, requestId: expect.any(String) }],
		]);

		await respond(toolKind, { value: 1 });
		expect(await result).toEqual({ resolved: { value: 1, effects: [] } });
		expect(host.log.at(-1)).toEqual(["background-throttling", true]);
	});

	it("渲染端发不出请求时也恢复后台节流", async () => {
		session.contents.failingChannels.add(PLUGIN_CHANNEL.toolRequest);
		await track(toolKind.call());
		expect(host.log).toEqual([
			["background-throttling", false],
			["background-throttling", true],
		]);
	});

	it("中断原因是 Error 时以它 reject，否则用缺省信息", async () => {
		const cancelled = new AbortController();
		const stopped = new AbortController();
		const byError = track(toolKind.call(cancelled.signal));
		const byValue = track(toolKind.call(stopped.signal));
		await tick();
		cancelled.abort(new Error("Turn cancelled"));
		stopped.abort("stop");

		expect([await byError, await byValue]).toEqual([
			{ rejected: "Turn cancelled" },
			{ rejected: "Plugin tool invocation was aborted" },
		]);
	});

	it("同文档导航与子框架导航不作废进行中的调用", async () => {
		const result = track(toolKind.call());
		await tick();
		session.contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
		session.contents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });

		await respond(toolKind, { value: 1 });
		expect(await result).toEqual({ resolved: { value: 1, effects: [] } });
	});
});

describe.each([
	[
		toolKind.name,
		toolKind,
		{ value: 1, effects: [toolToggle] },
		"Plugin acme cannot change runtime tool availability",
	],
	[
		continuationKind.name,
		continuationKind,
		{ value: null, effects: [continuationRequest] },
		"Plugin acme cannot request Agent continuation",
	],
	[
		systemPromptKind.name,
		systemPromptKind,
		{ value: [toolToggle] },
		"Plugin acme cannot change runtime tool availability",
	],
] as const)("插件%s调用的回包", (_name, kind, overreach, overreachError) => {
	it("回包时插件已不在目录：reject", async () => {
		const result = track(kind.call());
		await tick();
		pluginCatalog.plugins.length = 0;
		await respond(kind, kind.answer);
		expect(await result).toEqual({ rejected: "Plugin not found: acme" });
	});

	it("effects 超出插件已获授权的范围：reject", async () => {
		const result = track(kind.call());
		await tick();
		await respond(kind, overreach);
		expect(await result).toEqual({ rejected: overreachError });
	});
});

describe("插件 continuation 调用的回包", () => {
	async function answer(response: unknown): Promise<Outcome> {
		const result = track(continuationKind.call());
		await tick();
		await respond(continuationKind, response);
		return await result;
	}

	it("value 为空：不续写，effects 照常规范化", async () => {
		expect(await answer({ value: null, effects: [unitsBlock] })).toEqual({
			resolved: { value: null, effects: [normalizedUnitsBlock] },
		});
	});

	it("value 不是带 text 的对象：reject", async () => {
		expect(await answer({ value: { text: 7 } })).toEqual({
			rejected: "Plugin continuation returned an invalid result",
		});
	});

	it("idempotencyKey 不是字符串时丢弃", async () => {
		expect(await answer({ value: { text: "Keep going", idempotencyKey: 7 } })).toEqual({
			resolved: { value: { text: "Keep going", idempotencyKey: undefined }, effects: [] },
		});
	});

	it("渲染进程崩溃时的空结果同样复查插件：插件已不在目录则 reject", async () => {
		const result = track(continuationKind.call());
		await tick();
		pluginCatalog.plugins.length = 0;
		session.contents.emit("render-process-gone");
		expect(await result).toEqual({ rejected: "Plugin not found: acme" });
	});
});

describe("插件 system prompt 调用", () => {
	const coreBlock = {
		id: "core.identity",
		type: "base",
		source: { kind: "core" },
		content: "You are Vetta.",
		priority: 100,
		enabled: true,
	} as const;
	const ownBlock = {
		...normalizedUnitsBlock.block,
		type: "plugin",
		source: { kind: "plugin", pluginId: PLUGIN_ID },
	} as const;

	it("未获完整控制权限：遮住别家提示词块的内容、去掉渲染全文再发出", async () => {
		const call: AgentPluginSystemPromptInvocation = {
			...systemPromptCall,
			systemPrompt: {
				base: { blocks: [coreBlock, ownBlock], rendered: "You are Vetta.\nUse metric units." },
				current: { blocks: [coreBlock], rendered: "You are Vetta." },
			},
		};
		void track(pluginRuntime.invokeSystemPrompt(call));
		await tick();

		expect(requestsOn(PLUGIN_CHANNEL.systemPromptRequest)).toEqual([
			{
				...call,
				systemPrompt: {
					base: { blocks: [{ ...coreBlock, content: "" }, ownBlock], rendered: undefined },
					current: { blocks: [{ ...coreBlock, content: "" }], rendered: undefined },
				},
				requestId: expect.any(String),
			},
		]);
	});

	it("插件不在目录：不发请求，reject", async () => {
		pluginCatalog.plugins.length = 0;
		expect(await track(systemPromptKind.call())).toEqual({ rejected: "Plugin not found: acme" });
		expect(requestsOn(PLUGIN_CHANNEL.systemPromptRequest)).toEqual([]);
	});

	it("插件不在目录：不留中断监听；调用前已中断时仍按中断 reject", async () => {
		pluginCatalog.plugins.length = 0;
		const live = new AbortController();
		const aborted = new AbortController();
		aborted.abort();

		expect(await track(systemPromptKind.call(live.signal))).toEqual({ rejected: "Plugin not found: acme" });
		expect(await track(systemPromptKind.call(aborted.signal))).toEqual(systemPromptKind.aborted);
		expect(getEventListeners(live.signal, "abort")).toEqual([]);
	});

	it("回包 value 不是操作数组：reject", async () => {
		const result = track(systemPromptKind.call());
		await tick();
		await respond(systemPromptKind, { value: "Use metric units." });
		expect(await result).toEqual({ rejected: "Invalid dynamic system prompt result" });
	});
});

it.each([
	[toolKind.name, toolKind, { resolved: { value: undefined, effects: [] } }],
	[hookKind.name, hookKind, { resolved: undefined }],
	[continuationKind.name, continuationKind, { resolved: { value: null, effects: [] } }],
	[systemPromptKind.name, systemPromptKind, { rejected: "Invalid dynamic system prompt result" }],
] as const)("插件%s调用的回包为 null：当作空回包读", async (_name, kind, outcome) => {
	const result = track(kind.call());
	await tick();
	await respond(kind, null);
	expect(await result).toEqual(outcome);
});

it.each([
	[PLUGIN_CHANNEL.toolResponse, "Invalid requestId"],
	[PLUGIN_CHANNEL.hookResponse, "Invalid requestId"],
	[PLUGIN_CHANNEL.continuationResponse, "Invalid requestId"],
	[PLUGIN_CHANNEL.systemPromptResponse, "Invalid plugin system prompt request id"],
])("%s 的回包没有 requestId 时报错", async (channel, message) => {
	await expect(session.invoke(channel, " ", { value: 1 })).rejects.toThrow(message);
});
