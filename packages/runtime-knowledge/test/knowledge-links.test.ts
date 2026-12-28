import { describe, expect, it } from "vitest";
import { analyzeWikiLinks, extractWikiLinkIds } from "../src/index.js";

describe("wiki [[id]] links and broken link detection", () => {
	it("extracts unique [[id]] references while ignoring fenced and inline code", () => {
		const body = [
			"参考 [[page-a]] 与 [[page-b]]，重复引用 [[page-a]]。",
			"行内代码 `[[ignored-inline]]` 不应计入。",
			"```md",
			"[[ignored-fenced]]",
			"```",
			"末尾引用 [[page_c-1]]。",
		].join("\n");

		expect(extractWikiLinkIds(body)).toEqual(["page-a", "page-b", "page_c-1"]);
	});

	it("builds backlinks for live pages and reports broken links to deleted or orphaned targets", () => {
		const graph = analyzeWikiLinks([
			{
				id: "page-a",
				path: "a.md",
				orphaned_at: null,
				body: "关联 [[page-b]] 和已删页 [[deleted-id]] 以及孤儿 [[orphan-id]]。",
			},
			{
				id: "page-b",
				path: "b.md",
				orphaned_at: null,
				body: "回到 [[page-a]]。",
			},
			{
				id: "orphan-id",
				path: "orphan.md",
				orphaned_at: "2026-06-22T00:00:00.000Z",
				body: "孤儿引用 [[page-a]] 不应计入活跃反链。",
			},
		]);

		expect(graph.backlinks).toEqual({
			"page-a": ["page-b"],
			"page-b": ["page-a"],
		});
		expect(graph.brokenLinks).toEqual([
			{ sourceId: "page-a", sourcePath: "a.md", targetId: "deleted-id" },
			{ sourceId: "page-a", sourcePath: "a.md", targetId: "orphan-id" },
		]);
	});
});
