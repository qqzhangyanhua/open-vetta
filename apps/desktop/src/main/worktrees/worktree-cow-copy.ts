import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
	chmod,
	copyFile,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readlink,
	realpath,
	rename,
	rm,
	symlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isInside, normalizeSafeCopyPath } from "./worktree-model.js";

export type WorktreeCopyStrategy = "cow" | "copy" | "symlink";

export interface WorktreeCopiedEntry {
	readonly path: string;
	readonly strategy: WorktreeCopyStrategy;
}

export interface DirectoryCowRunnerInput {
	readonly platform: NodeJS.Platform;
	readonly sourceDir: string;
	readonly stageTargetDir: string;
}

export interface WorktreeCopyOptions {
	readonly platform?: NodeJS.Platform;
	/** Narrow seam for testing fallback when OS-level directory CoW is unavailable. */
	readonly runDirectoryCow?: (input: DirectoryCowRunnerInput) => Promise<boolean>;
	/** Narrow seam for testing fallback when file-level FICLONE is unavailable. */
	readonly cloneSingleFile?: (sourceFile: string, targetFile: string) => Promise<void>;
}

const COW_UNSUPPORTED_CODES = new Set(["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EINVAL", "EPERM", "EACCES"]);

function isCowUnsupportedError(error: unknown): boolean {
	const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
	return COW_UNSUPPORTED_CODES.has(code);
}

function defaultRunDirectoryCow({ platform, sourceDir, stageTargetDir }: DirectoryCowRunnerInput): Promise<boolean> {
	const command =
		platform === "darwin"
			? { file: "/bin/cp", args: ["-c", "-R", "-P", resolve(sourceDir), resolve(stageTargetDir)] }
			: platform === "linux"
				? { file: "cp", args: ["--reflink=always", "-a", resolve(sourceDir), resolve(stageTargetDir)] }
				: null;
	if (!command) return Promise.resolve(false);
	return new Promise((done) => {
		execFile(command.file, command.args, { windowsHide: true }, (error) => {
			done(error === null);
		});
	});
}

function defaultCloneSingleFile(sourceFile: string, targetFile: string): Promise<void> {
	return copyFile(sourceFile, targetFile, fsConstants.COPYFILE_FICLONE);
}

/**
 * Verify every existing ancestor directory of `segments` (excluding the leaf)
 * is a real directory whose resolved path stays inside `realRoot`, never a symlink
 * escaping the root. When `disallowSymlinkAncestors` is true (destination worktree),
 * intermediate symlinks are rejected outright so writing cannot follow a tracked
 * symlink from an untrusted branch/PR outside the worktree.
 */
async function checkAncestorContainment(
	realRoot: string,
	segments: readonly string[],
	disallowSymlinkAncestors: boolean,
): Promise<boolean> {
	let current = realRoot;
	for (let i = 0; i < segments.length - 1; i++) {
		current = join(current, segments[i]);
		let stats: Awaited<ReturnType<typeof lstat>>;
		try {
			stats = await lstat(current);
		} catch (error) {
			const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
			if (code === "ENOENT") return disallowSymlinkAncestors;
			return false;
		}
		if (disallowSymlinkAncestors && stats.isSymbolicLink()) return false;
		const resolved = await realpath(current).catch(() => null);
		if (!resolved || !isInside(realRoot, resolved)) return false;
		if (!stats.isDirectory()) {
			// If it is an intra-root symlink to a directory on the source side, check realpath stats.
			if (!stats.isSymbolicLink()) return false;
			const targetStats = await lstat(resolved).catch(() => null);
			if (!targetStats?.isDirectory()) return false;
		}
	}
	return true;
}

async function copySingleFileWithCow(
	sourceFile: string,
	targetFile: string,
	mode: number,
	options?: WorktreeCopyOptions,
): Promise<WorktreeCopyStrategy> {
	const cloneFile = options?.cloneSingleFile ?? defaultCloneSingleFile;
	await rm(targetFile, { recursive: true, force: true });
	try {
		await cloneFile(sourceFile, targetFile);
		return "cow";
	} catch (error) {
		if (!isCowUnsupportedError(error)) throw error;
		await rm(targetFile, { force: true }).catch(() => undefined);
		await copyFile(sourceFile, targetFile);
		await chmod(targetFile, mode & 0o777).catch(() => undefined);
		return "copy";
	}
}

async function copySymlinkContained(sourceLink: string, targetLink: string, realMainRoot: string): Promise<boolean> {
	const resolvedTarget = await realpath(sourceLink).catch(() => null);
	if (!resolvedTarget || !isInside(realMainRoot, resolvedTarget)) return false;
	const linkTarget = await readlink(sourceLink);
	await rm(targetLink, { recursive: true, force: true });
	await symlink(linkTarget, targetLink);
	return true;
}

async function copyTreeFallback(
	sourceDir: string,
	targetDir: string,
	realMainRoot: string,
	options?: WorktreeCopyOptions,
): Promise<void> {
	const sourceStats = await lstat(sourceDir);
	await mkdir(targetDir, { recursive: true, mode: sourceStats.mode & 0o777 });
	const entries = await readdir(sourceDir, { withFileTypes: true });
	for (const entry of entries) {
		if (entry.name === ".git") continue;
		const srcChild = join(sourceDir, entry.name);
		const dstChild = join(targetDir, entry.name);
		const childStats = await lstat(srcChild);
		if (childStats.isSymbolicLink()) {
			await copySymlinkContained(srcChild, dstChild, realMainRoot);
		} else if (childStats.isDirectory()) {
			const resolvedDir = await realpath(srcChild).catch(() => null);
			if (!resolvedDir || !isInside(realMainRoot, resolvedDir)) continue;
			await copyTreeFallback(srcChild, dstChild, realMainRoot, options);
		} else if (childStats.isFile()) {
			await copySingleFileWithCow(srcChild, dstChild, childStats.mode, options);
		}
	}
}

async function copyDirectoryWithCow(
	sourceDir: string,
	targetDir: string,
	realMainRoot: string,
	options?: WorktreeCopyOptions,
): Promise<WorktreeCopyStrategy> {
	const platform = options?.platform ?? process.platform;
	const runDirectoryCow = options?.runDirectoryCow ?? defaultRunDirectoryCow;
	const parentDir = dirname(targetDir);
	const stageParent = await mkdtemp(join(parentDir, ".vetta-cow-"));
	const stageTargetDir = join(stageParent, "tree");
	try {
		const cloned = await runDirectoryCow({ platform, sourceDir, stageTargetDir });
		if (cloned) {
			await rm(targetDir, { recursive: true, force: true });
			await rename(stageTargetDir, targetDir);
			return "cow";
		}
		await rm(stageTargetDir, { recursive: true, force: true }).catch(() => undefined);
		await copyTreeFallback(sourceDir, stageTargetDir, realMainRoot, options);
		await rm(targetDir, { recursive: true, force: true });
		await rename(stageTargetDir, targetDir);
		return "copy";
	} finally {
		await rm(stageParent, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Clone or copy one repo-relative entry from `mainRoot` into `worktreeRoot`,
 * using OS Copy-on-Write (`clonefile` on macOS APFS, `FICLONE` reflink on Linux)
 * when available and falling back to regular copy otherwise.
 *
 * Returns null when the entry is missing, unsafe, or points outside `mainRoot` / `worktreeRoot`.
 */
export async function copyWorktreeEntry(
	mainRoot: string,
	worktreeRoot: string,
	rawRelativePath: string,
	options?: WorktreeCopyOptions,
): Promise<WorktreeCopiedEntry | null> {
	const normalized = normalizeSafeCopyPath(rawRelativePath);
	if (!normalized) return null;

	const [realMain, realWorktree] = await Promise.all([
		realpath(mainRoot).catch(() => null),
		realpath(worktreeRoot).catch(() => null),
	]);
	if (!realMain || !realWorktree) return null;

	const segments = normalized.split("/");
	if (!(await checkAncestorContainment(realMain, segments, false))) return null;
	if (!(await checkAncestorContainment(realWorktree, segments, true))) return null;

	const sourcePath = join(realMain, ...segments);
	const targetPath = join(realWorktree, ...segments);
	if (!isInside(realMain, sourcePath) || !isInside(realWorktree, targetPath)) return null;

	let sourceStats: Awaited<ReturnType<typeof lstat>>;
	try {
		sourceStats = await lstat(sourcePath);
	} catch {
		return null;
	}

	if (!sourceStats.isSymbolicLink()) {
		const resolvedSource = await realpath(sourcePath).catch(() => null);
		if (!resolvedSource || !isInside(realMain, resolvedSource)) return null;
	}

	const targetParent = dirname(targetPath);
	await mkdir(targetParent, { recursive: true });
	const realTargetParent = await realpath(targetParent).catch(() => null);
	if (!realTargetParent || !isInside(realWorktree, realTargetParent)) return null;

	if (sourceStats.isSymbolicLink()) {
		const ok = await copySymlinkContained(sourcePath, targetPath, realMain);
		return ok ? { path: rawRelativePath, strategy: "symlink" } : null;
	}
	if (sourceStats.isFile()) {
		const strategy = await copySingleFileWithCow(sourcePath, targetPath, sourceStats.mode, options);
		return { path: rawRelativePath, strategy };
	}
	if (sourceStats.isDirectory()) {
		const strategy = await copyDirectoryWithCow(sourcePath, targetPath, realMain, options);
		return { path: rawRelativePath, strategy };
	}
	return null;
}
