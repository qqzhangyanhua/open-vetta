/**
 * 知识库检索：filter_by_tags 与 listAvailableTags 的落盘实现。
 *
 * 以 frontmatter 为唯一真相源，但通过 wiki 目录 `(path, mtimeMs, size)` 轻量摘要缓存
 * 避免连续检索时重复全盘读文件与解析 YAML；任意页面变更立即自动失效，不产生脏读。
 */

import { resolve } from "node:path";
import { filterByTags, type TagQuery } from "../domain/tag-filter.js";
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

interface CachedQuerySnapshot {
	readonly fingerprint: string;
	readonly livePages: readonly FilteredPage[];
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

async function loadLivePagesCached(root: string): Promise<readonly FilteredPage[]> {
	const key = cacheKey(root);
	const fingerprint = await computeWikiFingerprint(root);
	const cached = queryCache.get(key);
	if (cached && cached.fingerprint === fingerprint) {
		recordStat(key, true);
		return cached.livePages;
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

	if (queryCache.size >= MAX_CACHED_ROOTS && !queryCache.has(key)) {
		const oldestKey = queryCache.keys().next().value;
		if (oldestKey !== undefined) queryCache.delete(oldestKey);
	}
	queryCache.set(key, { fingerprint, livePages });
	return livePages;
}

/** 按标签查询知识库，返回命中页（排除孤儿）。 */
export async function queryByTags(root: string, query: TagQuery): Promise<FilteredPage[]> {
	const live = await loadLivePagesCached(root);
	const matchedIds = new Set(
		filterByTags(
			live.map((p) => ({ id: p.id, tags: p.tags })),
			query,
		),
	);
	return live.filter((p) => matchedIds.has(p.id));
}

export interface TagCount {
	tag: string;
	count: number;
}

/** 列出知识库里所有出现过的标签及各自页数（排除孤儿页），按页数降序、同数按名升序。 */
export async function listAvailableTags(root: string): Promise<TagCount[]> {
	const live = await loadLivePagesCached(root);
	const counts = new Map<string, number>();
	for (const p of live) {
		for (const tag of p.tags) {
			counts.set(tag, (counts.get(tag) ?? 0) + 1);
		}
	}
	return [...counts.entries()]
		.map(([tag, count]) => ({ tag, count }))
		.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
