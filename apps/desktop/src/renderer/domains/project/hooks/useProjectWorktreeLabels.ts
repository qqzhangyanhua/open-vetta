import { useEffect, useState } from "react";

export interface ProjectWorktreeLabels {
	readonly mainBranch: string | null;
	readonly worktreeBranches: ReadonlyMap<string, string>;
}

const EMPTY_LABELS: ProjectWorktreeLabels = {
	mainBranch: null,
	worktreeBranches: new Map(),
};

/**
 * 按需拉取项目的当前主分支与各 worktree 分支名（仅在项目已展开且确实包含 worktree 会话时触发），
 * 避免为没有 worktree 的普通项目发起额外 IPC。
 */
export function useProjectWorktreeLabels(projectCwd: string, enabled: boolean): ProjectWorktreeLabels {
	const [labels, setLabels] = useState<ProjectWorktreeLabels>(EMPTY_LABELS);

	useEffect(() => {
		if (!enabled || !projectCwd) {
			setLabels(EMPTY_LABELS);
			return;
		}
		const api = window.vetta?.worktrees;
		if (!api || typeof api.describeProject !== "function") {
			setLabels(EMPTY_LABELS);
			return;
		}

		let cancelled = false;
		const load = async (): Promise<void> => {
			try {
				const described = await api.describeProject(projectCwd);
				if (cancelled) return;
				if (!described) {
					setLabels(EMPTY_LABELS);
					return;
				}
				const branches = new Map<string, string>();
				for (const option of described.worktrees) {
					if (!option.branch) continue;
					branches.set(option.sessionCwd, option.branch);
					branches.set(option.path, option.branch);
				}
				setLabels({
					mainBranch: described.currentBranch,
					worktreeBranches: branches,
				});
			} catch {
				if (!cancelled) setLabels(EMPTY_LABELS);
			}
		};

		void load();
		const unsubscribe = typeof api.onChanged === "function" ? api.onChanged(() => void load()) : undefined;
		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	}, [enabled, projectCwd]);

	return labels;
}
