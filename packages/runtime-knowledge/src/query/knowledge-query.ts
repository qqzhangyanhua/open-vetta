/**
 * 知识库检索：filter_by_tags 与 listAvailableTags 的落盘实现。
 *
 * 以 frontmatter 为唯一真相源，但通过 wiki 目录 `(path, mtimeMs, size)` 轻量摘要缓存
 * 避免连续检索时重复全盘读文件与解析 YAML；任意页面变更立即自动失效，不产生脏读。
 */

import { resolve } from "node:path";
import type { TagQuery } from "../domain/tag-filter.js";
import { computeWikiFingerprint, scanWikiPages } from "../storage/file-knowledge-store.js";

export interface FilteredPage {
	id: string;
	path: string;
	title: string;
	summary: string;
	tags: string[];
}

export interface KnowledgeQueryCacheStats {
	readonly hits: number;
	readonly misses: number;
}

export interface TagCount {
	tag: string;
	count: number;
}

interface CachedQuerySnapshot {
	readonly fingerprint: string;
	readonly livePages: readonly FilteredPage[];
	readonly invertedIndex: ReadonlyMap<string, readonly number[]>;
	readonly tagCounts: readonly TagCount[];
}

const MAX_CACHED_ROOTS = 8;
const queryCache = new Map<string, CachedQuerySnapshot>();
const cacheStats = new Map<string, { hits: number; misses: number }>();

function cacheKey(root: string): string {
	return resolve(root);
}

function recordStat(key: string, hit: boolean): void {
	let stats = cacheStats.get(key);
	if (!stats) {
		stats = { hits: 0, misses: 0 };
		cacheStats.set(key, stats);
	}
	if (hit) stats.hits += 1;
	else stats.misses += 1;
}

export function clearKnowledgeQueryCache(): void {
	queryCache.clear();
	cacheStats.clear();
}

export function getKnowledgeQueryCacheStats(root: string): KnowledgeQueryCacheStats {
	const stats = cacheStats.get(cacheKey(root));
	return stats ? { hits: stats.hits, misses: stats.misses } : { hits: 0, misses: 0 };
}

function buildSnapshotIndex(livePages: readonly FilteredPage[]): {
	readonly invertedIndex: ReadonlyMap<string, readonly number[]>;
	readonly tagCounts: readonly TagCount[];
} {
	const inverted = new Map<string, number[]>();
	const counts = new Map<string, number>();
	for (let index = 0; index < livePages.length; index += 1) {
		const page = livePages[index]!;
		const seenForPage = new Set<string>();
		for (const tag of page.tags) {
			counts.set(tag, (counts.get(tag) ?? 0) + 1);
			if (seenForPage.has(tag)) continue;
			seenForPage.add(tag);
			let list = inverted.get(tag);
			if (!list) {
				list = [];
				inverted.set(tag, list);
			}
			list.push(index);
		}
	}
	const tagCounts: TagCount[] = [...counts.entries()]
		.map(([tag, count]) => ({ tag, count }))
		.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
	return { invertedIndex: inverted, tagCounts };
}

async function loadQuerySnapshotCached(root: string): Promise<CachedQuerySnapshot> {
	const key = cacheKey(root);
	const fingerprint = await computeWikiFingerprint(root);
	const cached = queryCache.get(key);
	if (cached && cached.fingerprint === fingerprint) {
		recordStat(key, true);
		return cached;
	}

	recordStat(key, false);
	const { pages } = await scanWikiPages(root);
	const livePages: FilteredPage[] = pages
		.filter((p) => p.frontmatter.orphaned_at == null)
		.map((p) => ({
			id: p.frontmatter.id,
			path: p.path,
			title: p.frontmatter.title,
			summary: p.frontmatter.summary,
			tags: p.frontmatter.tags,
		}));
	const { invertedIndex, tagCounts } = buildSnapshotIndex(livePages);
	const snapshot: CachedQuerySnapshot = { fingerprint, livePages, invertedIndex, tagCounts };

	if (queryCache.size >= MAX_CACHED_ROOTS && !queryCache.has(key)) {
		const oldestKey = queryCache.keys().next().value;
		if (oldestKey !== undefined) queryCache.delete(oldestKey);
	}
	queryCache.set(key, snapshot);
	return snapshot;
}

/** 按标签查询知识库，利用内存倒排索引返回命中页（排除孤儿，保持顺序）。 */
export async function queryByTags(root: string, query: TagQuery): Promise<FilteredPage[]> {
	const { livePages, invertedIndex } = await loadQuerySnapshotCached(root);
	const all = query.all ?? [];
	const any = query.any ?? [];
	const none = query.none ?? [];

	let candidateIndices: number[] | undefined;

	if (all.length > 0) {
		const postings = all.map((tag) => invertedIndex.get(tag));
		if (postings.some((list) => !list || list.length === 0)) return [];
		const sortedPostings = (postings as (readonly number[])[]).sort((a, b) => a.length - b.length);
		let current = new Set(sortedPostings[0]!);
		for (let i = 1; i < sortedPostings.length; i += 1) {
			const next = new Set<number>();
			for (const idx of sortedPostings[i]!) {
				if (current.has(idx)) next.add(idx);
			}
			current = next;
			if (current.size === 0) return [];
		}
		candidateIndices = [...current].sort((a, b) => a - b);
	}

	if (any.length > 0) {
		const unionSet = new Set<number>();
		for (const tag of any) {
			const list = invertedIndex.get(tag);
			if (!list) continue;
			for (const idx of list) unionSet.add(idx);
		}
		if (unionSet.size === 0) return [];
		candidateIndices = candidateIndices
			? candidateIndices.filter((idx) => unionSet.has(idx))
			: [...unionSet].sort((a, b) => a - b);
	}

	let excluded: Set<number> | undefined;
	if (none.length > 0) {
		excluded = new Set<number>();
		for (const tag of none) {
			const list = invertedIndex.get(tag);
			if (!list) continue;
			for (const idx of list) excluded.add(idx);
		}
	}

	if (candidateIndices === undefined) {
		if (!excluded || excluded.size === 0) return [...livePages];
		const out: FilteredPage[] = [];
		for (let idx = 0; idx < livePages.length; idx += 1) {
			if (!excluded.has(idx)) out.push(livePages[idx]!);
		}
		return out;
	}

	const out: FilteredPage[] = [];
	for (const idx of candidateIndices) {
		if (excluded?.has(idx)) continue;
		out.push(livePages[idx]!);
	}
	return out;
}

/** 列出知识库里所有出现过的标签及各自页数（排除孤儿页），按页数降序、同数按名升序。 */
export async function listAvailableTags(root: string): Promise<TagCount[]> {
	const snapshot = await loadQuerySnapshotCached(root);
	return snapshot.tagCounts.map((item) => ({ ...item }));
}
