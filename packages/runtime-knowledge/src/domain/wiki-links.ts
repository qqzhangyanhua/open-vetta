/**
 * Wiki 正文 `[[id]]` 跨页引用提取与反链/断链分析（纯函数）。
 *
 * 孤儿回收为确定性工程动作，不经过 LLM；此模块在零 Token 成本下提供反链索引与断链诊断。
 */

export interface WikiLinkSource {
	readonly id: string;
	readonly path: string;
	readonly orphaned_at: string | null;
	readonly body: string;
}

export interface BrokenWikiLink {
	readonly sourceId: string;
	readonly sourcePath: string;
	readonly targetId: string;
}

export interface WikiLinkGraph {
	/** 目标页 id → 引用它的活跃页 id 列表（排序去重）。 */
	readonly backlinks: Record<string, string[]>;
	/** 活跃页指向不存在或已标孤儿目标页的引用清单。 */
	readonly brokenLinks: BrokenWikiLink[];
}

const FENCED_CODE_RE = /^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const WIKI_LINK_RE = /\[\[([a-zA-Z0-9_-]+)\]\]/g;

/** 从 Markdown 正文提取去重保序的 `[[id]]` 引用，跳过围栏代码块与行内代码。 */
export function extractWikiLinkIds(body: string): string[] {
	const stripped = body.replace(FENCED_CODE_RE, "").replace(INLINE_CODE_RE, "");
	const seen = new Set<string>();
	const ids: string[] = [];
	for (const match of stripped.matchAll(WIKI_LINK_RE)) {
		const id = match[1];
		if (!id || seen.has(id)) continue;
		seen.add(id);
		ids.push(id);
	}
	return ids;
}

/** 分析一组 wiki 页的活跃反链图谱与断链清单。 */
export function analyzeWikiLinks(pages: readonly WikiLinkSource[]): WikiLinkGraph {
	const livePages = pages.filter((page) => page.orphaned_at == null);
	const liveIds = new Set(livePages.map((page) => page.id));
	const backlinkSets = new Map<string, Set<string>>();
	const brokenLinks: BrokenWikiLink[] = [];

	for (const page of livePages) {
		for (const targetId of extractWikiLinkIds(page.body)) {
			if (!liveIds.has(targetId)) {
				brokenLinks.push({ sourceId: page.id, sourcePath: page.path, targetId });
				continue;
			}
			let sources = backlinkSets.get(targetId);
			if (!sources) {
				sources = new Set<string>();
				backlinkSets.set(targetId, sources);
			}
			sources.add(page.id);
		}
	}

	const backlinks: Record<string, string[]> = {};
	for (const targetId of [...backlinkSets.keys()].sort()) {
		backlinks[targetId] = [...(backlinkSets.get(targetId) as Set<string>)].sort();
	}
	brokenLinks.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath) || a.targetId.localeCompare(b.targetId));
	return { backlinks, brokenLinks };
}
