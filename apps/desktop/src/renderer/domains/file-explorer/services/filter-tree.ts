import { isSubPath, pathBasename, pathDirname } from "@shared/lib/utils";
import type { FsEntry } from "@shared/store/atoms";

export interface FileTreeFilterIndexRef {
	readonly name: string;
	readonly path: string;
	readonly isDirectory?: boolean;
}

export interface FilterFileTreeInput {
	readonly rootDir: string;
	readonly cache: ReadonlyMap<string, readonly FsEntry[]>;
	readonly recursiveRefs?: readonly FileTreeFilterIndexRef[] | null;
	readonly query: string;
	readonly isVisible?: (path: string) => boolean;
}

export interface FilterFileTreeResult {
	readonly cache: Map<string, FsEntry[]>;
	readonly expandedDirs: Set<string>;
	readonly matchCount: number;
}

function normalizePath(path: string): string {
	const slash = path.replace(/\\/g, "/").replace(/\/+$/, "");
	return slash.length === 0 ? "/" : slash;
}

function relativeToRoot(rootNormalized: string, targetPath: string): string {
	const normalized = normalizePath(targetPath);
	if (normalized === rootNormalized) return "";
	const prefix = rootNormalized === "/" ? "/" : `${rootNormalized}/`;
	return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized;
}

function matchesTokens(relativePath: string, tokens: readonly string[]): boolean {
	const haystack = relativePath.toLowerCase();
	return tokens.every((token) => haystack.includes(token));
}

function sortEntries(entries: FsEntry[]): FsEntry[] {
	return entries.sort((left, right) => {
		if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1;
		return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
	});
}

/**
 * Filter a file tree by workspace-relative path tokens (case-insensitive).
 * Merges already-loaded `cache` with optional `recursiveRefs` so files inside
 * unexpanded folders are discoverable, synthesizes missing ancestor directory
 * nodes, and auto-expands every ancestor along a matched branch.
 */
export function filterFileTree({
	rootDir,
	cache,
	recursiveRefs,
	query,
	isVisible,
}: FilterFileTreeInput): FilterFileTreeResult {
	const tokens = query
		.trim()
		.toLowerCase()
		.split(/\s+/)
		.filter((token) => token.length > 0);
	if (tokens.length === 0) {
		return {
			cache: new Map([...cache].map(([dir, entries]) => [dir, [...entries]])),
			expandedDirs: new Set(),
			matchCount: 0,
		};
	}

	const rootNormalized = normalizePath(rootDir);
	const allByPath = new Map<string, FsEntry>();
	for (const entries of cache.values()) {
		for (const entry of entries) {
			if (isVisible && !isVisible(entry.path)) continue;
			allByPath.set(entry.path, entry);
		}
	}
	for (const ref of recursiveRefs ?? []) {
		if (!ref.path || allByPath.has(ref.path)) continue;
		if (!isSubPath(ref.path, rootDir)) continue;
		if (isVisible && !isVisible(ref.path)) continue;
		allByPath.set(ref.path, {
			name: ref.name || pathBasename(ref.path),
			path: ref.path,
			isDirectory: ref.isDirectory === true,
			size: 0,
			modifiedAt: 0,
		});
	}

	const includedByPath = new Map<string, FsEntry>();
	const expandedDirs = new Set<string>();
	let matchCount = 0;

	const ensureAncestors = (entryPath: string): void => {
		let parent = pathDirname(entryPath);
		while (parent && parent !== rootDir && isSubPath(parent, rootDir)) {
			expandedDirs.add(parent);
			if (!includedByPath.has(parent)) {
				const existing = allByPath.get(parent);
				includedByPath.set(
					parent,
					existing ?? {
						name: pathBasename(parent),
						path: parent,
						isDirectory: true,
						size: 0,
						modifiedAt: 0,
					},
				);
			}
			const next = pathDirname(parent);
			if (next === parent) break;
			parent = next;
		}
	};

	for (const entry of allByPath.values()) {
		const rel = relativeToRoot(rootNormalized, entry.path);
		if (!rel || !matchesTokens(rel, tokens)) continue;
		matchCount += 1;
		includedByPath.set(entry.path, entry);
		ensureAncestors(entry.path);
	}

	const filteredCache = new Map<string, FsEntry[]>();
	filteredCache.set(rootDir, []);
	for (const entry of includedByPath.values()) {
		const parent = pathDirname(entry.path);
		if (parent !== rootDir && !isSubPath(parent, rootDir)) continue;
		const list = filteredCache.get(parent) ?? [];
		list.push(entry);
		filteredCache.set(parent, list);
	}
	for (const [dir, entries] of filteredCache) {
		filteredCache.set(dir, sortEntries(entries));
	}

	return {
		cache: filteredCache,
		expandedDirs,
		matchCount,
	};
}
