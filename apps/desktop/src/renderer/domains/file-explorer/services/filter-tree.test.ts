import type { FsEntry } from "@shared/store/atoms";
import { describe, expect, it } from "vitest";
import { filterFileTree } from "./filter-tree";

const ROOT = "/work/open-vetta";

function entry(rel: string, isDirectory = false): FsEntry {
	const name = rel.split("/").pop() ?? rel;
	return { name, path: `${ROOT}/${rel}`, isDirectory, size: 10, modifiedAt: 0 };
}

describe("filterFileTree", () => {
	it("matches multi-token relative paths across unexpanded recursive refs and auto-expands ancestor folders", () => {
		const cache = new Map<string, FsEntry[]>([[ROOT, [entry("apps", true), entry("README.md")]]]);
		const recursiveRefs = [
			{
				name: "BottomPanelHost.tsx",
				path: `${ROOT}/apps/desktop/src/BottomPanelHost.tsx`,
				relativePath: "apps/desktop/src/BottomPanelHost.tsx",
				isDirectory: false,
			},
			{
				name: "ChatView.tsx",
				path: `${ROOT}/apps/desktop/src/ChatView.tsx`,
				relativePath: "apps/desktop/src/ChatView.tsx",
				isDirectory: false,
			},
		];

		const result = filterFileTree({
			rootDir: ROOT,
			cache,
			recursiveRefs,
			query: "desktop bottom",
		});

		expect(result.matchCount).toBe(1);
		expect(result.cache.get(ROOT)?.map((item) => item.name)).toEqual(["apps"]);
		expect(result.cache.get(`${ROOT}/apps`)?.map((item) => item.name)).toEqual(["desktop"]);
		expect(result.cache.get(`${ROOT}/apps/desktop`)?.map((item) => item.name)).toEqual(["src"]);
		expect(result.cache.get(`${ROOT}/apps/desktop/src`)?.map((item) => item.name)).toEqual(["BottomPanelHost.tsx"]);
		expect([...result.expandedDirs]).toEqual(
			expect.arrayContaining([`${ROOT}/apps`, `${ROOT}/apps/desktop`, `${ROOT}/apps/desktop/src`]),
		);
	});

	it("respects visibility predicate and returns empty root list when nothing matches", () => {
		const cache = new Map<string, FsEntry[]>([[ROOT, [entry(".env"), entry("index.ts")]]]);
		const hiddenFiltered = filterFileTree({
			rootDir: ROOT,
			cache,
			query: "env",
			isVisible: (path) => !path.endsWith(".env"),
		});
		expect(hiddenFiltered.matchCount).toBe(0);
		expect(hiddenFiltered.cache.get(ROOT)).toEqual([]);
	});
});
