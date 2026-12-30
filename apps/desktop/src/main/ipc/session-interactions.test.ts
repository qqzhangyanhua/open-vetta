import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDesktopPlanReviewBroker } from "../conversations/plan-review-broker.js";
import { getDesktopSandboxAuthorizationBroker } from "../conversations/sandbox-authorization-broker.js";
import { getDesktopUserQuestionBroker } from "../conversations/user-question-broker.js";
import {
	CANCELLED_QUESTION,
	CHANNEL,
	elicit,
	host,
	type InteractiveSession,
	openInteractiveSession,
	pendingChanged,
	pendingElicitationId,
	pendingNotice,
	planReview,
	question,
	resolvedEvent,
	SESSION_ID,
	SESSION_PATH,
	sandboxGrant,
} from "./session-interactions.testing.js";

let session: InteractiveSession;

beforeEach(async () => {
	session = await openInteractiveSession();
});

afterEach(() => {
	session.teardown();
});

describe("ask_user_question 提问", () => {
	it("送到渲染端、标记待办并提醒，答复后清标记再广播已结束", async () => {
		const result = getDesktopUserQuestionBroker().handle(question("q1"), new AbortController().signal);

		expect(host.log).toEqual([[CHANNEL.questionRequest, question("q1")], pendingChanged(1), pendingNotice]);
		expect(host.pet).toEqual(["begin sess-1 question:q1"]);
		expect(await session.invoke(CHANNEL.questionListPending)).toEqual([question("q1")]);
		expect(await session.invoke(CHANNEL.pendingList)).toEqual([{ sessionPath: SESSION_PATH, count: 1 }]);

		const answers = [{ question: "Deploy now?", answers: ["Yes"] }];
		await session.invoke(CHANNEL.questionResponse, "q1", { cancelled: false, answers });

		expect(await result).toEqual({ cancelled: false, answers });
		expect(host.log.slice(3)).toEqual([pendingChanged(0), [CHANNEL.questionResolved, resolvedEvent("q1")]]);
		expect(host.pet).toEqual(["begin sess-1 question:q1", "end sess-1 question:q1"]);
		expect(await session.invoke(CHANNEL.questionListPending)).toEqual([]);
		expect(await session.invoke(CHANNEL.pendingList)).toEqual([]);
	});

	it("重复答复和未知 requestId 不会再次收尾", async () => {
		const result = getDesktopUserQuestionBroker().handle(question("q1"), new AbortController().signal);
		await session.invoke(CHANNEL.questionResponse, "q1", { cancelled: true, answers: [] });
		await result;
		const settled = [...host.log];

		await session.invoke(CHANNEL.questionResponse, "q1", { cancelled: false, answers: [] });
		await session.invoke(CHANNEL.questionResponse, "missing", { cancelled: false, answers: [] });

		expect(host.log).toEqual(settled);
		expect(host.pet).toEqual(["begin sess-1 question:q1", "end sess-1 question:q1"]);
	});

	it("中断时按取消收尾，之后渲染端的答复不再生效", async () => {
		const controller = new AbortController();
		const result = getDesktopUserQuestionBroker().handle(question("q1"), controller.signal);

		controller.abort();

		expect(await result).toEqual(CANCELLED_QUESTION);
		expect(host.log).toEqual([
			[CHANNEL.questionRequest, question("q1")],
			pendingChanged(1),
			pendingNotice,
			pendingChanged(0),
			[CHANNEL.questionResolved, resolvedEvent("q1")],
		]);
		await session.invoke(CHANNEL.questionResponse, "q1", { cancelled: false, answers: [] });
		expect(host.log).toHaveLength(5);
		expect(host.pet).toEqual(["begin sess-1 question:q1", "end sess-1 question:q1"]);
	});

	it("渲染端已销毁时直接取消：不发请求、不标记、不提醒", async () => {
		session.contents.destroyed = true;

		const result = await getDesktopUserQuestionBroker().handle(question("q1"), new AbortController().signal);

		expect(result).toEqual(CANCELLED_QUESTION);
		expect(host.log).toEqual([]);
		expect(host.pet).toEqual([]);
		expect(await session.invoke(CHANNEL.pendingList)).toEqual([]);
	});

	it("会话没有 cwd 时只标记待办不提醒；还没有会话文件时只让桌宠等待", async () => {
		host.sessionPaths.set("sess-2", "/sessions/sess-2.jsonl");
		const controller = new AbortController();
		const withoutCwd = getDesktopUserQuestionBroker().handle(question("q2", "sess-2"), controller.signal);
		const withoutPath = getDesktopUserQuestionBroker().handle(question("q3", "sess-3"), controller.signal);

		expect(host.log).toEqual([
			[CHANNEL.questionRequest, question("q2", "sess-2")],
			pendingChanged(1, "/sessions/sess-2.jsonl"),
			[CHANNEL.questionRequest, question("q3", "sess-3")],
		]);
		expect(host.pet).toEqual(["begin sess-2 question:q2", "begin sess-3 question:q3"]);

		controller.abort();
		await Promise.all([withoutCwd, withoutPath]);
		expect(await session.invoke(CHANNEL.pendingList)).toEqual([]);
		expect(host.pet.slice(2)).toEqual(["end sess-2 question:q2", "end sess-3 question:q3"]);
	});
});

describe("exit_plan_mode 计划审批", () => {
	it("送到渲染端、标记待办并提醒，答复后清标记再广播已结束", async () => {
		const result = getDesktopPlanReviewBroker().handle(planReview("p1"), new AbortController().signal);

		expect(host.log).toEqual([[CHANNEL.planRequest, planReview("p1")], pendingChanged(1), pendingNotice]);
		expect(host.pet).toEqual(["begin sess-1 plan-review:p1"]);
		expect(await session.invoke(CHANNEL.planListPending)).toEqual([planReview("p1")]);

		await session.invoke(CHANNEL.planResponse, "p1", { decision: "approve" });

		expect(await result).toEqual({ decision: "approve" });
		expect(host.log.slice(3)).toEqual([pendingChanged(0), [CHANNEL.planResolved, resolvedEvent("p1")]]);
		expect(host.pet).toEqual(["begin sess-1 plan-review:p1", "end sess-1 plan-review:p1"]);
		expect(await session.invoke(CHANNEL.planListPending)).toEqual([]);
		expect(await session.invoke(CHANNEL.pendingList)).toEqual([]);
	});

	it("中断时按取消收尾", async () => {
		const controller = new AbortController();
		const result = getDesktopPlanReviewBroker().handle(planReview("p1"), controller.signal);

		controller.abort();

		expect(await result).toEqual({ decision: "cancelled" });
		expect(host.log.slice(3)).toEqual([pendingChanged(0), [CHANNEL.planResolved, resolvedEvent("p1")]]);
		expect(host.pet).toEqual(["begin sess-1 plan-review:p1", "end sess-1 plan-review:p1"]);
	});

	it("渲染端已销毁时直接取消：不发请求、不标记、不提醒", async () => {
		session.contents.destroyed = true;

		const result = await getDesktopPlanReviewBroker().handle(planReview("p1"), new AbortController().signal);

		expect(result).toEqual({ decision: "cancelled" });
		expect(host.log).toEqual([]);
		expect(host.pet).toEqual([]);
		expect(await session.invoke(CHANNEL.planListPending)).toEqual([]);
	});
});

describe("MCP elicitation 询问", () => {
	it("送到渲染端、标记待办并提醒，答复后清标记再广播已结束", async () => {
		const result = elicit(new AbortController().signal);
		const requestId = pendingElicitationId();
		const request = {
			requestId,
			sessionId: SESSION_ID,
			serverName: "docs",
			message: "Sign in to Docs",
			mode: "url",
			url: "https://docs.example.com/login",
		};

		expect(host.log).toEqual([[CHANNEL.elicitationRequest, request], pendingChanged(1), pendingNotice]);
		expect(host.pet).toEqual([`begin sess-1 mcp-elicitation:${requestId}`]);
		expect(await session.invoke(CHANNEL.elicitationListPending)).toEqual([request]);

		await session.invoke(CHANNEL.elicitationResponse, requestId, { action: "accept" });

		expect(await result).toEqual({ action: "accept" });
		expect(host.log.slice(3)).toEqual([pendingChanged(0), [CHANNEL.elicitationResolved, resolvedEvent(requestId)]]);
		expect(host.pet.slice(1)).toEqual([`end sess-1 mcp-elicitation:${requestId}`]);
		expect(await session.invoke(CHANNEL.elicitationListPending)).toEqual([]);
	});

	it("中断时按取消收尾，之后渲染端的答复不再生效", async () => {
		const controller = new AbortController();
		const result = elicit(controller.signal);
		const requestId = pendingElicitationId();

		controller.abort();

		expect(await result).toEqual({ action: "cancel" });
		expect(host.log.slice(3)).toEqual([pendingChanged(0), [CHANNEL.elicitationResolved, resolvedEvent(requestId)]]);
		await session.invoke(CHANNEL.elicitationResponse, requestId, { action: "accept" });
		expect(host.log).toHaveLength(5);
	});

	it("渲染端已销毁时直接取消：不发请求、不标记、不提醒", async () => {
		session.contents.destroyed = true;

		expect(await elicit(new AbortController().signal)).toEqual({ action: "cancel" });
		expect(host.log).toEqual([]);
		expect(host.pet).toEqual([]);
	});
});

describe("沙箱授权", () => {
	it("送到渲染端、标记待办并提醒，答复后清标记再广播已结束", async () => {
		const result = getDesktopSandboxAuthorizationBroker().handle(sandboxGrant("g1"), new AbortController().signal);

		expect(host.log).toEqual([[CHANNEL.sandboxRequest, sandboxGrant("g1")], pendingChanged(1), pendingNotice]);
		expect(host.pet).toEqual(["begin sess-1 sandbox:g1"]);
		expect(await session.invoke(CHANNEL.sandboxListPending)).toEqual([sandboxGrant("g1")]);

		await session.invoke(CHANNEL.sandboxResponse, "g1", "allow_session");

		expect(await result).toBe("allow_session");
		expect(host.log.slice(3)).toEqual([pendingChanged(0), [CHANNEL.sandboxResolved, resolvedEvent("g1")]]);
		expect(host.pet).toEqual(["begin sess-1 sandbox:g1", "end sess-1 sandbox:g1"]);
		expect(await session.invoke(CHANNEL.sandboxListPending)).toEqual([]);
	});

	it("按到达顺序列出待处理授权；重复答复不会再次收尾，未知决定按拒绝处理", async () => {
		const broker = getDesktopSandboxAuthorizationBroker();
		const first = broker.handle(sandboxGrant("g1"), new AbortController().signal);
		const second = broker.handle(sandboxGrant("g2"), new AbortController().signal);
		expect(await session.invoke(CHANNEL.sandboxListPending)).toEqual([sandboxGrant("g1"), sandboxGrant("g2")]);

		await session.invoke(CHANNEL.sandboxResponse, "g2", "allow_once");
		await session.invoke(CHANNEL.sandboxResponse, "g2", "allow_session");
		expect(await second).toBe("allow_once");
		expect(await session.invoke(CHANNEL.sandboxListPending)).toEqual([sandboxGrant("g1")]);

		await session.invoke(CHANNEL.sandboxResponse, "g1", "allow_forever");
		expect(await first).toBe("deny");
		expect(host.log.filter(([channel]) => channel === CHANNEL.sandboxResolved)).toEqual([
			[CHANNEL.sandboxResolved, resolvedEvent("g2")],
			[CHANNEL.sandboxResolved, resolvedEvent("g1")],
		]);
	});

	it("中断时按拒绝收尾", async () => {
		const controller = new AbortController();
		const result = getDesktopSandboxAuthorizationBroker().handle(sandboxGrant("g1"), controller.signal);

		controller.abort();

		expect(await result).toBe("deny");
		expect(host.log.slice(3)).toEqual([pendingChanged(0), [CHANNEL.sandboxResolved, resolvedEvent("g1")]]);
		expect(await session.invoke(CHANNEL.sandboxListPending)).toEqual([]);
	});

	it("渲染端已销毁时直接拒绝：不发请求、不标记、不提醒", async () => {
		session.contents.destroyed = true;

		const result = await getDesktopSandboxAuthorizationBroker().handle(
			sandboxGrant("g1"),
			new AbortController().signal,
		);

		expect(result).toBe("deny");
		expect(host.log).toEqual([]);
		expect(host.pet).toEqual([]);
		expect(await session.invoke(CHANNEL.sandboxListPending)).toEqual([]);
	});
});

describe("渲染端离开与窗口拆除", () => {
	function presentAll() {
		const signal = new AbortController().signal;
		const results = {
			question: getDesktopUserQuestionBroker().handle(question("q1"), signal),
			plan: getDesktopPlanReviewBroker().handle(planReview("p1"), signal),
			elicitation: elicit(signal),
			sandbox: getDesktopSandboxAuthorizationBroker().handle(sandboxGrant("g1"), signal),
		};
		const elicitationId = pendingElicitationId();
		host.log.length = 0;
		host.pet.length = 0;
		return { results, elicitationId };
	}

	async function settledResults(results: ReturnType<typeof presentAll>["results"]) {
		return {
			question: await results.question,
			plan: await results.plan,
			elicitation: await results.elicitation,
			sandbox: await results.sandbox,
		};
	}

	const cancelledResults = {
		question: CANCELLED_QUESTION,
		plan: { decision: "cancelled" },
		elicitation: { action: "cancel" },
		sandbox: "deny",
	};

	it("render-process-gone 按提问、计划、MCP、沙箱的顺序全部取消并清掉待办", async () => {
		const { results, elicitationId } = presentAll();

		session.contents.emit("render-process-gone");

		expect(host.pet).toEqual([
			"end sess-1 question:q1",
			"end sess-1 plan-review:p1",
			`end sess-1 mcp-elicitation:${elicitationId}`,
			"end sess-1 sandbox:g1",
		]);
		expect(host.log).toEqual([
			[CHANNEL.planResolved, resolvedEvent("p1")],
			pendingChanged(0),
			[CHANNEL.sandboxResolved, resolvedEvent("g1")],
		]);
		expect(await settledResults(results)).toEqual(cancelledResults);
		// 提问与 MCP 的「已结束」由各自 broker 在结算后异步广播，两者之间不保证先后。
		const asyncResolved = host.log.slice(3).map(([channel]) => channel);
		expect(asyncResolved.sort()).toEqual([CHANNEL.elicitationResolved, CHANNEL.questionResolved]);
		for (const channel of [
			CHANNEL.questionListPending,
			CHANNEL.planListPending,
			CHANNEL.elicitationListPending,
			CHANNEL.sandboxListPending,
			CHANNEL.pendingList,
		]) {
			expect(await session.invoke(channel)).toEqual([]);
		}
	});

	it("teardown 先停桌宠再全部取消，随后摘掉四个交互入口", async () => {
		const { results } = presentAll();

		session.teardown();

		expect(host.pet).toEqual(["dispose"]);
		expect(await settledResults(results)).toEqual(cancelledResults);
		// 提问与 MCP 的「已结束」监听在 teardown 里同步摘掉，赶不上 broker 的异步广播。
		expect(host.log).toEqual([
			[CHANNEL.planResolved, resolvedEvent("p1")],
			pendingChanged(0),
			[CHANNEL.sandboxResolved, resolvedEvent("g1")],
		]);
		expect(getDesktopUserQuestionBroker().isAvailable()).toBe(false);
		expect(getDesktopPlanReviewBroker().isAvailable()).toBe(false);
		expect(getDesktopSandboxAuthorizationBroker().isAvailable()).toBe(false);
		expect(await elicit(new AbortController().signal)).toEqual({ action: "cancel" });
		expect(host.log).toHaveLength(3);
	});
});
