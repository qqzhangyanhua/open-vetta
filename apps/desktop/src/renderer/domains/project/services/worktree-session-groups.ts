import { pathBasename } from "@shared/lib/utils";
import { isWorktreeRunCwd } from "@shared/store/project-atoms";

export interface WorktreeGroupableSessionItem {
	readonly active: boolean;
	readonly running: boolean;
	readonly waiting: boolean;
	readonly session: {
		readonly kind: string;
		readonly cwd?: string;
	};
}

export interface WorktreeSessionBucket<T extends WorktreeGroupableSessionItem> {
	/** 唯一键：主目录为 `projectCwd`，worktree 为会话运行的 worktree 路径。 */
	readonly key: string;
	readonly cwd: string;
	readonly isMain: boolean;
	readonly label: string;
	readonly items: readonly T[];
	readonly hasRunning: boolean;
	readonly hasWaiting: boolean;
	readonly hasActive: boolean;
}

export interface GroupSessionsByWorktreeOptions {
	readonly projectCwd: string;
	readonly mainBranch?: string | null;
	readonly worktreeBranches?: ReadonlyMap<string, string>;
	readonly mainFallbackLabel: string;
}

function worktreeCwdOf(item: WorktreeGroupableSessionItem, projectCwd: string): string | null {
	const cwd = item.session.kind === "conversation" ? item.session.cwd : undefined;
	if (!cwd || !isWorktreeRunCwd(cwd, projectCwd)) return null;
	return cwd;
}

/** 当前会话列表里是否至少有一条运行在独立 git worktree 目录中。 */
export function hasWorktreeSessions(items: readonly WorktreeGroupableSessionItem[], projectCwd: string): boolean {
	if (!projectCwd) return false;
	return items.some((item) => worktreeCwdOf(item, projectCwd) !== null);
}

/**
 * 将项目下的会话按「主目录 + 各 worktree 目录」聚合成子分组：
 * - 若不存在任何 worktree 会话，返回 `null`，保持原有单层扁平列表，不给普通项目增加多余层级；
 * - 主目录有会话时固定排首位，其余 worktree 按输入会话顺序（即最近活跃/置顶优先）依次排列；
 * - 分支名优先取 `worktreeBranches` / `mainBranch`，拿不到时安全退回目录名或主目录文案。
 */
export function groupSessionsByWorktree<T extends WorktreeGroupableSessionItem>(
	items: readonly T[],
	options: GroupSessionsByWorktreeOptions,
): WorktreeSessionBucket<T>[] | null {
	const { projectCwd, mainBranch, worktreeBranches, mainFallbackLabel } = options;
	if (!hasWorktreeSessions(items, projectCwd)) return null;

	const mainItems: T[] = [];
	const worktreeMap = new Map<string, T[]>();

	for (const item of items) {
		const wtCwd = worktreeCwdOf(item, projectCwd);
		if (!wtCwd) {
			mainItems.push(item);
			continue;
		}
		const bucket = worktreeMap.get(wtCwd);
		if (bucket) bucket.push(item);
		else worktreeMap.set(wtCwd, [item]);
	}

	const toBucket = (
		cwd: string,
		isMain: boolean,
		label: string,
		bucketItems: readonly T[],
	): WorktreeSessionBucket<T> => ({
		key: cwd,
		cwd,
		isMain,
		label,
		items: bucketItems,
		hasRunning: bucketItems.some((item) => item.running),
		hasWaiting: bucketItems.some((item) => item.waiting),
		hasActive: bucketItems.some((item) => item.active),
	});

	const result: WorktreeSessionBucket<T>[] = [];
	if (mainItems.length > 0) {
		const label = mainBranch?.trim() || mainFallbackLabel;
		result.push(toBucket(projectCwd, true, label, mainItems));
	}

	for (const [wtCwd, bucketItems] of worktreeMap) {
		const label = worktreeBranches?.get(wtCwd)?.trim() || pathBasename(wtCwd);
		result.push(toBucket(wtCwd, false, label, bucketItems));
	}

	return result;
}
