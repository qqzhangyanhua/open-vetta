// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
	groupSessionsByWorktree,
	hasWorktreeSessions,
	type WorktreeGroupableSessionItem,
} from "./worktree-session-groups";

interface FakeItem extends WorktreeGroupableSessionItem {
	readonly id: string;
}

const PROJECT_CWD = "/work/open-vetta";
const WT_PERF = "/work/open-vetta/.vetta/worktrees/perf-pack";
const WT_FEAT = "/home/.vetta/worktrees/open-vetta/feat-multi";

function item(
	id: string,
	cwd: string,
	overrides?: Partial<Pick<FakeItem, "active" | "running" | "waiting">>,
): FakeItem {
	return {
		id,
		active: overrides?.active ?? false,
		running: overrides?.running ?? false,
		waiting: overrides?.waiting ?? false,
		session: { kind: "conversation", cwd },
	};
}

describe("groupSessionsByWorktree", () => {
	it("returns null when all sessions run in the project directory (no extra hierarchy for normal projects)", () => {
		const items = [item("s1", PROJECT_CWD), item("s2", `${PROJECT_CWD}/apps/desktop`)];
		expect(hasWorktreeSessions(items, PROJECT_CWD)).toBe(false);
		expect(
			groupSessionsByWorktree(items, {
				projectCwd: PROJECT_CWD,
				mainBranch: "main",
				mainFallbackLabel: "Main",
			}),
		).toBeNull();
	});

	it("groups main and worktree sessions with branch labels, keeps main first, and preserves active order", () => {
		const items = [
			item("wt-feat-1", WT_FEAT, { running: true }),
			item("main-1", PROJECT_CWD, { active: true }),
			item("wt-perf-1", WT_PERF, { waiting: true }),
			item("wt-feat-2", WT_FEAT),
			item("main-2", PROJECT_CWD),
		];
		const branches = new Map<string, string>([
			[WT_FEAT, "feat/multi-agent"],
			[WT_PERF, "perf/desktop-pack-size"],
		]);

		const buckets = groupSessionsByWorktree(items, {
			projectCwd: PROJECT_CWD,
			mainBranch: "main",
			worktreeBranches: branches,
			mainFallbackLabel: "Main",
		});

		expect(buckets).toHaveLength(3);
		expect(
			buckets?.map((bucket) => ({
				key: bucket.key,
				isMain: bucket.isMain,
				label: bucket.label,
				ids: bucket.items.map((entry) => entry.id),
				hasRunning: bucket.hasRunning,
				hasWaiting: bucket.hasWaiting,
				hasActive: bucket.hasActive,
			})),
		).toEqual([
			{
				key: PROJECT_CWD,
				isMain: true,
				label: "main",
				ids: ["main-1", "main-2"],
				hasRunning: false,
				hasWaiting: false,
				hasActive: true,
			},
			{
				key: WT_FEAT,
				isMain: false,
				label: "feat/multi-agent",
				ids: ["wt-feat-1", "wt-feat-2"],
				hasRunning: true,
				hasWaiting: false,
				hasActive: false,
			},
			{
				key: WT_PERF,
				isMain: false,
				label: "perf/desktop-pack-size",
				ids: ["wt-perf-1"],
				hasRunning: false,
				hasWaiting: true,
				hasActive: false,
			},
		]);
	});

	it("omits main group when every session runs in a worktree and falls back to directory basename without branch metadata", () => {
		const items = [item("wt-1", WT_PERF)];
		const buckets = groupSessionsByWorktree(items, {
			projectCwd: PROJECT_CWD,
			mainBranch: null,
			mainFallbackLabel: "主目录",
		});

		expect(buckets).toHaveLength(1);
		expect(buckets?.[0]).toMatchObject({
			key: WT_PERF,
			isMain: false,
			label: "perf-pack",
		});
	});
});
