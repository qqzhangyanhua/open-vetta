import { existsSync } from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { getAppLogger } from "../logger.js";
import { WORKTREE_TRASH_MARK } from "../storage/storage-rules.js";
import { appliedStateOf, type WorktreeApplied } from "./worktree-apply.js";
import {
	addWorktree,
	branchExists,
	type Checkout,
	type CreatedWorktreeResult,
	git,
	gitOk,
	isManagedWorktree,
	locate,
	notifyChanged,
	real,
} from "./worktree-git.js";
import {
	isInside,
	parseWorktreeList,
	sessionCwdInWorktree,
	suggestBranchName,
	uniqueBranchName,
	VETTA_BRANCH_PREFIX,
} from "./worktree-model.js";
import { runApprovedWorktreeArchiveCommands } from "./worktree-setup.js";
import { snapshotWorktree } from "./worktree-snapshots.js";
import {
	autoNamedWorktreeOf,
	type CreatedWorktree,
	createdWorktree,
	createdWorktrees,
	forgetWorktree,
	projectCwdForWorktreeSession,
	projectOfWorktree,
	rememberCreatedWorktree,
	rememberWorktreeSession,
	updateCreatedWorktree,
} from "./worktree-state.js";

export {
	type ApplyToProjectResult,
	applyWorktreeToProject,
	type SettledMerge,
	takeSettledMerge,
	type WorktreeApplied,
} from "./worktree-apply.js";
export { type CreatedWorktreeResult, onWorktreesChanged } from "./worktree-git.js";
export {
	createPullRequestWorktree,
	listPullRequests,
	type PullRequestListing,
	type PullRequestSources,
	type PullRequestWorktreeResult,
} from "./worktree-pull-requests.js";
export {
	approveWorktreeSetup,
	buildWorktreeHookEnv,
	copyWorktreeSetupFiles,
	readWorktreeSetup,
	runWorktreeSetupCommand,
	type SetupCommandResult,
	type WorktreeSetupPlan,
} from "./worktree-setup.js";

/**
 * Git worktree sessions (ADR-0172): list a project's worktrees, create one
 * in the repository's `.vetta/worktrees/`, bind a session to it, set it up, carry its
 * changes back into the project directory, and remove it again.
 */

const log = getAppLogger("worktrees");

/** A worktree other than the project directory that a session can run in. */
export interface WorktreeOption {
	path: string;
	branch: string | null;
	/** Created by Vetta (`isManagedWorktree`); only those are removed with their session. */
	managed: boolean;
	/** Where a session of this project runs in it. */
	sessionCwd: string;
}

export interface ProjectWorktrees {
	/** The checkout the project directory is in. */
	toplevel: string;
	/** Branch the project directory has checked out; null when detached. */
	currentBranch: string | null;
	/** Local branches, most recently committed first. */
	branches: string[];
	worktrees: WorktreeOption[];
	suggestedBranch: string;
}

/** A session's worktree, as its badge and the delete dialog show it. */
export interface SessionWorktree {
	worktreePath: string;
	branch: string | null;
	managed: boolean;
	/** Has changes not committed. */
	dirty: boolean;
	/** Commits at its HEAD the project directory's HEAD does not have; null when unknown. */
	aheadCommits: number | null;
	/** The Vetta project the session is listed under; the repository's main checkout when not known. */
	projectCwd: string;
	applied: WorktreeApplied | null;
}

export interface RemoveWorktreeOptions {
	/** Skip running `.vetta/worktrees.json` / `orca.yaml` `archive` commands (e.g. "Remove anyway" after a failure). */
	readonly skipArchive?: boolean;
}

/** A worktree as the project page's management list shows it. */
export interface WorktreeDetail extends WorktreeOption {
	/** Files with uncommitted changes. */
	changedFiles: number;
	/** Commits on its branch that the project directory's branch does not have; null when unknown. */
	aheadCommits: number | null;
	applied: WorktreeApplied | null;
}

/**
 * What the storage settings make of a directory under the worktrees root:
 * `orphan` when Git no longer knows it, `finished` when removing it loses nothing
 * (clean with nothing the project directory lacks, or applied in full), otherwise
 * `unfinished`. `evidence` says why, for the user and for Vetta.
 */
export interface StorageWorktreeVerdict {
	state: "orphan" | "finished" | "unfinished";
	evidence: string[];
}

function optionsOf(checkout: Checkout): WorktreeOption[] {
	return checkout.entries
		.filter((entry) => entry.path !== checkout.toplevel)
		.map((entry) => ({
			path: entry.path,
			branch: entry.branch,
			managed: isManagedWorktree(entry.path, checkout.main),
			sessionCwd: sessionCwdInWorktree(checkout.toplevel, checkout.realProject, entry.path),
		}));
}

/** The project's worktrees and branches; null when it is not in a Git repository (or git is missing). */
export async function describeProjectWorktrees(projectCwd: string): Promise<ProjectWorktrees | null> {
	const checkout = await locate(projectCwd);
	if (!checkout) return null;
	await forgetRemovedElsewhere(checkout);
	const head = await git(checkout.toplevel, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	const refs = await git(checkout.toplevel, [
		"for-each-ref",
		"--sort=-committerdate",
		"--count=200",
		"--format=%(refname:short)",
		"refs/heads",
	]);
	return {
		toplevel: checkout.toplevel,
		currentBranch: head.code === 0 ? head.stdout.trim() || null : null,
		branches: refs.code === 0 ? refs.stdout.split("\n").filter(Boolean) : [],
		worktrees: optionsOf(checkout),
		suggestedBranch: suggestBranchName(),
	};
}

/**
 * Switch the project directory to an existing local branch, or create and check
 * out a new branch from `startPoint`. Refuses branches already checked out in
 * another worktree so Git's single-checkout invariant stays clear.
 */
export async function checkoutProjectBranch(input: {
	projectCwd: string;
	branch: string;
	create?: boolean;
	startPoint?: string;
}): Promise<{ branch: string }> {
	const checkout = await locate(input.projectCwd);
	if (!checkout) throw new Error("Not a Git repository");
	const branch = input.branch.trim();
	if (!branch || (await git(checkout.toplevel, ["check-ref-format", "--branch", branch])).code !== 0) {
		throw new Error(`Invalid branch name: ${branch}`);
	}
	const elsewhere = checkout.entries.find((entry) => entry.path !== checkout.toplevel && entry.branch === branch);
	if (elsewhere) {
		throw new Error(`Branch '${branch}' is already checked out in another worktree: ${elsewhere.path}`);
	}
	if (input.create) {
		await gitOk(checkout.toplevel, ["checkout", "-b", branch, input.startPoint?.trim() || "HEAD"]);
	} else {
		await gitOk(checkout.toplevel, ["checkout", branch]);
	}
	notifyChanged();
	return { branch };
}

/**
 * Create a worktree for `projectCwd` on `branch`. An existing local branch is
 * checked out; otherwise the branch is created from `startPoint`. Without a
 * branch it goes on a placeholder `vetta/<id>` that the session's first message
 * renames (`nameWorktreeBranchFromPrompt`).
 */
export async function createProjectWorktree(input: {
	projectCwd: string;
	branch?: string;
	startPoint?: string;
}): Promise<CreatedWorktreeResult> {
	const checkout = await locate(input.projectCwd);
	if (!checkout) throw new Error("Not a Git repository");
	const autoName = !input.branch?.trim();
	const branch = input.branch?.trim() || suggestBranchName();
	if ((await git(checkout.main, ["check-ref-format", "--branch", branch])).code !== 0) {
		throw new Error(`Invalid branch name: ${branch}`);
	}
	const exists = await branchExists(checkout.main, branch);
	const target = await addWorktree(
		checkout,
		branch,
		exists
			? ["worktree", "add", "{path}", branch]
			: ["worktree", "add", "-b", branch, "{path}", input.startPoint?.trim() || "HEAD"],
	);
	rememberCreatedWorktree(target.worktreePath, {
		repo: checkout.main,
		branch,
		startCommit: target.startCommit,
		createdBranch: !exists,
		...(autoName ? { autoName: true } : {}),
	});
	notifyChanged();
	return { worktreePath: target.worktreePath, sessionCwd: target.sessionCwd, branch };
}

/**
 * Rename the placeholder branch of the worktree `sessionCwd` runs in, using a
 * name `generate` derives from the first message. Runs at most once per
 * worktree: the mark is cleared before asking, so a failed or empty answer
 * leaves the placeholder for good. Returns the new branch, or null.
 */
export async function nameWorktreeBranchFromPrompt(
	sessionCwd: string,
	generate: () => Promise<string | null>,
): Promise<string | null> {
	const worktreePath = autoNamedWorktreeOf(sessionCwd);
	const created = worktreePath ? createdWorktree(worktreePath) : undefined;
	if (!worktreePath || !created) return null;
	updateCreatedWorktree(worktreePath, { autoName: false });
	const slug = await generate().catch(() => null);
	if (!slug) return null;
	const entries = parseWorktreeList(await gitOk(created.repo, ["worktree", "list", "--porcelain"]));
	// The user may have switched or renamed it by hand in the meantime; then their choice stands.
	if (entries.find((entry) => real(entry.path) === worktreePath)?.branch !== created.branch) return null;
	const taken = new Set(
		(await gitOk(created.repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).split("\n"),
	);
	const next = uniqueBranchName(slug, taken);
	if ((await git(created.repo, ["branch", "-m", created.branch, next])).code !== 0) return null;
	updateCreatedWorktree(worktreePath, { branch: next });
	notifyChanged();
	return next;
}

/**
 * Where a new session of `projectCwd` runs when bound to `worktreePath`. Only a
 * worktree of the project's own repository is accepted: the renderer must not
 * be able to point a session (and its file access) anywhere it likes.
 */
export async function resolveWorktreeSessionCwd(projectCwd: string, worktreePath: string): Promise<string> {
	const checkout = await locate(projectCwd, { prune: false });
	const option = checkout ? optionsOf(checkout).find((item) => item.path === real(worktreePath)) : undefined;
	if (!option) throw new Error(`Not a worktree of this project: ${worktreePath}`);
	rememberWorktreeSession(option.sessionCwd, projectCwd);
	return option.sessionCwd;
}

/**
 * Delete the branch Vetta made for a worktree that is gone, when nothing on it would
 * be lost: a `vetta/` branch or a pull request's branch (the remote still has it) with
 * no commits since its start; or a `vetta/` branch never pushed whose worktree was
 * applied to the project directory in full, so its commits' content is there.
 * Branches the user made or that existed before are never touched.
 */
async function dropVettaBranch(main: string, created: CreatedWorktree, fullyApplied: boolean): Promise<boolean> {
	const ours = created.branch.startsWith(VETTA_BRANCH_PREFIX);
	if (!created.createdBranch || (!ours && created.pullRequest === undefined)) return false;
	const ref = `refs/heads/${created.branch}`;
	const ahead = await git(main, ["rev-list", "--count", `${created.startCommit}..${ref}`]);
	if (ahead.code !== 0) return false;
	const empty = ahead.stdout.trim() === "0";
	if (!empty) {
		if (!fullyApplied || !ours || created.pullRequest !== undefined) return false;
		const upstream = await git(main, ["rev-parse", "--abbrev-ref", `${created.branch}@{upstream}`]);
		if (upstream.code === 0) return false;
	}
	return (await git(main, ["branch", "-D", created.branch])).code === 0;
}

/**
 * Worktrees Vetta created that were removed some other way (a file manager, `git
 * worktree remove`): clean up their branch the same way and forget them. Run while
 * listing, so leftovers do not pile up in the branch list.
 */
async function forgetRemovedElsewhere(checkout: Checkout): Promise<void> {
	let changed = false;
	for (const [path, created] of createdWorktrees()) {
		if (real(created.repo) !== checkout.main) continue;
		if (existsSync(path) || checkout.entries.some((entry) => entry.path === real(path))) continue;
		await dropVettaBranch(checkout.main, created, false);
		forgetWorktree(path);
		changed = true;
	}
	if (changed) notifyChanged();
}

/** The worktree a session runs in; null when it runs in a repository's main checkout or outside Git. */
export async function describeSessionWorktree(sessionCwd: string): Promise<SessionWorktree | null> {
	const checkout = await locate(sessionCwd);
	if (!checkout || checkout.toplevel === checkout.main) return null;
	const entry = checkout.entries.find((item) => item.path === checkout.toplevel);
	const status = await git(checkout.toplevel, ["status", "--porcelain"]);
	const projectCwd = projectCwdForWorktreeSession(sessionCwd) ?? checkout.main;
	return {
		worktreePath: checkout.toplevel,
		branch: entry?.branch ?? null,
		managed: isManagedWorktree(checkout.toplevel, checkout.main),
		dirty: status.code !== 0 || status.stdout.trim() !== "",
		aheadCommits: await aheadOfProject(projectCwd, checkout.toplevel, entry?.head),
		projectCwd,
		applied: await appliedStateOf(checkout.toplevel),
	};
}

/**
 * Remove a linked worktree, Vetta's or one made elsewhere; never a repository's main
 * checkout, nor the worktree a project directory sits in (`projectCwd`). Its branch
 * goes too only when Vetta made it and nothing would be lost (`dropVettaBranch`);
 * the branch of a worktree made elsewhere always stays. When the repository defines
 * approved `archive` commands, they run in the worktree before removal unless
 * `options.skipArchive` is true. With `snapshot`, a worktree Vetta made is kept as a
 * snapshot first, so its sessions can bring it back; when that fails nothing is removed.
 */
export async function removeWorktree(
	worktreePath: string,
	force: boolean,
	projectCwd?: string,
	snapshot = false,
	options?: RemoveWorktreeOptions,
): Promise<{ branchDeleted: boolean; snapshot: boolean }> {
	const path = real(worktreePath);
	const checkout = await locate(path);
	if (!checkout || checkout.toplevel !== path || checkout.toplevel === checkout.main) {
		throw new Error(`Not a linked worktree: ${path}`);
	}
	if (projectCwd && isInside(path, real(projectCwd))) {
		throw new Error(`The project directory is inside this worktree: ${path}`);
	}
	if (!force) {
		const status = await git(path, ["status", "--porcelain"]);
		if (status.code !== 0 || status.stdout.trim() !== "") {
			throw new Error(`Worktree contains modified or untracked files: ${path}`);
		}
	}
	if (!options?.skipArchive) {
		const branch = checkout.entries.find((entry) => entry.path === path)?.branch ?? null;
		await runApprovedWorktreeArchiveCommands(checkout.main, path, branch);
	}
	// Asked before the worktree goes: the check snapshots it.
	const applied = await appliedStateOf(path);
	const created = createdWorktree(path);
	const kept = snapshot && isManagedWorktree(path, checkout.main);
	if (kept) await snapshotWorktree(path, created);
	if (force) await discardWorktree(checkout.main, path);
	else await gitOk(checkout.main, ["worktree", "remove", path]);
	const branchDeleted = created
		? await dropVettaBranch(checkout.main, created, applied?.current === true && applied.unresolved === 0)
		: false;
	forgetWorktree(path);
	notifyChanged();
	return { branchDeleted, snapshot: kept };
}

/**
 * Throw a worktree away without waiting for its files: renaming it aside is instant
 * on the same filesystem (a sibling always is), then Git forgets it and the files go
 * in the background. `git worktree remove --force` deletes them first, which takes
 * seconds once dependencies are installed. Leftovers of a deletion the app quit
 * during are swept the next time a worktree in the same directory is removed.
 */
async function discardWorktree(main: string, path: string): Promise<void> {
	const parent = dirname(path);
	void sweepTrash(parent);
	const trash = join(parent, `.${basename(path)}${WORKTREE_TRASH_MARK}${Date.now().toString(36)}`);
	// A locked worktree survives `prune`; it is being removed on purpose.
	await git(main, ["worktree", "unlock", path]);
	try {
		await rename(path, trash);
	} catch {
		await gitOk(main, ["worktree", "remove", "--force", "--force", path]);
		return;
	}
	await gitOk(main, ["worktree", "prune"]);
	void rm(trash, { recursive: true, force: true }).catch((error: unknown) =>
		log.warn("could not delete a removed worktree's files", { trash, error }),
	);
}

async function sweepTrash(parent: string): Promise<void> {
	const names = await readdir(parent).catch(() => [] as string[]);
	await Promise.all(
		names
			.filter((name) => name.startsWith(".") && name.includes(WORKTREE_TRASH_MARK))
			.map((name) => rm(join(parent, name), { recursive: true, force: true }).catch(() => undefined)),
	);
}

export async function judgeWorktreeForStorage(worktreePath: string): Promise<StorageWorktreeVerdict> {
	const path = real(worktreePath);
	const checkout = await locate(path);
	if (!checkout || checkout.toplevel !== path || checkout.toplevel === checkout.main) {
		return {
			state: "orphan",
			evidence: ["Git no longer knows this worktree: its repository is gone or it was unregistered"],
		};
	}
	const entry = checkout.entries.find((item) => item.path === path);
	const project = projectOfWorktree(path) ?? checkout.main;
	const evidence = [`project: ${project}`, ...(entry?.branch ? [`branch: ${entry.branch}`] : [])];
	const applied = await appliedStateOf(path);
	if (applied?.current && applied.unresolved === 0) {
		return { state: "finished", evidence: [...evidence, "everything in it was applied to the project directory"] };
	}
	const status = await git(path, ["status", "--porcelain"]);
	const changed = status.code === 0 ? status.stdout.split("\n").filter(Boolean).length : null;
	const ahead = await aheadOfProject(project, path, entry?.head);
	const open = [
		changed === null ? "its changes could not be read" : null,
		changed ? `${changed} files with uncommitted changes` : null,
		ahead === null ? "whether it has commits the project directory lacks is unknown" : null,
		ahead ? `${ahead} commits the project directory's branch does not have` : null,
		applied?.unresolved ? `${applied.unresolved} files from an apply still to merge` : null,
	].filter((fact): fact is string => fact !== null);
	return open.length === 0
		? { state: "finished", evidence: [...evidence, "clean, with nothing the project directory lacks"] }
		: { state: "unfinished", evidence: [...evidence, ...open] };
}

/** Commits at a worktree's `head` that the project directory's HEAD does not have; null when unknown. */
async function aheadOfProject(
	projectCwd: string,
	worktreePath: string,
	head: string | null | undefined,
): Promise<number | null> {
	if (!head) return null;
	const projectHead = await git(projectCwd, ["rev-parse", "HEAD"]);
	if (projectHead.code !== 0) return null;
	const ahead = await git(worktreePath, ["rev-list", "--count", `${projectHead.stdout.trim()}..${head}`]);
	return ahead.code === 0 ? Number.parseInt(ahead.stdout.trim(), 10) : null;
}

/** Every worktree of the project's repository besides the project directory, with its state. */
export async function describeWorktreeDetails(projectCwd: string): Promise<WorktreeDetail[] | null> {
	const checkout = await locate(projectCwd);
	if (!checkout) return null;
	return Promise.all(
		optionsOf(checkout).map(async (option) => {
			const status = await git(option.path, ["status", "--porcelain"]);
			const head = checkout.entries.find((entry) => entry.path === option.path)?.head;
			return {
				...option,
				changedFiles: status.code === 0 ? status.stdout.split("\n").filter(Boolean).length : 0,
				aheadCommits: await aheadOfProject(checkout.toplevel, option.path, head),
				applied: await appliedStateOf(option.path),
			};
		}),
	);
}
