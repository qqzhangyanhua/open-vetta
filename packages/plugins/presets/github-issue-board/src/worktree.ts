import type { PluginCommandApi } from "@vetta-org/plugin-sdk";
import type { GithubTask } from "./state";
import { normalizeLocalPath } from "./workspace";

/** Matches Desktop's `NESTED_WORKTREES_DIR` so worktrees share project memory and UI tooling. */
export const WORKTREE_DIR_SEGMENT = ".vetta/worktrees";
export const WORKTREE_BRANCH_PREFIX = "vetta/";

export interface GitWorktreeEntry {
	path: string;
	branch: string | null;
	bare: boolean;
	prunable: boolean;
}

export type PrepareTaskWorktreeResult =
	| {
			ok: true;
			worktreePath: string;
			sessionCwd: string;
			branch: string;
			reused: boolean;
	  }
	| {
			ok: false;
			error: "not-git" | "create-failed";
			detail?: string;
	  };

function sanitizeSegment(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/[<>:"|?*\s]+/g, "-")
		.replace(/[^a-z0-9._/-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^[-./]+|[-./]+$/g, "");
}

export function taskWorktreeBranch(task: GithubTask): string {
	const existing = task.worktreeBranch?.trim();
	if (existing) return existing;
	if (task.source.kind === "issue") {
		return `${WORKTREE_BRANCH_PREFIX}issue-${task.source.issueNumber}`;
	}
	const slug = sanitizeSegment(task.id).replace(/\//g, "-").slice(0, 12) || "run";
	return `${WORKTREE_BRANCH_PREFIX}task-${slug}`;
}

export function worktreeDirName(branch: string): string {
	const cleaned = branch
		.replace(/[/\\]+/g, "-")
		.replace(/[<>:"|?*\s]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "");
	return cleaned || "worktree";
}

export function parseGitWorktreePorcelain(raw: string): GitWorktreeEntry[] {
	const entries: GitWorktreeEntry[] = [];
	let current: GitWorktreeEntry | null = null;
	for (const line of raw.split(/\r?\n/)) {
		if (line.startsWith("worktree ")) {
			current = {
				path: line.slice("worktree ".length).trim(),
				branch: null,
				bare: false,
				prunable: false,
			};
			entries.push(current);
			continue;
		}
		if (!current) continue;
		if (line.startsWith("branch ")) {
			current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
		} else if (line === "bare") {
			current.bare = true;
		} else if (line === "prunable" || line.startsWith("prunable ")) {
			current.prunable = true;
		}
	}
	return entries;
}

function joinPosix(base: string, ...parts: string[]): string {
	const cleanBase = normalizeLocalPath(base);
	const cleanParts = parts
		.map((part) => part.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
		.filter((part) => part.length > 0);
	if (cleanParts.length === 0) return cleanBase;
	return `${cleanBase}/${cleanParts.join("/")}`;
}

function relativeSubdir(toplevel: string, cwd: string): string {
	const normTop = normalizeLocalPath(toplevel);
	const normCwd = normalizeLocalPath(cwd);
	if (!normTop || normCwd === normTop) return "";
	const prefix = `${normTop}/`;
	if (normCwd.startsWith(prefix)) {
		return normCwd.slice(prefix.length);
	}
	return "";
}

export async function prepareTaskWorktree(input: {
	command: PluginCommandApi;
	cwd: string;
	task: GithubTask;
}): Promise<PrepareTaskWorktreeResult> {
	const cwd = input.cwd.trim();
	if (!cwd) return { ok: false, error: "not-git" };

	let toplevel = "";
	try {
		const top = await input.command.run("git", ["rev-parse", "--show-toplevel"], {
			cwd,
			timeoutMs: 10_000,
		});
		if (top.exitCode !== 0 || !top.stdout.trim()) {
			return { ok: false, error: "not-git" };
		}
		toplevel = normalizeLocalPath(top.stdout.trim());
	} catch {
		return { ok: false, error: "not-git" };
	}

	const subdir = relativeSubdir(toplevel, cwd);
	const branch = taskWorktreeBranch(input.task);

	let entries: GitWorktreeEntry[] = [];
	try {
		const list = await input.command.run("git", ["worktree", "list", "--porcelain"], {
			cwd: toplevel,
			timeoutMs: 10_000,
		});
		if (list.exitCode === 0) {
			entries = parseGitWorktreePorcelain(list.stdout);
		}
	} catch {
		entries = [];
	}

	const reusable = entries.find((entry) => !entry.bare && !entry.prunable && entry.branch === branch);
	if (reusable) {
		const worktreePath = normalizeLocalPath(reusable.path);
		return {
			ok: true,
			worktreePath,
			sessionCwd: joinPosix(worktreePath, subdir),
			branch,
			reused: true,
		};
	}

	const mainEntry = entries.find((entry) => !entry.bare && !entry.prunable);
	const mainRoot = mainEntry ? normalizeLocalPath(mainEntry.path) : toplevel;
	const targetPath = joinPosix(mainRoot, WORKTREE_DIR_SEGMENT, worktreeDirName(branch));

	let branchExists = false;
	try {
		const ref = await input.command.run("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
			cwd: mainRoot,
			timeoutMs: 10_000,
		});
		branchExists = ref.exitCode === 0;
	} catch {
		branchExists = false;
	}

	const addArgs = branchExists
		? ["worktree", "add", targetPath, branch]
		: ["worktree", "add", "-b", branch, targetPath];

	try {
		const added = await input.command.run("git", addArgs, {
			cwd: mainRoot,
			timeoutMs: 30_000,
		});
		if (added.exitCode !== 0) {
			return {
				ok: false,
				error: "create-failed",
				detail: added.stderr.trim() || added.stdout.trim() || `git exit ${added.exitCode}`,
			};
		}
	} catch (error) {
		return {
			ok: false,
			error: "create-failed",
			detail: error instanceof Error ? error.message : String(error),
		};
	}

	return {
		ok: true,
		worktreePath: targetPath,
		sessionCwd: joinPosix(targetPath, subdir),
		branch,
		reused: false,
	};
}
