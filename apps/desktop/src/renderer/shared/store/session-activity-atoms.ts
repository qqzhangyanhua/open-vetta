import { atom } from "jotai";
import { attentionSessionPathsAtom } from "./attention-sessions-atoms";
import { pendingInteractionPathsAtom } from "./pending-interactions-atoms";
import { busySessionPathsAtom } from "./running-sessions-atoms";

/** 「进行中」会话的状态。一条会话同一时刻只取一种，见 `resolveSessionStatus`。 */
export type SessionActivityStatus = "running" | "waiting" | "unread";

export interface SessionActivity {
	readonly runningPaths: ReadonlySet<string>;
	/** sessionPath → 剩余待处理请求数。 */
	readonly waitingPaths: ReadonlyMap<string, number>;
	/** 需要用户回来看的会话（主进程与 Dock 角标同一份）；不在跑也不在等的即「跑完未看」。 */
	readonly attentionPaths: ReadonlySet<string>;
}

/**
 * 「进行中」的唯一数据源：⌘T 面板、侧栏上它的角标、会话总览都读这一份，
 * 三处的会话集合与计数才对得上。
 */
export const sessionActivityAtom = atom<SessionActivity>((get) => ({
	runningPaths: get(busySessionPathsAtom),
	waitingPaths: get(pendingInteractionPathsAtom),
	attentionPaths: get(attentionSessionPathsAtom),
}));

/**
 * 等用户回答比在跑更需要人：排在前面，两者同时成立时也按「等回答」显示。
 * 跑完还没看的排在最后：它不急，但不能一停止就从「进行中」里消失，逼用户再去搜。
 */
export const SESSION_STATUS_PRIORITY: Readonly<Record<SessionActivityStatus, number>> = {
	waiting: 0,
	running: 1,
	unread: 2,
};

export function resolveSessionStatus(path: string, activity: SessionActivity): SessionActivityStatus | undefined {
	if ((activity.waitingPaths.get(path) ?? 0) > 0) return "waiting";
	if (activity.runningPaths.has(path)) return "running";
	if (activity.attentionPaths.has(path)) return "unread";
	return undefined;
}
