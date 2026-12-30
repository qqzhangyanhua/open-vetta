import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import { type RendererCall, type RendererCallLease, RendererCalls } from "./renderer-calls.js";
import type { RendererTarget } from "./renderer-interaction-requests.js";

class FakeRenderer implements Pick<RendererTarget, "send"> {
	failure: unknown;
	readonly sent: Array<readonly [string, unknown]> = [];

	send(channel: string, payload: unknown): void {
		if (this.failure !== undefined) throw this.failure;
		this.sent.push([channel, payload]);
	}
}

type Outcome = { readonly resolved: unknown } | { readonly rejected: unknown };

/** 立刻挂上结局处理：调用可能在用例看结局之前就 reject。 */
function track(promise: Promise<unknown>): Promise<Outcome> {
	return promise.then(
		(resolved) => ({ resolved }),
		(rejected: unknown) => ({ rejected }),
	);
}

function setup() {
	const renderer = new FakeRenderer();
	const calls = new RendererCalls(renderer, "call");
	const events: string[] = [];
	const call = (requestId: string, overrides: Partial<RendererCall<string>> = {}): Promise<Outcome> =>
		track(
			calls.call<string>({
				requestId,
				payload: () => {
					events.push(`payload ${requestId}`);
					return { question: requestId };
				},
				aborted: (reason) => `aborted ${String(reason)}`,
				read: (response) => {
					events.push(`read ${requestId}`);
					return `answered ${String(response)}`;
				},
				...overrides,
			}),
		);
	let failLease: ((error: Error) => void) | undefined;
	/** 记下取租约与归还租约。 */
	const acquireLease = (fail: (error: Error) => void): RendererCallLease => {
		events.push("acquire");
		failLease = fail;
		return { ok: true, release: () => events.push("release") };
	};
	/** 渲染端重载或离开时作废租约。 */
	const invalidateLease = (error: Error): void => failLease?.(error);
	return { renderer, calls, events, call, acquireLease, invalidateLease };
}

function abortListeners(signal: AbortSignal): number {
	return getEventListeners(signal, "abort").length;
}

describe("RendererCalls", () => {
	it("带上 requestId 发出；回包经 read 只结算一次，结算后撤掉登记与中断监听", async () => {
		const { renderer, calls, call } = setup();
		const controller = new AbortController();

		const result = call("r1", { signal: controller.signal });

		expect(renderer.sent).toEqual([["call", { question: "r1", requestId: "r1" }]]);
		expect(calls.isPending("r1")).toBe(true);
		expect(abortListeners(controller.signal)).toBe(1);

		calls.respond("r1", "yes");
		calls.respond("r1", "again");
		controller.abort();

		expect(await result).toEqual({ resolved: "answered yes" });
		expect(calls.isPending("r1")).toBe(false);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("read 抛错：以它 reject", async () => {
		const { calls, call } = setup();
		const failure = new Error("Plugin not found: acme");
		const result = call("r1", {
			read: () => {
				throw failure;
			},
		});

		calls.respond("r1", "yes");

		expect(await result).toEqual({ rejected: failure });
	});

	it("未知 requestId 的回包不做任何事", () => {
		const { calls, events, call } = setup();
		void call("r1");

		calls.respond("missing", "yes");

		expect(events).toEqual(["payload r1"]);
		expect(calls.isPending("r1")).toBe(true);
	});

	it("调用时信号已经中断：按 aborted 结算，不取请求体、不取租约、不发送、不挂监听", async () => {
		const { renderer, calls, events, call, acquireLease } = setup();
		const controller = new AbortController();
		controller.abort("stop");

		expect(await call("r1", { signal: controller.signal, lease: acquireLease })).toEqual({
			resolved: "aborted stop",
		});

		expect(events).toEqual([]);
		expect(renderer.sent).toEqual([]);
		expect(calls.isPending("r1")).toBe(false);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("发出后中断：aborted 拿到中断原因，抛错即 reject；迟到的回包被忽略", async () => {
		const { calls, events, call } = setup();
		const controller = new AbortController();
		const cancelled = new Error("Turn cancelled");
		const result = call("r1", {
			signal: controller.signal,
			aborted: (reason) => {
				throw reason;
			},
		});

		controller.abort(cancelled);
		calls.respond("r1", "yes");

		expect(await result).toEqual({ rejected: cancelled });
		expect(events).toEqual(["payload r1"]);
		expect(calls.isPending("r1")).toBe(false);
	});

	it("发送抛错：以发送错误 reject，撤掉登记与中断监听并归还租约；抛出的不是 Error 时包成 Error", async () => {
		const { renderer, calls, events, call, acquireLease } = setup();
		const controller = new AbortController();
		const gone = new Error("Render frame was disposed before WebFrameMain could be accessed");
		renderer.failure = gone;

		expect(await call("r1", { signal: controller.signal, lease: acquireLease })).toEqual({ rejected: gone });
		renderer.failure = "frame gone";
		expect(await call("r2")).toEqual({ rejected: new Error("frame gone") });

		expect(events).toEqual(["payload r1", "acquire", "release", "payload r2"]);
		expect(calls.isPending("r1")).toBe(false);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("取请求体抛错：以它 reject，不取租约、不发送、不挂监听", async () => {
		const { renderer, calls, events, call, acquireLease } = setup();
		const controller = new AbortController();
		const missing = new Error("Plugin not found: acme");

		const outcome = await call("r1", {
			signal: controller.signal,
			lease: acquireLease,
			payload: () => {
				throw missing;
			},
		});

		expect(outcome).toEqual({ rejected: missing });
		expect(events).toEqual([]);
		expect(renderer.sent).toEqual([]);
		expect(calls.isPending("r1")).toBe(false);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("租约：发出前取、结算后归还；拿不到租约时以其原因 reject，不发送", async () => {
		const { renderer, calls, events, call, acquireLease } = setup();
		const loading = new Error("Plugin host renderer is loading");

		const answered = call("r1", { lease: acquireLease });
		expect(events).toEqual(["payload r1", "acquire"]);
		calls.respond("r1", "yes");
		expect(await answered).toEqual({ resolved: "answered yes" });
		expect(events).toEqual(["payload r1", "acquire", "release", "read r1"]);

		expect(await call("r2", { lease: () => ({ ok: false, error: loading }) })).toEqual({ rejected: loading });
		expect(renderer.sent).toEqual([["call", { question: "r1", requestId: "r1" }]]);
		expect(calls.isPending("r2")).toBe(false);
	});

	it("租约作废：以作废原因 reject，撤掉登记与中断监听，迟到的回包被忽略", async () => {
		const { calls, events, call, acquireLease, invalidateLease } = setup();
		const controller = new AbortController();
		const unavailable = new Error("Plugin host renderer is unavailable");
		const result = call("r1", { signal: controller.signal, lease: acquireLease });

		invalidateLease(unavailable);
		calls.respond("r1", "yes");

		expect(await result).toEqual({ rejected: unavailable });
		expect(events).toEqual(["payload r1", "acquire", "release"]);
		expect(calls.isPending("r1")).toBe(false);
		expect(abortListeners(controller.signal)).toBe(0);
	});

	it("respondAll 按到达顺序把同一份回包交给所有等待中的调用，并清空登记", async () => {
		const { calls, events, call } = setup();
		const results = [call("r1"), call("r2"), call("r3")];

		calls.respond("r2", "yes");
		calls.respondAll("gone");
		calls.respond("r1", "late");

		expect(await Promise.all(results)).toEqual([
			{ resolved: "answered gone" },
			{ resolved: "answered yes" },
			{ resolved: "answered gone" },
		]);
		expect(events.filter((event) => event.startsWith("read"))).toEqual(["read r2", "read r1", "read r3"]);
		expect(["r1", "r2", "r3"].filter((id) => calls.isPending(id))).toEqual([]);
	});

	it("respondAll 途中某个调用读回包时又回包了后面的调用：每个调用仍只结算一次", async () => {
		const { calls, call } = setup();
		const first = call("r1", {
			read: (response) => {
				calls.respond("r2", "yes");
				return `answered ${String(response)}`;
			},
		});
		const second = call("r2");

		calls.respondAll("gone");

		expect([await first, await second]).toEqual([{ resolved: "answered gone" }, { resolved: "answered yes" }]);
	});

	it("同一 requestId 重复登记时，旧调用结算不会摘掉新调用的登记", async () => {
		const { calls, call } = setup();
		const older = new AbortController();
		const first = call("r1", { signal: older.signal });
		const second = call("r1");

		older.abort("stop");
		expect(await first).toEqual({ resolved: "aborted stop" });
		expect(calls.isPending("r1")).toBe(true);

		calls.respond("r1", "yes");
		expect(await second).toEqual({ resolved: "answered yes" });
	});
});
