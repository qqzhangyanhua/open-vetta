import { afterEach, describe, expect, it } from "vitest";
import {
	beginSessionOpen,
	cancelPendingSessionOpen,
	claimChatStream,
	ownsChatStream,
	releaseActiveSessionStream,
	releaseChatStream,
	teardownSessionSubscription,
} from "./active-session-stream";

/** 按关闭顺序记下被关闭的订阅。 */
function subscriptions() {
	const closed: string[] = [];
	const open = (name: string) => () => {
		closed.push(name);
	};
	return { closed, open };
}

describe("active-session-stream", () => {
	afterEach(() => releaseActiveSessionStream());

	it("被后来的打开超越后交回的订阅立即关闭，后来者的订阅成为当前订阅", () => {
		const subs = subscriptions();
		const earlier = beginSessionOpen();
		const later = beginSessionOpen();
		expect(earlier.isCurrent()).toBe(false);
		expect(later.isCurrent()).toBe(true);

		expect(later.adoptSubscription(subs.open("later"))).toBe(true);
		expect(earlier.adoptSubscription(subs.open("earlier"))).toBe(false);
		expect(subs.closed).toEqual(["earlier"]);

		teardownSessionSubscription();
		expect(subs.closed).toEqual(["earlier", "later"]);
	});

	it("当前订阅只被拆一次", () => {
		const subs = subscriptions();
		beginSessionOpen().adoptSubscription(subs.open("current"));

		teardownSessionSubscription();
		teardownSessionSubscription();

		expect(subs.closed).toEqual(["current"]);
	});

	it("作废未完成的打开时，当前订阅和消息流归属保持不变", () => {
		const subs = subscriptions();
		beginSessionOpen().adoptSubscription(subs.open("current"));
		claimChatStream("runtime-a");
		const pending = beginSessionOpen();

		cancelPendingSessionOpen();

		expect(pending.isCurrent()).toBe(false);
		expect(ownsChatStream("runtime-a")).toBe(true);
		expect(subs.closed).toEqual([]);
		teardownSessionSubscription();
		expect(subs.closed).toEqual(["current"]);
	});

	it("释放当前会话事件流：关闭当前订阅、释放消息流归属，并作废未完成的打开", () => {
		const subs = subscriptions();
		beginSessionOpen().adoptSubscription(subs.open("current"));
		claimChatStream("runtime-a");
		const pending = beginSessionOpen();

		releaseActiveSessionStream();

		expect(subs.closed).toEqual(["current"]);
		expect(ownsChatStream("runtime-a")).toBe(false);
		expect(pending.adoptSubscription(subs.open("late"))).toBe(false);
		expect(subs.closed).toEqual(["current", "late"]);
	});

	it("消息流同一时刻只归一个会话，释放后谁都不拥有", () => {
		claimChatStream("runtime-a");
		claimChatStream("runtime-b");
		expect(ownsChatStream("runtime-a")).toBe(false);
		expect(ownsChatStream("runtime-b")).toBe(true);

		releaseChatStream();

		expect(ownsChatStream("runtime-b")).toBe(false);
	});
});
