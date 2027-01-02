import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rememberBeforeApply } from "./worktree-apply-undo.js";
import { contentId, git, gitOk, locate, notifyChanged, readIfExists, snapshotTree } from "./worktree-git.js";
import { decideApply, looksBinary, type PendingFile, parseRawDiff, pendingResolved } from "./worktree-model.js";
import {
	type ApplyUndoFile,
	appliedRecordOf,
	awaitingMerges,
	projectOfWorktree,
	rememberApplied,
	settleMerge,
} from "./worktree-state.js";

/** The last time a worktree was applied to the project directory. */
export interface WorktreeApplied {
	at: number;
	/** Nothing in the worktree changed since: everything it holds is in the project directory. */
	current: boolean;
	/** Files that apply left to merge by hand or by an agent. */
	unresolved: number;
	/** The apply changed project files and can still be undone, once. */
	undoable: boolean;
}

/** A worktree whose apply left files to merge, now that every one of them was dealt with. */
export interface SettledMerge {
	worktreePath: string;
	/** The Vetta project its sessions are listed under; the repository's main checkout when none. */
	projectCwd: string;
	/** How many files were left to merge. */
	files: number;
}

export interface ApplyToProjectResult {
	/** The repository's main checkout the paths below are relative to. */
	projectRoot: string;
	/** Files now in the project directory as the worktree has them (or merged cleanly). */
	applied: string[];
	/** Text files both sides changed in the same place: written with conflict markers. */
	conflicts: string[];
	/** Files both sides changed that cannot be merged line by line (binary, or deleted on one side): left as the project directory has them. */
	unmerged: string[];
	/** Symlinks and submodules, which are not carried over. */
	skipped: string[];
}

async function unresolvedCount(pending: readonly PendingFile[]): Promise<number> {
	const resolved = await Promise.all(
		pending.map(async (file) => pendingResolved(file, await readIfExists(file.path), contentId)),
	);
	return resolved.filter((done) => !done).length;
}

/**
 * A worktree whose pending files were all dealt with, by an agent or by hand; null
 * when none. Each is reported once, and one at a time: the window tells the user
 * about one, and asks for the next once that is closed.
 */
export async function takeSettledMerge(): Promise<SettledMerge | null> {
	for (const [worktreePath, applied] of awaitingMerges()) {
		if (!existsSync(worktreePath)) {
			settleMerge(worktreePath);
			continue;
		}
		if ((await unresolvedCount(applied.pending)) > 0) continue;
		settleMerge(worktreePath);
		return {
			worktreePath,
			projectCwd: projectOfWorktree(worktreePath) ?? applied.projectRoot,
			files: applied.pending.length,
		};
	}
	return null;
}

/** Null when the worktree was never applied. */
export async function appliedStateOf(worktree: string): Promise<WorktreeApplied | null> {
	const applied = appliedRecordOf(worktree);
	if (!applied) return null;
	const temp = await mkdtemp(join(tmpdir(), "vetta-worktree-state-"));
	try {
		const tree = await snapshotTree(worktree, temp).catch(() => null);
		return {
			at: applied.at,
			current: tree === applied.tree,
			unresolved: await unresolvedCount(applied.pending),
			undoable: (applied.undo?.length ?? 0) > 0,
		};
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}

/**
 * Carry everything the worktree changed since it forked from the project
 * directory's branch — committed or not — into the project directory, file by
 * file with a three-way merge. Only working-tree files are written: the project
 * directory's branch and index stay as they are.
 */
export async function applyWorktreeToProject(worktreePath: string): Promise<ApplyToProjectResult> {
	const checkout = await locate(worktreePath);
	if (!checkout || checkout.toplevel === checkout.main) throw new Error(`Not a worktree: ${worktreePath}`);
	const worktree = checkout.toplevel;
	const project = checkout.main;
	const base = (
		await gitOk(worktree, ["merge-base", "HEAD", (await gitOk(project, ["rev-parse", "HEAD"])).trim()])
	).trim();
	const temp = await mkdtemp(join(tmpdir(), "vetta-worktree-apply-"));
	const result: ApplyToProjectResult = { projectRoot: project, applied: [], conflicts: [], unmerged: [], skipped: [] };
	const undo: ApplyUndoFile[] = [];
	try {
		const tree = await snapshotTree(worktree, temp);
		const changes = parseRawDiff(
			await gitOk(worktree, ["diff-tree", "-r", "-z", "--raw", "--no-renames", base, tree]),
		);
		for (const change of changes) {
			if (change.mode === "120000" || change.mode === "160000") {
				result.skipped.push(change.path);
				continue;
			}
			const target = join(project, change.path);
			const baseContent = change.before
				? (await git(project, ["cat-file", "--filters", `--path=${change.path}`, change.before], undefined, true))
						.stdout
				: null;
			const ours = await readIfExists(target);
			const theirs = change.after ? await readIfExists(join(worktree, change.path)) : null;
			const decision = decideApply({
				base: contentId(baseContent),
				project: contentId(ours),
				worktree: contentId(theirs),
				binary: [baseContent, ours, theirs].some((content) => content !== null && looksBinary(content)),
			});
			if (decision === "unchanged") continue;
			if (decision === "conflict") {
				result.unmerged.push(change.path);
				continue;
			}
			if (decision === "take-worktree") {
				undo.push({
					path: change.path,
					...(await rememberBeforeApply(project, change.path, ours)),
					after: contentId(theirs),
				});
				if (theirs === null) {
					await rm(target, { force: true });
				} else {
					await mkdir(dirname(target), { recursive: true });
					await writeFile(target, theirs);
					if (change.mode === "100755") await chmod(target, 0o755);
				}
				result.applied.push(change.path);
				continue;
			}
			const [oursFile, baseFile, theirsFile] = ["ours", "base", "theirs"].map((name) => join(temp, name));
			await writeFile(oursFile, ours ?? Buffer.alloc(0));
			await writeFile(baseFile, baseContent ?? Buffer.alloc(0));
			await writeFile(theirsFile, theirs ?? Buffer.alloc(0));
			const merged = await git(
				project,
				["merge-file", "-p", "-L", "project", "-L", "fork point", "-L", "worktree", oursFile, baseFile, theirsFile],
				undefined,
				true,
			);
			// Exit status is the number of conflicts; a negative one (255 here) is a failure.
			if (merged.code < 0 || merged.code >= 128) {
				result.unmerged.push(change.path);
				continue;
			}
			undo.push({
				path: change.path,
				...(await rememberBeforeApply(project, change.path, ours)),
				after: contentId(merged.stdout),
			});
			await writeFile(target, merged.stdout);
			(merged.code === 0 ? result.applied : result.conflicts).push(change.path);
		}
		const pending: PendingFile[] = [
			...result.conflicts.map((path) => ({ path: join(project, path), kind: "conflict" as const, contentId: null })),
			...(await Promise.all(
				result.unmerged.map(async (path) => ({
					path: join(project, path),
					kind: "unmerged" as const,
					contentId: contentId(await readIfExists(join(project, path))),
				})),
			)),
		];
		rememberApplied(worktree, {
			tree,
			at: Date.now(),
			projectRoot: project,
			pending,
			awaiting: pending.length > 0,
			undo,
		});
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
	notifyChanged();
	return result;
}
