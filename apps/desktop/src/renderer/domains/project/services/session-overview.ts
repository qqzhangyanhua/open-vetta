import {
	resolveSessionStatus,
	SESSION_STATUS_PRIORITY,
	type SessionActivity,
	type SessionActivityStatus,
} from "@shared/store/session-activity-atoms";
import type { DesktopSessionSearchResult } from "@/shared/session-search";

export interface SessionOverviewEntry {
	readonly result: DesktopSessionSearchResult;
	readonly status: SessionActivityStatus;
}

/** 同一来源（项目、批量任务、对话、Claw）下的进行中会话。 */
export interface SessionOverviewGroup {
	/** 同一目录可能既是项目又是批量任务的来源，所以带上来源类型。 */
	readonly key: string;
	readonly sourceKind: DesktopSessionSearchResult["sourceKind"];
	readonly sourceCwd: string;
	readonly sourceName?: string;
	readonly entries: readonly SessionOverviewEntry[];
}

export interface SessionOverviewCounts {
	/** 激活 = 在干 + 等你处理 + 跑完还没看。 */
	readonly active: number;
	readonly running: number;
	readonly waiting: number;
	readonly unread: number;
}

export interface SessionOverview {
	readonly counts: SessionOverviewCounts;
	readonly groups: readonly SessionOverviewGroup[];
}

/**
 * 进行中的会话路径：等回答、在干、跑完还没看，与 ⌘T「进行中」分组同一份集合。
 * 排好序，调用方可以拼成稳定的依赖键。
 */
export function activeSessionPaths(activity: SessionActivity): string[] {
	const paths = new Set<string>(activity.runningPaths);
	for (const path of activity.attentionPaths) paths.add(path);
	for (const [path, count] of activity.waitingPaths) if (count > 0) paths.add(path);
	return [...paths].sort();
}

/**
 * 把进行中的会话按来源分组。组内和组间都是等你处理的在前、再按最近活动排；
 * 计数只算查到元数据的会话，和列表里看到的一致。
 */
export function buildSessionOverview(
	paths: readonly string[],
	results: ReadonlyMap<string, DesktopSessionSearchResult>,
	activity: SessionActivity,
): SessionOverview {
	const entries: SessionOverviewEntry[] = [];
	for (const path of paths) {
		const result = results.get(path);
		const status = resolveSessionStatus(path, activity);
		if (result && status) entries.push({ result, status });
	}
	entries.sort(
		(a, b) =>
			SESSION_STATUS_PRIORITY[a.status] - SESSION_STATUS_PRIORITY[b.status] ||
			b.result.session.modifiedAt - a.result.session.modifiedAt,
	);

	const groups = new Map<string, SessionOverviewGroup & { entries: SessionOverviewEntry[] }>();
	const counts = { active: entries.length, running: 0, waiting: 0, unread: 0 };
	for (const entry of entries) {
		counts[entry.status] += 1;
		const { sourceKind, sourceCwd, sourceName } = entry.result;
		const key = `${sourceKind}:${sourceCwd}`;
		const group = groups.get(key);
		if (group) group.entries.push(entry);
		else groups.set(key, { key, sourceKind, sourceCwd, sourceName, entries: [entry] });
	}
	return { counts, groups: [...groups.values()] };
}
