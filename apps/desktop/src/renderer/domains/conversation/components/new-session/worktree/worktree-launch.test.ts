import type { DesktopWorktreesApi } from "@preload/api-types/worktrees";
import { describe, expect, it, vi } from "vitest";
import type { WorktreeSetupPlan } from "@/shared/worktrees-ipc";
import { prepareWorktreeForSend, type WorktreeApproveDetails, type WorktreeLaunchUi } from "./worktree-launch";

const WORKTREE = "/home/.vetta/worktrees/repo/vetta-abc";

function fakeApi(plan: WorktreeSetupPlan | null, exitCodes: number[] = [], options: { reused?: boolean } = {}) {
	const calls: string[] = [];
	const api = {
		create: vi.fn(async (input: { branch?: string }) => {
			calls.push(`create:${input.branch ?? "(ai)"}`);
			return { worktreePath: WORKTREE, sessionCwd: WORKTREE, branch: input.branch ?? "vetta/abc" };
		}),
		createFromPullRequest: vi.fn(async (_cwd: string, number: number) => {
			calls.push(`pr:${number}`);
			return { worktreePath: WORKTREE, sessionCwd: WORKTREE, branch: "feature-x", reused: options.reused === true };
		}),
		readSetup: vi.fn(async () => plan),
		copySetupFiles: vi.fn(async () => {
			calls.push("copy");
			return [];
		}),
		approveSetup: vi.fn(async () => {
			calls.push("approve");
		}),
		runSetupCommand: vi.fn(async (_path: string, index: number) => {
			calls.push(`run:${index}`);
			return { exitCode: exitCodes[index] ?? 0, output: `output ${index}` };
		}),
		remove: vi.fn(async (_path: string, removeOptions?: { skipArchive?: boolean }) => {
			calls.push(removeOptions?.skipArchive ? "remove:skipArchive" : "remove");
			return { branchDeleted: true, snapshot: false };
		}),
	} as unknown as DesktopWorktreesApi;
	return { api, calls };
}

function fakeUi(answers: { approve?: boolean; continueAfterFailure?: boolean } = {}) {
	const progress: unknown[] = [];
	const asked: {
		approve: (readonly string[])[];
		approveDetails: (WorktreeApproveDetails | undefined)[];
		failures: unknown[];
		errors: string[];
	} = {
		approve: [],
		approveDetails: [],
		failures: [],
		errors: [],
	};
	const ui: WorktreeLaunchUi = {
		progress: (step) => progress.push(step),
		approveSetup: async (commands, details) => {
			asked.approve.push(commands);
			asked.approveDetails.push(details);
			return answers.approve ?? true;
		},
		continueAfterFailure: async (failure) => {
			asked.failures.push(failure);
			return answers.continueAfterFailure ?? false;
		},
		reportError: (error) => asked.errors.push(error instanceof Error ? error.message : String(error)),
	};
	return { ui, progress, asked };
}

const plan = (approved: boolean, setup = ["bun install", "bun run build"]): WorktreeSetupPlan => ({
	copy: [".env"],
	setup,
	hash: "h1",
	approved,
});

describe("preparing a worktree before the first message", () => {
	it("leaves the project directory and an existing worktree as they are", async () => {
		const { api, calls } = fakeApi(null);
		const { ui } = fakeUi();
		expect(await prepareWorktreeForSend(api, "/repo", { kind: "project" }, ui)).toBeUndefined();
		expect(
			await prepareWorktreeForSend(api, "/repo", { kind: "existing", path: "/elsewhere", branch: "x" }, ui),
		).toEqual({ path: "/elsewhere", branch: "x" });
		expect(calls).toEqual([]);
	});

	it("creates, copies and runs approved setup commands in order, showing which one runs", async () => {
		const { api, calls } = fakeApi(plan(true));
		const { ui, progress, asked } = fakeUi();

		const result = await prepareWorktreeForSend(
			api,
			"/repo",
			{ kind: "new", branch: "vetta/abc", startPoint: "main" },
			ui,
		);

		expect(result).toEqual({ path: WORKTREE, branch: "vetta/abc" });
		expect(calls).toEqual(["create:vetta/abc", "copy", "run:0", "run:1"]);
		expect(asked.approve).toEqual([]);
		expect(progress).toEqual([
			{ step: "create" },
			{ step: "setup", index: 0, total: 2, command: "bun install" },
			{ step: "setup", index: 1, total: 2, command: "bun run build" },
			null,
		]);
	});

	it("asks before running commands it has not seen, and skips them when declined", async () => {
		const approved = fakeApi(plan(false));
		const yes = fakeUi({ approve: true });
		await prepareWorktreeForSend(approved.api, "/repo", { kind: "new", branch: "b", startPoint: "main" }, yes.ui);
		expect(yes.asked.approve).toEqual([["bun install", "bun run build"]]);
		expect(approved.calls).toEqual(["create:b", "copy", "approve", "run:0", "run:1"]);

		const declined = fakeApi(plan(false));
		const no = fakeUi({ approve: false });
		const result = await prepareWorktreeForSend(
			declined.api,
			"/repo",
			{ kind: "new", branch: "b", startPoint: "main" },
			no.ui,
		);
		expect(result).toEqual({ path: WORKTREE, branch: "b" });
		expect(declined.calls).toEqual(["create:b", "copy"]);
	});

	it("stops at a failing command, and removes the worktree when the user cancels", async () => {
		const { api, calls } = fakeApi(plan(true), [0, 2]);
		const { ui, asked } = fakeUi({ continueAfterFailure: false });

		const result = await prepareWorktreeForSend(api, "/repo", { kind: "new", branch: "b", startPoint: "main" }, ui);

		expect(result).toBeNull();
		expect(asked.failures).toEqual([{ command: "bun run build", exitCode: 2, output: "output 1" }]);
		expect(calls).toEqual(["create:b", "copy", "run:0", "run:1", "remove"]);
	});

	it("starts anyway after a failing command when the user says so", async () => {
		const { api, calls } = fakeApi(plan(true, ["false", "never"]), [1]);
		const { ui } = fakeUi({ continueAfterFailure: true });

		const result = await prepareWorktreeForSend(api, "/repo", { kind: "new", branch: "b", startPoint: "main" }, ui);

		expect(result).toEqual({ path: WORKTREE, branch: "b" });
		expect(calls).toEqual(["create:b", "copy", "run:0"]);
	});

	it("leaves the branch name to AI when none was given", async () => {
		const { api, calls } = fakeApi(null);
		const { ui } = fakeUi();

		const result = await prepareWorktreeForSend(api, "/repo", { kind: "new", branch: null, startPoint: "main" }, ui);

		expect(calls).toEqual(["create:(ai)"]);
		expect(result).toEqual({ path: WORKTREE, branch: "vetta/abc" });
	});

	it("checks a pull request out and sets it up, but reuses one checked out before as it is", async () => {
		const fresh = fakeApi(plan(true, ["bun install"]));
		const result = await prepareWorktreeForSend(
			fresh.api,
			"/repo",
			{ kind: "pr", number: 7, title: "Add X", branch: "feature-x" },
			fakeUi().ui,
		);
		expect(result).toEqual({ path: WORKTREE, branch: "feature-x" });
		expect(fresh.calls).toEqual(["pr:7", "copy", "run:0"]);

		const again = fakeApi(plan(true, ["bun install"]), [], { reused: true });
		await prepareWorktreeForSend(
			again.api,
			"/repo",
			{ kind: "pr", number: 7, title: null, branch: null },
			fakeUi().ui,
		);
		expect(again.calls).toEqual(["pr:7"]);
	});

	it("reports a git error and gives up the send", async () => {
		const { api } = fakeApi(null);
		vi.mocked(api.create).mockRejectedValueOnce(new Error("a branch named 'b' already exists"));
		const { ui, progress, asked } = fakeUi();

		expect(
			await prepareWorktreeForSend(api, "/repo", { kind: "new", branch: "b", startPoint: "main" }, ui),
		).toBeNull();
		expect(asked.errors).toEqual(["a branch named 'b' already exists"]);
		expect(progress.at(-1)).toBeNull();
	});

	it("includes archive commands and config source in the approval prompt, including archive-only plans", async () => {
		const withBoth = fakeApi({
			copy: [".env"],
			setup: ["docker compose up -d"],
			archive: ["docker compose down"],
			source: "orca.yaml",
			hash: "h-both",
			approved: false,
		});
		const uiBoth = fakeUi({ approve: true });
		await prepareWorktreeForSend(withBoth.api, "/repo", { kind: "new", branch: "b", startPoint: "main" }, uiBoth.ui);
		expect(uiBoth.asked.approve).toEqual([["docker compose up -d"]]);
		expect(uiBoth.asked.approveDetails).toEqual([{ archive: ["docker compose down"], source: "orca.yaml" }]);
		expect(withBoth.calls).toEqual(["create:b", "copy", "approve", "run:0"]);

		const archiveOnly = fakeApi({
			copy: [],
			setup: [],
			archive: ["docker compose down"],
			source: ".vetta/worktrees.json",
			hash: "h-archive",
			approved: false,
		});
		const uiArchive = fakeUi({ approve: true });
		await prepareWorktreeForSend(
			archiveOnly.api,
			"/repo",
			{ kind: "new", branch: "b", startPoint: "main" },
			uiArchive.ui,
		);
		expect(uiArchive.asked.approve).toEqual([[]]);
		expect(uiArchive.asked.approveDetails).toEqual([
			{ archive: ["docker compose down"], source: ".vetta/worktrees.json" },
		]);
		expect(archiveOnly.calls).toEqual(["create:b", "approve"]);
	});

	it("retries removal with skipArchive when tearing down an aborted worktree hits an archive failure", async () => {
		const { api, calls } = fakeApi(plan(true, ["false"]), [1]);
		vi.mocked(api.remove).mockImplementationOnce(async () => {
			calls.push("remove:failed");
			throw new Error("archive failed");
		});
		const { ui } = fakeUi({ continueAfterFailure: false });

		const result = await prepareWorktreeForSend(api, "/repo", { kind: "new", branch: "b", startPoint: "main" }, ui);

		expect(result).toBeNull();
		expect(calls).toEqual(["create:b", "copy", "run:0", "remove:failed", "remove:skipArchive"]);
	});
});
