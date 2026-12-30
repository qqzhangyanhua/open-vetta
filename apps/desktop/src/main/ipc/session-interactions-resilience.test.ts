import { getEventListeners } from "node:events";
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
	planReview,
	question,
	SESSION_ID,
	SESSION_PATH,
	sandboxGrant,
} from "./session-interactions.testing.js";

let session: InteractiveSession;

beforeEach(async () => {
	session = await openInteractiveSession();
});

afterEach(() => {
	session.contents.failingChannels.clear();
	session.teardown();
});

interface InteractionKind {
	readonly name: string;
	readonly requestChannel: string;
	readonly resolvedChannel: string;
	readonly listChannel: string;
	readonly cancelled: unknown;
	readonly answered: unknown;
	start(signal: AbortSignal): Promise<unknown>;
	respond(session: InteractiveSession): Promise<unknown>;
}

const kinds: readonly InteractionKind[] = [
	{
		name: "提问",
		requestChannel: CHANNEL.questionRequest,
		resolvedChannel: CHANNEL.questionResolved,
		listChannel: CHANNEL.questionListPending,
		cancelled: CANCELLED_QUESTION,
		answered: { cancelled: false, answers: [] },
		start: (signal) => getDesktopUserQuestionBroker().handle(question("q1"), signal),
		respond: (target) => target.invoke(CHANNEL.questionResponse, "q1", { cancelled: false, answers: [] }),
	},
	{
		name: "计划审批",
		requestChannel: CHANNEL.planRequest,
		resolvedChannel: CHANNEL.planResolved,
		listChannel: CHANNEL.planListPending,
		cancelled: { decision: "cancelled" },
		answered: { decision: "approve" },
		start: (signal) => getDesktopPlanReviewBroker().handle(planReview("p1"), signal),
		respond: (target) => target.invoke(CHANNEL.planResponse, "p1", { decision: "approve" }),
	},
	{
		name: "MCP 询问",
		requestChannel: CHANNEL.elicitationRequest,
		resolvedChannel: CHANNEL.elicitationResolved,
		listChannel: CHANNEL.elicitationListPending,
		cancelled: { action: "cancel" },
		answered: { action: "accept" },
		start: (signal) => elicit(signal),
		respond: (target) => target.invoke(CHANNEL.elicitationResponse, pendingElicitationId(), { action: "accept" }),
	},
	{
		name: "沙箱授权",
		requestChannel: CHANNEL.sandboxRequest,
		resolvedChannel: CHANNEL.sandboxResolved,
		listChannel: CHANNEL.sandboxListPending,
		cancelled: "deny",
		answered: "allow_once",
		start: (signal) => getDesktopSandboxAuthorizationBroker().handle(sandboxGrant("g1"), signal),
		respond: (target) => target.invoke(CHANNEL.sandboxResponse, "g1", "allow_once"),
	},
];

/** 「会话在等你」的两种信号：侧栏待办计数与系统提醒。 */
function waitingSignals(): Array<readonly [string, unknown]> {
	return host.log.filter(([channel]) => channel === CHANNEL.pendingChanged || channel === "notify");
}

async function expectNothingPending(kind: InteractionKind): Promise<void> {
	expect(await session.invoke(kind.listChannel)).toEqual([]);
	expect(await session.invoke(CHANNEL.pendingList)).toEqual([]);
}

describe.each(kinds.map((kind) => [kind.name, kind] as const))("%s", (_name, kind) => {
	it("请求没送到渲染端时按取消结算：不留登记和中断监听，桌宠不进入等待，也不标记、不提醒", async () => {
		session.contents.failingChannels.add(kind.requestChannel);
		const controller = new AbortController();

		expect(await kind.start(controller.signal)).toEqual(kind.cancelled);

		expect(host.pet).toEqual([]);
		expect(waitingSignals()).toEqual([]);
		expect(getEventListeners(controller.signal, "abort")).toEqual([]);
		await expectNothingPending(kind);
	});

	it("「已结束」没送到渲染端时，答复照常生效并收尾", async () => {
		session.contents.failingChannels.add(kind.resolvedChannel);
		const result = kind.start(new AbortController().signal);

		expect(await kind.respond(session)).toBeUndefined();

		expect(await result).toEqual(kind.answered);
		expect(waitingSignals().at(-1)).toEqual(pendingChanged(0));
		expect(host.pet.map((entry) => entry.split(" ")[0])).toEqual(["begin", "end"]);
		await expectNothingPending(kind);
	});

	it("待办计数从 1 降到 0 的广播发不出去时，答复照常生效并收尾", async () => {
		const result = kind.start(new AbortController().signal);
		session.contents.failingChannels.add(CHANNEL.pendingChanged);

		expect(await kind.respond(session)).toBeUndefined();

		expect(await result).toEqual(kind.answered);
		expect(host.log.filter(([channel]) => channel === kind.resolvedChannel)).toHaveLength(1);
		expect(host.pet.map((entry) => entry.split(" ")[0])).toEqual(["begin", "end"]);
		await expectNothingPending(kind);
	});

	it("等待期间运行时不再认得会话文件，结束时仍清掉开始时标记的待办", async () => {
		const result = kind.start(new AbortController().signal);
		expect(await session.invoke(CHANNEL.pendingList)).toEqual([{ sessionPath: SESSION_PATH, count: 1 }]);

		host.sessionPaths.delete(SESSION_ID);
		await kind.respond(session);

		expect(await result).toEqual(kind.answered);
		expect(waitingSignals().at(-1)).toEqual(pendingChanged(0));
		await expectNothingPending(kind);
	});
});

describe("渲染端离开时「已结束」发不出去", () => {
	it("四类交互仍全部按取消结算，待办全部清掉", async () => {
		const signal = new AbortController().signal;
		const results = kinds.map((kind) => kind.start(signal));
		for (const kind of kinds) session.contents.failingChannels.add(kind.resolvedChannel);

		session.contents.emit("render-process-gone");

		expect(await Promise.all(results)).toEqual(kinds.map((kind) => kind.cancelled));
		expect(host.pet.filter((entry) => entry.startsWith("end "))).toHaveLength(kinds.length);
		expect(waitingSignals().at(-1)).toEqual(pendingChanged(0));
		for (const kind of kinds) await expectNothingPending(kind);
	});
});

describe("渲染端离开时待办计数广播发不出去", () => {
	it("四类交互仍全部按取消结算，待办全部清掉", async () => {
		const signal = new AbortController().signal;
		const results = kinds.map((kind) => kind.start(signal));
		session.contents.failingChannels.add(CHANNEL.pendingChanged);

		session.contents.emit("render-process-gone");

		expect(await Promise.all(results)).toEqual(kinds.map((kind) => kind.cancelled));
		expect(host.pet.filter((entry) => entry.startsWith("end "))).toHaveLength(kinds.length);
		for (const kind of kinds) await expectNothingPending(kind);
	});
});
