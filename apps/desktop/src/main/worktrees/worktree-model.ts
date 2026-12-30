import { createHash } from "node:crypto";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseDocument } from "yaml";

/**
 * Pure helpers for Git worktree sessions (ADR-0172): parsing what git prints,
 * naming the directories Vetta creates, and deciding how a worktree's change to
 * one file lands in the project directory.
 */

/** One entry of `git worktree list --porcelain`. */
export interface WorktreeEntry {
	path: string;
	/** Commit checked out; null for a bare repository. */
	head: string | null;
	/** Short branch name; null when detached or bare. */
	branch: string | null;
	bare: boolean;
	/** Its directory is gone; `git worktree prune` would drop it. */
	prunable: boolean;
}

/** Parse `git worktree list --porcelain`. The first entry is the main worktree. */
export function parseWorktreeList(raw: string): WorktreeEntry[] {
	const entries: WorktreeEntry[] = [];
	let current: WorktreeEntry | null = null;
	for (const line of raw.split("\n")) {
		if (line.startsWith("worktree ")) {
			current = { path: line.slice("worktree ".length), head: null, branch: null, bare: false, prunable: false };
			entries.push(current);
			continue;
		}
		if (!current) continue;
		if (line.startsWith("HEAD ")) {
			current.head = line.slice("HEAD ".length);
		} else if (line.startsWith("branch ")) {
			current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
		} else if (line === "bare") {
			current.bare = true;
		} else if (line === "prunable" || line.startsWith("prunable ")) {
			current.prunable = true;
		}
	}
	return entries;
}

/** Prefix of the branches Vetta names on its own; only those may be deleted with their worktree. */
export const VETTA_BRANCH_PREFIX = "vetta/";

/** A fresh branch name for a new worktree, such as `vetta/k3f9a2`. */
export function suggestBranchName(random: () => number = Math.random): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
	let id = "";
	for (let i = 0; i < 6; i++) id += alphabet[Math.floor(random() * alphabet.length)];
	return `${VETTA_BRANCH_PREFIX}${id}`;
}

/** Directory name for one repository: readable, and distinct for two repositories of the same name. */
export function repoDirName(repo: string): string {
	const hash = createHash("sha256").update(resolve(repo)).digest("hex").slice(0, 8);
	return `${sanitize(basename(resolve(repo))) || "repo"}-${hash}`;
}

/** Directory name for a branch: `feature/login` becomes `feature-login`. */
export function branchDirName(branch: string): string {
	return sanitize(branch.replace(/[/\\]+/g, "-")) || "worktree";
}

function sanitize(name: string): string {
	return name
		.replace(/[<>:"|?*\s]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "");
}

export function isInside(parent: string, child: string): boolean {
	const rel = relative(resolve(parent), resolve(child));
	return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/**
 * Where a session of `projectCwd` runs in a worktree: a project that is a
 * subdirectory of its repository runs in the same subdirectory of the worktree.
 * `projectCwd` and `toplevel` must be spelled the same way (both real paths).
 */
export function sessionCwdInWorktree(toplevel: string, projectCwd: string, worktreePath: string): string {
	const rel = relative(resolve(toplevel), resolve(projectCwd));
	if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${projectCwd} is not inside ${toplevel}`);
	return rel ? join(worktreePath, rel) : worktreePath;
}

/**
 * Normalize a repo-relative path from `.vetta/worktrees.json`, `.worktreeinclude`,
 * or `orca.yaml` to forward-slash segments when safe to copy; null otherwise.
 * Rejects absolute/drive paths, `.` / `..`, `.git`, and `.vetta/worktrees`.
 */
export function normalizeSafeCopyPath(rawPath: string): string | null {
	const trimmed = rawPath.trim();
	if (!trimmed || isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || /^[\\/]/.test(trimmed)) return null;
	const normalized = trimmed
		.replace(/\\/g, "/")
		.replace(/^(?:\.\/)+/, "")
		.replace(/\/+$/, "");
	if (!normalized) return null;
	const segments = normalized.split("/");
	if (segments.some((segment) => segment === "" || segment === "." || segment === ".." || segment === ".git")) {
		return null;
	}
	if (normalized === ".vetta/worktrees" || normalized.startsWith(".vetta/worktrees/")) {
		return null;
	}
	return normalized;
}

/** A relative path from `.vetta/worktrees.json` that stays inside the repository. */
export function isSafeRelativePath(path: string): boolean {
	return normalizeSafeCopyPath(path) !== null;
}

/** What `.vetta/worktrees.json` (or `orca.yaml` / `.worktreeinclude`) asks for across a worktree's lifecycle. */
export interface WorktreeSetupConfig {
	/** Files or directories cloned from the main checkout, typically ignored ones such as `.env` or `node_modules`. */
	copy: string[];
	/** Commands run in the new worktree, one after another. */
	setup: string[];
	/** Teardown commands run in the worktree before it is removed. */
	archive: string[];
}

function uniqueSafeCopyPaths(paths: readonly string[], limit = 1000): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of paths) {
		if (out.length >= limit) break;
		const normalized = normalizeSafeCopyPath(item);
		if (!normalized || seen.has(normalized)) continue;
		seen.add(normalized);
		out.push(normalized);
	}
	return out;
}

function nonEmptyStrings(field: unknown): string[] {
	if (typeof field === "string") return field.trim() !== "" ? [field] : [];
	return Array.isArray(field)
		? field.filter((item): item is string => typeof item === "string" && item.trim() !== "")
		: [];
}

/** Read `.vetta/worktrees.json`; null when it says nothing usable. Unsafe paths are dropped. */
export function parseSetupConfig(raw: string): WorktreeSetupConfig | null {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const copy = uniqueSafeCopyPaths(nonEmptyStrings(record.copy));
	const setup = nonEmptyStrings(record.setup);
	const archive = nonEmptyStrings(record.archive);
	return copy.length === 0 && setup.length === 0 && archive.length === 0 ? null : { copy, setup, archive };
}

const MAX_CONFIG_FILE_CHARS = 256 * 1024;
const MAX_YAML_ALIASES = 32;

/**
 * Parse `.worktreeinclude` (literal repo-relative paths, `#` comments, blank lines).
 * Wildcards and `!` negations are skipped so only deterministic literal files/directories are copied.
 */
export function parseWorktreeInclude(raw: string): string[] {
	if (!raw || raw.length > MAX_CONFIG_FILE_CHARS) return [];
	const candidates: string[] = [];
	for (const rawLine of raw.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		if (line.startsWith("!") || line.includes("*") || line.includes("?") || line.includes("[")) continue;
		candidates.push(line);
	}
	return uniqueSafeCopyPaths(candidates);
}

/**
 * Fallback parser for `orca.yaml` (`scripts.setup`, `scripts.archive`,
 * `worktree.sharedDirectories`, `worktree.include`) when `.vetta/worktrees.json` is absent.
 */
export function parseOrcaYamlSetupConfig(raw: string): WorktreeSetupConfig | null {
	if (!raw || raw.length > MAX_CONFIG_FILE_CHARS) return null;
	let root: unknown;
	try {
		const doc = parseDocument(raw, {
			keepSourceTokens: false,
			merge: true,
			logLevel: "silent",
			prettyErrors: false,
			uniqueKeys: true,
		});
		if (doc.errors.length > 0) return null;
		root = doc.toJS({ maxAliasCount: MAX_YAML_ALIASES });
	} catch {
		return null;
	}
	if (typeof root !== "object" || root === null || Array.isArray(root)) return null;
	const record = root as Record<string, unknown>;
	const scripts =
		typeof record.scripts === "object" && record.scripts !== null && !Array.isArray(record.scripts)
			? (record.scripts as Record<string, unknown>)
			: {};
	const worktree =
		typeof record.worktree === "object" && record.worktree !== null && !Array.isArray(record.worktree)
			? (record.worktree as Record<string, unknown>)
			: {};
	const copy = uniqueSafeCopyPaths([
		...nonEmptyStrings(worktree.sharedDirectories),
		...nonEmptyStrings(worktree.include),
	]);
	const setup = nonEmptyStrings(scripts.setup).map((cmd) => cmd.trim());
	const archive = nonEmptyStrings(scripts.archive).map((cmd) => cmd.trim());
	return copy.length === 0 && setup.length === 0 && archive.length === 0 ? null : { copy, setup, archive };
}

/** Append additional safe `copy` paths (e.g. from `.worktreeinclude`) without duplicates. */
export function mergeSetupCopyPaths(baseCopy: readonly string[], extraCopy: readonly string[]): string[] {
	return uniqueSafeCopyPaths([...baseCopy, ...extraCopy]);
}

/**
 * Identifies one version of a lifecycle config: approval is given to exactly that version.
 * Preserves the legacy `{ copy, setup }` hash shape when `archive` is empty so existing
 * approved `.vetta/worktrees.json` files stay approved without re-prompting.
 */
export function setupConfigHash(
	config: Pick<WorktreeSetupConfig, "copy" | "setup"> & { archive?: readonly string[] },
): string {
	const archive = config.archive ?? [];
	const payload =
		archive.length > 0
			? { copy: config.copy, setup: config.setup, archive }
			: { copy: config.copy, setup: config.setup };
	return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * How one file the worktree changed since the fork point lands in the project
 * directory. Blob ids compare content; null means the file is absent.
 */
export type ApplyDecision =
	/** The project already has the worktree's version. */
	| "unchanged"
	/** Only the worktree changed it: copy the worktree's version over (or delete). */
	| "take-worktree"
	/** Both changed a text file: three-way merge, conflicts become markers. */
	| "merge"
	/** Both changed it and it cannot be merged line by line: leave the project's version. */
	| "conflict";

export function decideApply(input: {
	base: string | null;
	project: string | null;
	worktree: string | null;
	binary: boolean;
}): ApplyDecision {
	const { base, project, worktree, binary } = input;
	if (project === worktree) return "unchanged";
	if (project === base) return "take-worktree";
	if (project !== null && worktree !== null && !binary) return "merge";
	return "conflict";
}

/** Git's own test: a NUL byte in the first 8000 bytes. */
/** A file an apply could not finish: left with conflict markers, or not mergeable line by line. */
export interface PendingFile {
	/** Absolute path in the project directory. */
	path: string;
	kind: "conflict" | "unmerged";
	/** For `unmerged`: the project file's content id when the apply left it; null when it was missing. */
	contentId: string | null;
}

/** The conflict markers `applyWorktreeToProject` writes, at the start of a line. */
const CONFLICT_MARKER = /^(?:<<<<<<< project|>>>>>>> worktree)$/m;

/**
 * Whether someone dealt with a pending file. A conflict is resolved once its markers
 * are gone (or the file is); a file that could not be merged line by line is handled
 * once it is no longer what the apply left. The second only says it was touched, not
 * that the merge is right.
 */
export function pendingResolved(
	file: PendingFile,
	content: Buffer | null,
	contentIdOf: (content: Buffer | null) => string | null,
): boolean {
	if (file.kind === "conflict") return content === null || !CONFLICT_MARKER.test(content.toString("utf8"));
	return contentIdOf(content) !== file.contentId;
}

export function looksBinary(content: Buffer): boolean {
	return content.subarray(0, 8000).includes(0);
}

/** One row of `git diff-tree -r -z --raw --no-renames`. */
export interface TreeChange {
	path: string;
	/** Blob ids; null where the file is absent on that side. */
	before: string | null;
	after: string | null;
	/** Mode on the side that has the file, e.g. `100644`, `100755`, `120000`. */
	mode: string;
}

export function parseRawDiff(raw: string): TreeChange[] {
	const out: TreeChange[] = [];
	const fields = raw.split("\0");
	for (let i = 0; i + 1 < fields.length; i += 2) {
		const meta = fields[i];
		const path = fields[i + 1];
		if (!meta?.startsWith(":") || !path) continue;
		const [oldMode = "", newMode = "", oldOid = "", newOid = ""] = meta.slice(1).split(" ");
		const absent = (oid: string): boolean => /^0+$/.test(oid);
		out.push({
			path,
			before: absent(oldOid) ? null : oldOid,
			after: absent(newOid) ? null : newOid,
			mode: newMode === "000000" ? oldMode : newMode,
		});
	}
	return out;
}

/** A GitHub repository a remote points at. */
export interface GitHubRepo {
	remote: string;
	owner: string;
	repo: string;
}

/** `owner/repo` from a github.com remote URL (https, scp-style or ssh); null for any other host. */
export function parseGitHubRemoteUrl(url: string): { owner: string; repo: string } | null {
	const match =
		/^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
			url.trim(),
		);
	return match ? { owner: match[1], repo: match[2] } : null;
}

/**
 * The remote pull requests are opened against: `upstream` in a fork, else
 * `origin`, else the first remote on GitHub. Input is the output of
 * `git config --get-regexp ^remote\..*\.url$`: the URLs as configured, before
 * any `insteadOf` rewrite.
 */
export function pickGitHubRemote(remoteUrls: string): GitHubRepo | null {
	const found = new Map<string, { owner: string; repo: string }>();
	for (const line of remoteUrls.split("\n")) {
		const match = /^remote\.(.+)\.url\s+(\S+)\s*$/.exec(line);
		if (!match) continue;
		const repo = parseGitHubRemoteUrl(match[2]);
		if (repo && !found.has(match[1])) found.set(match[1], repo);
	}
	for (const name of ["upstream", "origin", ...found.keys()]) {
		const repo = found.get(name);
		if (repo) return { remote: name, ...repo };
	}
	return null;
}

/** An open pull request, as the new-session picker lists it. */
export interface PullRequestSummary {
	number: number;
	title: string;
	author: string | null;
	/** Branch name in the repository it comes from. */
	headRef: string;
	/** From a fork: its branch is fetched as `pull/<n>/head`, not from the remote. */
	crossRepository: boolean;
	draft: boolean;
}

function text(value: unknown): string | null {
	return typeof value === "string" && value !== "" ? value : null;
}

function fields(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** One item of `gh pr list --json …`. */
export function pullRequestFromGh(value: unknown): PullRequestSummary | null {
	const item = fields(value);
	const number = item.number;
	const headRef = text(item.headRefName);
	if (typeof number !== "number" || !headRef) return null;
	return {
		number,
		title: text(item.title) ?? "",
		author: text(fields(item.author).login),
		headRef,
		crossRepository: item.isCrossRepository === true,
		draft: item.isDraft === true,
	};
}

/** One item of the REST API's `GET /repos/{owner}/{repo}/pulls`. */
export function pullRequestFromApi(value: unknown, base: { owner: string; repo: string }): PullRequestSummary | null {
	const item = fields(value);
	const head = fields(item.head);
	const number = item.number;
	const headRef = text(head.ref);
	if (typeof number !== "number" || !headRef) return null;
	const headRepo = text(fields(head.repo).full_name);
	return {
		number,
		title: text(item.title) ?? "",
		author: text(fields(item.user).login),
		headRef,
		crossRepository: headRepo?.toLowerCase() !== `${base.owner}/${base.repo}`.toLowerCase(),
		draft: item.draft === true,
	};
}

/**
 * The local branch a pull request is checked out on. A branch of the same
 * repository keeps its name, so pushing updates the pull request; a fork's
 * branch name may clash with a local one, so it becomes `pr/<n>`.
 */
export function pullRequestBranch(pr: Pick<PullRequestSummary, "number" | "headRef" | "crossRepository">): string {
	return pr.crossRepository ? `pr/${pr.number}` : pr.headRef;
}

/** `vetta/<slug>`, or `vetta/<slug>-2` and so on when the name is taken. */
export function uniqueBranchName(slug: string, taken: ReadonlySet<string>): string {
	const base = `${VETTA_BRANCH_PREFIX}${slug}`;
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		const candidate = `${base}-${n}`;
		if (!taken.has(candidate)) return candidate;
	}
}
