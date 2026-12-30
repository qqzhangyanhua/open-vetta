import type {
	Disposable,
	PluginContext,
	PluginFileExplorerDecoration,
	PluginFileExplorerEntry,
} from "@vetta-org/plugin-sdk";
import { collapseByPath, parseStatus } from "./parseStatus";
import { resolveRepoRoot, statusPorcelainWithIgnored } from "./run";
import { onRefreshSignal } from "./runtime";
import type { ChangeCode, ChangeEntry } from "./types";

/** Precedence for bubbling multiple child statuses onto a parent directory: conflict wins, then M > D > R > A > U. */
const CODE_PRIORITY: Record<ChangeCode, number> = {
	C: 6,
	M: 5,
	D: 4,
	R: 3,
	A: 2,
	U: 1,
};

const CODE_DECORATIONS: Record<ChangeCode, PluginFileExplorerDecoration> = {
	C: { badge: "C", color: "error", tooltip: "%decoration.conflict%" },
	M: { badge: "M", color: "warning", tooltip: "%decoration.modified%" },
	D: { badge: "D", color: "error", strikethrough: true, tooltip: "%decoration.deleted%" },
	R: { badge: "R", color: "accent", tooltip: "%decoration.renamed%" },
	A: { badge: "A", color: "success", tooltip: "%decoration.added%" },
	U: { badge: "U", color: "success", tooltip: "%decoration.untracked%" },
};

const IGNORED_DECORATION: PluginFileExplorerDecoration = {
	color: "muted",
	faded: true,
	tooltip: "%decoration.ignored%",
};

const FILE_CHANGE_DEBOUNCE_MS = 250;

export interface ParsedStatusWithIgnored {
	readonly changes: readonly ChangeEntry[];
	readonly ignoredPaths: readonly string[];
}

export interface GitDecorationIndex {
	readonly repoRoot: string;
	readonly normalizedRepoRoot: string;
	readonly fingerprint: string;
	lookup(entryPath: string, isDirectory: boolean): PluginFileExplorerDecoration | null;
}

export interface GitFileExplorerDecorationDeps {
	readonly resolveRepoRoot?: (cwd: string) => Promise<string | null>;
	readonly statusPorcelainWithIgnored?: (root: string) => Promise<string>;
	readonly onRefreshSignal?: (listener: () => void) => () => void;
	readonly debounceMs?: number;
}

function normalizeFsPath(raw: string): string {
	const slash = raw.replace(/\\/g, "/").replace(/\/+$/, "");
	if (/^[A-Za-z]:\//.test(slash)) return `${slash[0]?.toLowerCase()}${slash.slice(1)}`;
	return slash.length === 0 ? "/" : slash;
}

function stripTrailingSlashes(relativePath: string): string {
	return relativePath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function parentRelativePath(relativePath: string): string {
	const idx = relativePath.lastIndexOf("/");
	return idx > 0 ? relativePath.slice(0, idx) : "";
}

function relativePathInside(rootNormalized: string, targetNormalized: string): string | null {
	if (targetNormalized === rootNormalized) return "";
	const prefix = rootNormalized === "/" ? "/" : `${rootNormalized}/`;
	if (!targetNormalized.startsWith(prefix)) return null;
	return targetNormalized.slice(prefix.length);
}

/**
 * Parse `git status --porcelain=v2 -z --untracked-files=all --ignored=matching`.
 * Reuses {@link parseStatus} + {@link collapseByPath} for changed paths and also
 * extracts `! <path>` records for `.gitignore` dimming.
 */
export function parseStatusWithIgnored(raw: string): ParsedStatusWithIgnored {
	const changes = collapseByPath(parseStatus(raw));
	const ignoredPaths: string[] = [];
	const tokens = raw.split("\0");
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (!token) continue;
		const kind = token[0];
		// Skip the extra NUL-separated original path carried by rename/copy records.
		if (kind === "2") {
			i += 1;
			continue;
		}
		if (kind === "!") {
			const clean = stripTrailingSlashes(token.slice(2));
			if (clean) ignoredPaths.push(clean);
		}
	}
	return { changes, ignoredPaths };
}

/**
 * Build an immutable O(1) lookup index mapping files, ancestor directories, and
 * ignored subtrees under `repoRoot` to host file-explorer decorations.
 */
export function createGitDecorationIndex(
	repoRoot: string,
	parsed: ParsedStatusWithIgnored,
	rawFingerprint?: string,
): GitDecorationIndex {
	const normalizedRepoRoot = normalizeFsPath(repoRoot);
	const fileStatus = new Map<string, ChangeCode>();
	const dirStatus = new Map<string, ChangeCode>();
	const untrackedDirs = new Set<string>();
	const ignoredSet = new Set<string>();

	const bumpDirectory = (dirRel: string, code: ChangeCode): void => {
		let current = dirRel;
		while (current.length > 0) {
			const existing = dirStatus.get(current);
			if (!existing || CODE_PRIORITY[code] > CODE_PRIORITY[existing]) {
				dirStatus.set(current, code);
			}
			current = parentRelativePath(current);
		}
	};

	for (const entry of parsed.changes) {
		const isTrailingDir = entry.path.endsWith("/");
		const rel = stripTrailingSlashes(entry.path);
		if (!rel) continue;
		if (isTrailingDir && entry.code === "U") {
			untrackedDirs.add(rel);
			bumpDirectory(rel, "U");
			continue;
		}
		const existing = fileStatus.get(rel);
		if (!existing || CODE_PRIORITY[entry.code] > CODE_PRIORITY[existing]) {
			fileStatus.set(rel, entry.code);
		}
		bumpDirectory(parentRelativePath(rel), entry.code);
	}

	for (const rawIgnored of parsed.ignoredPaths) {
		const rel = stripTrailingSlashes(rawIgnored);
		if (rel) ignoredSet.add(rel);
	}

	const hasAncestorIn = (set: ReadonlySet<string>, rel: string): boolean => {
		if (set.size === 0) return false;
		let current = rel;
		while (current.length > 0) {
			if (set.has(current)) return true;
			current = parentRelativePath(current);
		}
		return false;
	};

	const fingerprint =
		rawFingerprint ??
		`${normalizedRepoRoot}\n${[...fileStatus.entries()].map(([p, c]) => `${c}:${p}`).join("\n")}\n!${[...ignoredSet].join(",")}`;

	return {
		repoRoot,
		normalizedRepoRoot,
		fingerprint,
		lookup(entryPath: string, isDirectory: boolean): PluginFileExplorerDecoration | null {
			const normalizedEntry = normalizeFsPath(entryPath);
			const rel = relativePathInside(normalizedRepoRoot, normalizedEntry);
			if (!rel) return null;

			const directCode = isDirectory ? (dirStatus.get(rel) ?? fileStatus.get(rel)) : fileStatus.get(rel);
			if (directCode) return CODE_DECORATIONS[directCode];

			if (hasAncestorIn(untrackedDirs, rel)) {
				return CODE_DECORATIONS.U;
			}
			if (hasAncestorIn(ignoredSet, rel)) {
				return IGNORED_DECORATION;
			}
			return null;
		},
	};
}

interface WorkspaceState {
	readonly workspaceRoot: string;
	readonly normalizedRoot: string;
	repoRoot: string | null | undefined;
	index: GitDecorationIndex | null;
	inFlight: Promise<void> | null;
	dirty: boolean;
}

/**
 * Register Git status + `.gitignore` decorations on the host file explorer.
 * Refreshes lazily on first workspace visit and stays current via Git refresh
 * signals and file-explorer change notifications without polling.
 */
export function registerGitFileExplorerDecorations(
	ctx: Pick<PluginContext, "fileExplorer">,
	deps: GitFileExplorerDecorationDeps = {},
): Disposable {
	const resolveRoot = deps.resolveRepoRoot ?? resolveRepoRoot;
	const readStatus = deps.statusPorcelainWithIgnored ?? statusPorcelainWithIgnored;
	const subscribeRefresh = deps.onRefreshSignal ?? onRefreshSignal;
	const debounceMs = deps.debounceMs ?? FILE_CHANGE_DEBOUNCE_MS;

	const workspaces = new Map<string, WorkspaceState>();
	const changeListeners = new Set<(entries?: readonly PluginFileExplorerEntry[]) => void>();
	const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	let disposed = false;

	const notifyChanged = (): void => {
		if (disposed) return;
		for (const listener of changeListeners) listener(undefined);
	};

	const findWorkspaceForPath = (entryPath: string): WorkspaceState | null => {
		const normalizedEntry = normalizeFsPath(entryPath);
		let best: WorkspaceState | null = null;
		for (const state of workspaces.values()) {
			if (relativePathInside(state.normalizedRoot, normalizedEntry) === null) continue;
			if (!best || state.normalizedRoot.length > best.normalizedRoot.length) best = state;
		}
		if (best) return best;

		// Check by resolved repo root as well (covers monorepo subdirectories).
		for (const state of workspaces.values()) {
			if (!state.index) continue;
			if (relativePathInside(state.index.normalizedRepoRoot, normalizedEntry) === null) continue;
			if (!best || state.index.normalizedRepoRoot.length > (best.index?.normalizedRepoRoot.length ?? 0)) {
				best = state;
			}
		}
		return best;
	};

	const ensureWorkspaceState = (workspaceRoot: string): WorkspaceState => {
		const normalizedRoot = normalizeFsPath(workspaceRoot);
		const existing = workspaces.get(normalizedRoot);
		if (existing) return existing;
		const created: WorkspaceState = {
			workspaceRoot,
			normalizedRoot,
			repoRoot: undefined,
			index: null,
			inFlight: null,
			dirty: false,
		};
		workspaces.set(normalizedRoot, created);
		return created;
	};

	const refreshWorkspace = (state: WorkspaceState, recheckRepoRoot = false): void => {
		if (disposed) return;
		if (recheckRepoRoot) state.repoRoot = undefined;
		if (state.inFlight) {
			state.dirty = true;
			return;
		}
		const run = (async () => {
			try {
				if (state.repoRoot === undefined) {
					state.repoRoot = await resolveRoot(state.workspaceRoot);
				}
				if (disposed) return;
				if (!state.repoRoot) {
					const hadIndex = state.index !== null;
					state.index = null;
					if (hadIndex) notifyChanged();
					return;
				}
				const raw = await readStatus(state.repoRoot);
				if (disposed) return;
				const nextIndex = createGitDecorationIndex(state.repoRoot, parseStatusWithIgnored(raw), raw);
				const changed = state.index?.fingerprint !== nextIndex.fingerprint;
				state.index = nextIndex;
				if (changed) notifyChanged();
			} catch {
				// Git may be mid-operation or unavailable; keep the last known decorations.
			} finally {
				state.inFlight = null;
				if (!disposed && state.dirty) {
					state.dirty = false;
					refreshWorkspace(state, false);
				}
			}
		})();
		state.inFlight = run;
	};

	const scheduleWorkspaceRefresh = (state: WorkspaceState): void => {
		if (disposed) return;
		const existingTimer = debounceTimers.get(state.normalizedRoot);
		if (existingTimer) clearTimeout(existingTimer);
		const timer = setTimeout(() => {
			debounceTimers.delete(state.normalizedRoot);
			refreshWorkspace(state, false);
		}, debounceMs);
		debounceTimers.set(state.normalizedRoot, timer);
	};

	const resolveWorkspaceRootForEntry = (entry: PluginFileExplorerEntry): string | null => {
		let roots: readonly { readonly path: string }[] = [];
		try {
			roots = ctx.fileExplorer.getWorkspaceRoots();
		} catch {
			return null;
		}
		const normalizedEntry = normalizeFsPath(entry.path);
		let matched: string | null = null;
		let matchedLen = -1;
		for (const root of roots) {
			const normalizedRoot = normalizeFsPath(root.path);
			if (relativePathInside(normalizedRoot, normalizedEntry) === null) continue;
			if (normalizedRoot.length > matchedLen) {
				matched = root.path;
				matchedLen = normalizedRoot.length;
			}
		}
		return matched;
	};

	const providerRegistration = ctx.fileExplorer.registerDecorationProvider({
		id: "git-status",
		priority: 10,
		onDidChangeDecorations(listener) {
			changeListeners.add(listener);
			return {
				dispose() {
					changeListeners.delete(listener);
				},
			};
		},
		provideDecoration(entry) {
			if (disposed) return null;
			let state = findWorkspaceForPath(entry.path);
			if (!state) {
				const rootPath = resolveWorkspaceRootForEntry(entry);
				if (!rootPath) return null;
				state = ensureWorkspaceState(rootPath);
				refreshWorkspace(state, false);
				return null;
			}
			if (state.repoRoot === undefined && !state.inFlight) {
				refreshWorkspace(state, false);
			}
			return state.index?.lookup(entry.path, entry.isDirectory) ?? null;
		},
	});

	const unsubscribeRefresh = subscribeRefresh(() => {
		if (disposed) return;
		for (const state of workspaces.values()) {
			refreshWorkspace(state, true);
		}
	});

	let fileChangeSubscription: Disposable | null = null;
	try {
		fileChangeSubscription = ctx.fileExplorer.onDidChangeFiles((changes) => {
			if (disposed) return;
			const touched = new Set<WorkspaceState>();
			for (const change of changes) {
				const state = findWorkspaceForPath(change.path);
				if (state) touched.add(state);
				if (change.type === "moved") {
					const oldState = findWorkspaceForPath(change.oldPath);
					if (oldState) touched.add(oldState);
				}
			}
			for (const state of touched) scheduleWorkspaceRefresh(state);
		});
	} catch {
		fileChangeSubscription = null;
	}

	return {
		dispose() {
			if (disposed) return;
			disposed = true;
			for (const timer of debounceTimers.values()) clearTimeout(timer);
			debounceTimers.clear();
			unsubscribeRefresh();
			fileChangeSubscription?.dispose();
			providerRegistration.dispose();
			changeListeners.clear();
			workspaces.clear();
		},
	};
}
