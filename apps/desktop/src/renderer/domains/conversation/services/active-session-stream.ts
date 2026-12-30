/**
 * 当前会话的事件流：同一时刻只订阅一个会话，消息流只收这个会话的事件，
 * 被后来者超越或被作废的 openSession 既不留下订阅，也不写回迟到的结果。
 *
 * 状态放在模块级，以扛住 React StrictMode 的重复执行；调用方只能通过下面这些意图操作改它。
 */

let currentUnsubscribe: (() => void) | null = null;

// 谁「拥有」全局唯一的聊天消息流（chatMessagesAtom）。
// 必须是模块级：生产路径只在 RootLayout 挂一份 useSessionManager，但打开过程中
// 仍可能有旧订阅尾事件；每份实例的 activeSessionRef 只记得「它自己最后打开的会话」，
// 代表不了用户当前看到的会话。
// openSession 一进入就释放归属，直到新会话真正接管；这段窗口里上一个会话仍在飞的事件
// （订阅拆除前的路由切换、已排期的 delta flush）就不会写进新会话的消息流。
let streamOwner: string | null = null;

// 打开令牌：openSession 是一段串行 await，期间用户可能再次切换 session，
// 第二个 openSession 会在第一个尚未登记订阅时就完成自己的 teardown
// （teardown 时还没有当前订阅，什么都拆不掉），然后两个 attach 都成功 →
// 后者覆盖前者，前者的 IPC 监听器永远泄漏。每次进入 openSession 用 beginSessionOpen()
// 拿到自己的令牌，attach 完成后经 adoptSubscription 再校验一次，被超越就立刻退掉自己建的订阅。
let latestOpen = 0;

/** 一次 openSession；每个异步边界都用它做 newest-wins 校验。 */
export interface SessionOpenAttempt {
	/** 这次打开开始后，既没有新的打开开始，也没有被作废。 */
	isCurrent(): boolean;
	/** 把这次打开建好的订阅登记为当前订阅；已被超越时立即退订并返回 false。 */
	adoptSubscription(unsubscribe: () => void): boolean;
}

/** 开始一次打开，同时作废之前所有尚未完成的打开。 */
export function beginSessionOpen(): SessionOpenAttempt {
	const token = ++latestOpen;
	const isCurrent = (): boolean => token === latestOpen;
	return {
		isCurrent,
		adoptSubscription(unsubscribe) {
			if (!isCurrent()) {
				unsubscribe();
				return false;
			}
			currentUnsubscribe = unsubscribe;
			return true;
		},
	};
}

/** 作废尚未完成的打开（例如切换空间）；当前订阅和消息流归属保持不变。 */
export function cancelPendingSessionOpen(): void {
	latestOpen += 1;
}

/** 拆掉当前会话的订阅。 */
export function teardownSessionSubscription(): void {
	currentUnsubscribe?.();
	currentUnsubscribe = null;
}

/** 消息流从此只收这个 Runtime 的事件。 */
export function claimChatStream(runtimeId: string): void {
	streamOwner = runtimeId;
}

/** 消息流暂不归任何会话：新会话接管之前，谁的事件都不写入。 */
export function releaseChatStream(): void {
	streamOwner = null;
}

export function ownsChatStream(runtimeId: string): boolean {
	return streamOwner === runtimeId;
}

/**
 * 离开会话视图（例如进入新会话页）时释放当前会话的事件流：拆掉旧订阅、
 * 释放消息流归属，并作废尚未完成的 openSession。否则旧会话之后到达的事件
 * 或迟到的水合结果会把旧会话的上下文用量等状态写回新页面。
 */
export function releaseActiveSessionStream(): void {
	teardownSessionSubscription();
	releaseChatStream();
	cancelPendingSessionOpen();
}
