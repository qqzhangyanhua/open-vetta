import type { PluginCommandApi } from "@vetta-org/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import type { GithubTask } from "../src/state";
import {
	parseGitWorktreePorcelain,
	prepareTaskWorktree,
	taskWorktreeBranch,
	worktreeDirName,
} from "../src/worktree";

function makeIssueTask(overrides?: Partial<GithubTask>): GithubTask {
	return {
		id: "issue-task-1",
		title: "Fix login timeout",
		promptText: "Fix login timeout",
		source: {
			kind: "issue",
			owner: "acme",
			repo: "app",
			issueNumber: 42,
			issueUrl: "https://github.com/acme/app/issues/42",
			issueUpdatedAt: "2026-01-01T00:00:00Z",
			issueState: "open",
		},
		status: "pending",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

function makeManualTask(overrides?: Partial<GithubTask>): GithubTask {
	return {
		id: "AbC-1234567890-extra",
		title: "Refactor parser",
		promptText: "Refactor parser",
		source: { kind: "manual", cwd: "/repo" },
		status: "pending",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

describe("github-issue-board worktree helpers", () => {
	it("derives stable Vetta-managed branch names and sanitized directory names", () => {
		expect(taskWorktreeBranch(makeIssueTask())).toBe("vetta/issue-42");
		expect(taskWorktreeBranch(makeManualTask())).toBe("vetta/task-abc-12345678");
		expect(taskWorktreeBranch(makeIssueTask({ worktreeBranch: "vetta/custom-branch" }))).toBe("vetta/custom-branch");
		expect(worktreeDirName("vetta/issue-42")).toBe("vetta-issue-42");
	});

	it("parses git worktree porcelain output including branch, bare, and prunable markers", () => {
		const raw = [
			"worktree /repo",
			"HEAD 1111111",
			"branch refs/heads/main",
			"",
			"worktree /repo/.vetta/worktrees/vetta-issue-42",
			"HEAD 2222222",
			"branch refs/heads/vetta/issue-42",
			"",
			"worktree /repo/.vetta/worktrees/stale",
			"HEAD 3333333",
			"branch refs/heads/vetta/stale",
			"prunable gitdir file points to non-existent location",
			"",
		].join("\n");

		expect(parseGitWorktreePorcelain(raw)).toEqual([
			{ path: "/repo", branch: "main", bare: false, prunable: false },
			{
				path: "/repo/.vetta/worktrees/vetta-issue-42",
				branch: "vetta/issue-42",
				bare: false,
				prunable: false,
			},
			{ path: "/repo/.vetta/worktrees/stale", branch: "vetta/stale", bare: false, prunable: true },
		]);
	});

	it("creates a new worktree under .vetta/worktrees and preserves subdirectory cwd", async () => {
		const calls: Array<{ args: string[]; cwd?: string }> = [];
		const command = {
			run: vi.fn(async (_file: string, args: string[] = [], opts?: { cwd?: string }) => {
				calls.push({ args, cwd: opts?.cwd });
				if (args[0] === "rev-parse" && args[1] === "--show-toplevel") {
					return { exitCode: 0, stdout: "/repo\n", stderr: "" };
				}
				if (args[0] === "worktree" && args[1] === "list") {
					return {
						exitCode: 0,
						stdout: "worktree /repo\nHEAD abc\nbranch refs/heads/main\n",
						stderr: "",
					};
				}
				if (args[0] === "show-ref") {
					return { exitCode: 1, stdout: "", stderr: "" };
				}
				if (args[0] === "worktree" && args[1] === "add") {
					return { exitCode: 0, stdout: "Preparing worktree", stderr: "" };
				}
				return { exitCode: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
			}),
		} as unknown as PluginCommandApi;

		const result = await prepareTaskWorktree({
			command,
			cwd: "/repo/apps/web",
			task: makeIssueTask(),
		});

		expect(result).toEqual({
			ok: true,
			worktreePath: "/repo/.vetta/worktrees/vetta-issue-42",
			sessionCwd: "/repo/.vetta/worktrees/vetta-issue-42/apps/web",
			branch: "vetta/issue-42",
			reused: false,
		});
		expect(calls.some((call) => call.args.join(" ") === "worktree add -b vetta/issue-42 /repo/.vetta/worktrees/vetta-issue-42")).toBe(
			true,
		);
	});

	it("reuses an existing non-prunable worktree for the task branch without calling worktree add", async () => {
		const gitCalls: string[][] = [];
		const run = vi.fn(async (_file: string, args: string[] = []) => {
			gitCalls.push(args);
			if (args[0] === "rev-parse") return { exitCode: 0, stdout: "/repo\n", stderr: "" };
			if (args[0] === "worktree" && args[1] === "list") {
				return {
					exitCode: 0,
					stdout: [
						"worktree /repo",
						"HEAD 111",
						"branch refs/heads/main",
						"",
						"worktree /repo/.vetta/worktrees/vetta-issue-42",
						"HEAD 222",
						"branch refs/heads/vetta/issue-42",
					].join("\n"),
					stderr: "",
				};
			}
			return { exitCode: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
		});

		const result = await prepareTaskWorktree({
			command: { run } as unknown as PluginCommandApi,
			cwd: "/repo",
			task: makeIssueTask(),
		});

		expect(result).toEqual({
			ok: true,
			worktreePath: "/repo/.vetta/worktrees/vetta-issue-42",
			sessionCwd: "/repo/.vetta/worktrees/vetta-issue-42",
			branch: "vetta/issue-42",
			reused: true,
		});
		expect(gitCalls.some((args) => args.includes("add"))).toBe(false);
	});

	it("attaches to an existing branch without -b when the ref already exists", async () => {
		const calls: string[][] = [];
		const run = vi.fn(async (_file: string, args: string[] = []) => {
			calls.push(args);
			if (args[0] === "rev-parse") return { exitCode: 0, stdout: "/repo\n", stderr: "" };
			if (args[0] === "worktree" && args[1] === "list") {
				return { exitCode: 0, stdout: "worktree /repo\nHEAD 111\nbranch refs/heads/main\n", stderr: "" };
			}
			if (args[0] === "show-ref") return { exitCode: 0, stdout: "", stderr: "" };
			if (args[0] === "worktree" && args[1] === "add") return { exitCode: 0, stdout: "", stderr: "" };
			return { exitCode: 1, stdout: "", stderr: "" };
		});

		const result = await prepareTaskWorktree({
			command: { run } as unknown as PluginCommandApi,
			cwd: "/repo",
			task: makeIssueTask(),
		});

		expect(result).toMatchObject({ ok: true, reused: false, branch: "vetta/issue-42" });
		expect(calls).toContainEqual(["worktree", "add", "/repo/.vetta/worktrees/vetta-issue-42", "vetta/issue-42"]);
	});

	it("fails cleanly with not-git or create-failed instead of silently using the main checkout", async () => {
		const notGit = await prepareTaskWorktree({
			command: {
				run: vi.fn(async () => ({ exitCode: 128, stdout: "", stderr: "fatal: not a git repository" })),
			} as unknown as PluginCommandApi,
			cwd: "/not-a-repo",
			task: makeIssueTask(),
		});
		expect(notGit).toEqual({ ok: false, error: "not-git" });

		const failedAdd = await prepareTaskWorktree({
			command: {
				run: vi.fn(async (_file: string, args: string[] = []) => {
					if (args[0] === "rev-parse") return { exitCode: 0, stdout: "/repo\n", stderr: "" };
					if (args[0] === "worktree" && args[1] === "list") {
						return { exitCode: 0, stdout: "worktree /repo\nHEAD 111\nbranch refs/heads/main\n", stderr: "" };
					}
					if (args[0] === "show-ref") return { exitCode: 1, stdout: "", stderr: "" };
					return { exitCode: 128, stdout: "", stderr: "fatal: branch already checked out" };
				}),
			} as unknown as PluginCommandApi,
			cwd: "/repo",
			task: makeIssueTask(),
		});
		expect(failedAdd).toEqual({
			ok: false,
			error: "create-failed",
			detail: "fatal: branch already checked out",
		});
	});
});
