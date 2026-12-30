import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import { RendererInteractionRequests, type RendererTarget, sendToRenderer } from "./renderer-interaction-requests.js";

interface Ask {
	readonly requestId: string;
	readonly sessionId: string;
}

const ask = (requestId: string): Ask => ({ requestId, sessionId: "s1" });

class FakeRenderer implements RendererTarget {
	destroyed = false;
	failing = false;
	readonly sent: Array<readonly [string, unknown]> = [];

	isDestroyed(): boolean {
		return this.destroyed;
	}

	send(channel: string, payload: unknown): void {
		if (this.failing) throw new Error("Render frame was disposed before WebFrameMain could be accessed");
		this.sent.push([channel, payload]);
	}
}

function setup() {
	const renderer = new FakeRenderer();
	const events: string[] = [];
	const requests = new RendererInteractionRequests<Ask, string>({
		target: renderer,
		channel: "ask",
		cancelled: "cancelled",
		onPresented: (request) => events.push(`presented ${request.requestId}`),
		onSettled: (request) => events.push(`settled ${request.requestId}`),
	});
	return { renderer, events, requests };
}

function abortListeners(signal: AbortSignal): number {
	return getEventListeners(signal, "abort").length;
}

describe("sendToRenderer", () => {
	it("送出时返回 true；渲染端已销毁或发送抛错时返回 false，不往外抛", () => {
		const renderer = new FakeRenderer();
		expect(sendToRenderer(renderer, "ping", 1)).toBe(true);

		renderer.failing = true;
		expect(sendToRenderer(renderer, "ping", 2)).toBe(false);

		renderer.failing = false;
		renderer.destroyed = true;
		expect(sendToRenderer(renderer, "ping", 3)).toBe(false);
		expect(renderer.sent).toEqual([["ping", 1]]);
	});
});

describe("RendererInteractionRequests", () => {
	it("送到渲染端后登记；答复只结算一次，结算后撤掉登记与中断监听再收尾", async () => {
		const { renderer, events, requests } = setup();
		const controller = new AbortController();

		const result = requests.request(ask("r1"), controller.signal);

		expect(renderer.sent).toEqual([["ask", ask("r1")]]);
		expect(events).toEqual(["presented r1"]);
		expect(requests.listRequests()).toEqual([ask("r1")]);
		expect(abortListeners(controller.signal)).toBe(1);

		requests.respond("r1", "yes");
		requests.respond("r1", "again");
		controller.abort();

		expect(await result).toBe("yes");
		expect(events).toEqual(["presented r1", "settled r1"]);
		expect(requests.listRequests()).toEqual([]);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("未知 requestId 的答复不做任何事", () => {
		const { events, requests } = setup();
		void requests.request(ask("r1"));

		requests.respond("missing", "yes");

		expect(events).toEqual(["presented r1"]);
		expect(requests.listRequests()).toEqual([ask("r1")]);
	});

	it("调用时信号已经中断：直接交出取消结果，不发送、不登记、不挂监听", async () => {
		const { renderer, events, requests } = setup();
		const controller = new AbortController();
		controller.abort();

		expect(await requests.request(ask("r1"), controller.signal)).toBe("cancelled");

		expect(renderer.sent).toEqual([]);
		expect(events).toEqual([]);
		expect(requests.listRequests()).toEqual([]);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("渲染端已销毁：直接交出取消结果，不发送、不登记", async () => {
		const { renderer, events, requests } = setup();
		renderer.destroyed = true;

		expect(await requests.request(ask("r1"), new AbortController().signal)).toBe("cancelled");

		expect(renderer.sent).toEqual([]);
		expect(events).toEqual([]);
		expect(requests.listRequests()).toEqual([]);
	});

	it("请求发送抛错：交出取消结果并撤掉登记与中断监听，不进入呈现也不收尾", async () => {
		const { renderer, events, requests } = setup();
		renderer.failing = true;
		const controller = new AbortController();

		expect(await requests.request(ask("r1"), controller.signal)).toBe("cancelled");

		expect(events).toEqual([]);
		expect(requests.listRequests()).toEqual([]);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("送达后中断：交出取消结果并收尾，之后的答复不再生效", async () => {
		const { events, requests } = setup();
		const controller = new AbortController();
		const result = requests.request(ask("r1"), controller.signal);

		controller.abort();
		requests.respond("r1", "yes");

		expect(await result).toBe("cancelled");
		expect(events).toEqual(["presented r1", "settled r1"]);
		expect(requests.listRequests()).toEqual([]);
	});

	it("按到达顺序列出；cancelAll 按到达顺序全部交出取消结果并清空", async () => {
		const { events, requests } = setup();
		const results = [requests.request(ask("r1")), requests.request(ask("r2")), requests.request(ask("r3"))];
		expect(requests.listRequests()).toEqual([ask("r1"), ask("r2"), ask("r3")]);

		requests.respond("r2", "yes");
		expect(requests.listRequests()).toEqual([ask("r1"), ask("r3")]);
		requests.cancelAll();
		requests.respond("r1", "late");

		expect(await Promise.all(results)).toEqual(["cancelled", "yes", "cancelled"]);
		expect(events.slice(3)).toEqual(["settled r2", "settled r1", "settled r3"]);
		expect(requests.listRequests()).toEqual([]);
	});

	it("cancelAll 途中收尾回调又答复了后面的请求：每个请求仍只结算一次", async () => {
		const events: string[] = [];
		const requests: RendererInteractionRequests<Ask, string> = new RendererInteractionRequests<Ask, string>({
			target: new FakeRenderer(),
			channel: "ask",
			cancelled: "cancelled",
			onSettled: (request) => {
				events.push(`settled ${request.requestId}`);
				if (request.requestId === "r1") requests.respond("r2", "yes");
			},
		});
		const results = [requests.request(ask("r1")), requests.request(ask("r2"))];

		requests.cancelAll();

		expect(await Promise.all(results)).toEqual(["cancelled", "yes"]);
		expect(events).toEqual(["settled r1", "settled r2"]);
	});

	it("先交出结果再收尾：收尾抛错时错误照样抛给答复方，调用方仍拿到结果", async () => {
		const requests = new RendererInteractionRequests<Ask, string>({
			target: new FakeRenderer(),
			channel: "ask",
			cancelled: "cancelled",
			onSettled: () => {
				throw new Error("pending broadcast failed");
			},
		});
		const result = requests.request(ask("r1"));

		expect(() => requests.respond("r1", "yes")).toThrow("pending broadcast failed");

		expect(await result).toBe("yes");
		expect(requests.listRequests()).toEqual([]);
	});

	it("同一 requestId 重复登记时，旧请求结算不会摘掉新请求的登记", async () => {
		const { requests } = setup();
		const older = new AbortController();
		const first = requests.request(ask("r1"), older.signal);
		const second = requests.request(ask("r1"));

		older.abort();
		expect(await first).toBe("cancelled");
		expect(requests.listRequests()).toEqual([ask("r1")]);

		requests.respond("r1", "yes");
		expect(await second).toBe("yes");
	});
});
