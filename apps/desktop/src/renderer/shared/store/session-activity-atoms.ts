import { atom } from "jotai";
import { selectAtom } from "jotai/utils";
import { attentionSessionPathsAtom } from "./attention-sessions-atoms";
import { pendingInteractionPathsAtom } from "./pending-interactions-atoms";
import { sessionsMapAtom } from "./project-atoms";
import { busySessionPathsAtom, externalInvocationRunningSessionIdsAtom } from "./running-sessions-atoms";

/** 「进行中」会话的状态。一条会话同一时刻只取一种，见 `resolveSessionStatus`。 */
export type SessionActivityStatus = "running" | "waiting" | "unread";

export interface SessionActivity {
	/** 在干：会话自己的回合、工蜂或外部智能体调用还在跑。 */
	readonly runningPaths: ReadonlySet<string>;
	/** sessionPath → 剩余待处理请求数。 */
	readonly waitingPaths: ReadonlyMap<string, number>;
	/** 需要用户回来看的会话（主进程与 Dock 角标同一份）；不在跑也不在等的即「跑完未看」。 */
	readonly attentionPaths: ReadonlySet<string>;
}

const NO_PATHS: ReadonlySet<string> = new Set<string>();

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) return false;
	for (const path of a) if (!b.has(path)) return false;
	return true;
}

/**
 * 外部智能体还在跑的会话路径。运行状态按会话 id 推送，这里按侧栏已加载的会话换算成路径，
 * 与侧栏行上的运行标记同一口径。没有外部调用在跑时不读会话列表，列表变化也就不会触发重算；
 * 成员不变时沿用上一份集合，下游不会因为列表里别的会话改了标题而重渲染。
 */
const externalInvocationRunningPathsAtom = selectAtom(
	atom<ReadonlySet<string>>((get) => {
		const ids = get(externalInvocationRunningSessionIdsAtom);
		if (ids.size === 0) return NO_PATHS;
		const paths = new Set<string>();
		for (const sessions of get(sessionsMapAtom).values()) {
			for (const session of sessions) if (ids.has(session.id)) paths.add(session.path);
		}
		return paths;
	}),
	(paths) => paths,
	sameMembers,
);

/**
 * 「进行中」的唯一数据源：⌘T 面板、侧栏上它的角标、会话总览都读这一份，
 * 三处的会话集合与计数才对得上。
 */
export const sessionActivityAtom = atom<SessionActivity>((get) => {
	const busy = get(busySessionPathsAtom);
	const external = get(externalInvocationRunningPathsAtom);
	return {
		runningPaths: external.size === 0 ? busy : new Set([...busy, ...external]),
		waitingPaths: get(pendingInteractionPathsAtom),
		attentionPaths: get(attentionSessionPathsAtom),
	};
});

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
