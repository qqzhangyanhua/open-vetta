import { atom } from "jotai";
import { selectAtom } from "jotai/utils";
import {
	type ProgramStatusFacet,
	programStatusFacetsEqual,
	selectHigherPriorityProgramStatusFacet,
} from "@/shared/program-status";
import { attentionSessionPathsAtom } from "./attention-sessions-atoms";
import { pendingInteractionPathsAtom } from "./pending-interactions-atoms";
import { sessionsMapAtom } from "./project-atoms";
import {
	busySessionPathsAtom,
	externalInvocationProgramStatusesAtom,
	externalInvocationRunningSessionIdsAtom,
} from "./running-sessions-atoms";

/** 「进行中」会话的状态。一条会话同一时刻只取一种，见 `resolveSessionStatus`。 */
export type SessionActivityStatus = "running" | "waiting" | "unread";

export interface SessionActivity {
	/** 在干：会话自己的回合、工蜂或外部智能体调用还在跑。 */
	readonly runningPaths: ReadonlySet<string>;
	/** sessionPath → 剩余待处理请求数（含内置交互与外部智能体 OSC 7501 阻塞态）。 */
	readonly waitingPaths: ReadonlyMap<string, number>;
	/** 需要用户回来看的会话（主进程与 Dock 角标同一份）；不在跑也不在等的即「跑完未看」。 */
	readonly attentionPaths: ReadonlySet<string>;
	/** 外部智能体通过 OSC 7501 上报的实时状态（按 sessionPath 索引），供各列表展示精确原因与短语。 */
	readonly programStatuses?: ReadonlyMap<string, ProgramStatusFacet>;
}

const NO_PATHS: ReadonlySet<string> = new Set<string>();
const NO_PROGRAM_STATUSES: ReadonlyMap<string, ProgramStatusFacet> = new Map<string, ProgramStatusFacet>();

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) return false;
	for (const path of a) if (!b.has(path)) return false;
	return true;
}

function sameProgramStatuses(
	a: ReadonlyMap<string, ProgramStatusFacet>,
	b: ReadonlyMap<string, ProgramStatusFacet>,
): boolean {
	if (a.size !== b.size) return false;
	for (const [path, facet] of a) {
		if (!programStatusFacetsEqual(facet, b.get(path))) return false;
	}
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
 * 外部智能体按 sessionPath 索引的实时 OSC 7501 状态。
 * 没有上报时直接返回空 Map，不订阅会话列表变化；值相等时复用旧引用。
 */
const externalInvocationProgramStatusesByPathAtom = selectAtom(
	atom<ReadonlyMap<string, ProgramStatusFacet>>((get) => {
		const bySessionId = get(externalInvocationProgramStatusesAtom);
		if (bySessionId.size === 0) return NO_PROGRAM_STATUSES;
		const byPath = new Map<string, ProgramStatusFacet>();
		for (const sessions of get(sessionsMapAtom).values()) {
			for (const session of sessions) {
				const facet = bySessionId.get(session.id);
				if (!facet) continue;
				byPath.set(session.path, selectHigherPriorityProgramStatusFacet(byPath.get(session.path), facet));
			}
		}
		return byPath;
	}),
	(map) => map,
	sameProgramStatuses,
);

/**
 * 「进行中」的唯一数据源：⌘T 面板、侧栏上它的角标、会话总览都读这一份，
 * 三处的会话集合与计数才对得上。
 */
export const sessionActivityAtom = atom<SessionActivity>((get) => {
	const busy = get(busySessionPathsAtom);
	const external = get(externalInvocationRunningPathsAtom);
	const pending = get(pendingInteractionPathsAtom);
	const programStatuses = get(externalInvocationProgramStatusesByPathAtom);

	let waitingPaths: ReadonlyMap<string, number> = pending;
	if (programStatuses.size > 0) {
		let merged: Map<string, number> | null = null;
		for (const [path, facet] of programStatuses) {
			if (facet.state !== "blocked") continue;
			merged ??= new Map(pending);
			merged.set(path, (merged.get(path) ?? 0) + 1);
		}
		if (merged) waitingPaths = merged;
	}

	return {
		runningPaths: external.size === 0 ? busy : new Set([...busy, ...external]),
		waitingPaths,
		attentionPaths: get(attentionSessionPathsAtom),
		...(programStatuses.size > 0 ? { programStatuses } : {}),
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
