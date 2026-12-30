// @vitest-environment jsdom

import type { ILink } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import {
	createTerminalFilePathLinkProvider,
	createTerminalOscLinkHandler,
	createTerminalWebLinkHandler,
	findTerminalFilePathMatches,
	parseTerminalLinkTarget,
	type TerminalLinkBufferCellLike,
	type TerminalLinkBufferHost,
	type TerminalLinkBufferLineLike,
	type TerminalLinkTarget,
} from "./terminal-links";

function createFakeBufferLine(
	text: string,
	options?: { readonly isWrapped?: boolean; readonly trailingEmptyCells?: number },
): TerminalLinkBufferLineLike {
	const cells: Array<{ readonly chars: string; readonly width: number }> = [];
	for (const char of text) {
		// 简单按 CJK 区间模拟宽度 2，匹配 xterm Unicode11 行为。
		const code = char.codePointAt(0) ?? 0;
		const wide = code >= 0x2e80 && code <= 0x9fff;
		cells.push({ chars: char, width: wide ? 2 : 1 });
		if (wide) cells.push({ chars: "", width: 0 });
	}
	for (let i = 0; i < (options?.trailingEmptyCells ?? 0); i += 1) {
		cells.push({ chars: "", width: 1 });
	}
	return {
		isWrapped: options?.isWrapped === true,
		length: cells.length,
		getCell(x: number): TerminalLinkBufferCellLike | undefined {
			const cell = cells[x];
			if (!cell) return undefined;
			return {
				getWidth: () => cell.width,
				getChars: () => cell.chars,
			};
		},
	};
}

function createFakeBufferHost(
	lines: readonly TerminalLinkBufferLineLike[],
	hasSelection = () => false,
): TerminalLinkBufferHost {
	return {
		buffer: {
			active: {
				getLine: (y: number) => lines[y],
				getNullCell: () => ({ getWidth: () => 0, getChars: () => "" }),
			},
		},
		hasSelection,
	};
}

function createMouseEvent(options?: { readonly button?: number; readonly altKey?: boolean }): MouseEvent {
	return new MouseEvent("mouseup", {
		button: options?.button ?? 0,
		altKey: options?.altKey ?? false,
	});
}

describe("parseTerminalLinkTarget", () => {
	it.each<{ readonly input: string; readonly expected: TerminalLinkTarget | null }>([
		{
			input: "file:///Users/dev/open-vetta/docs/plugins.md",
			expected: { kind: "file", path: "/Users/dev/open-vetta/docs/plugins.md" },
		},
		{
			input: "file:///Users/dev/my%20repo/%E6%96%87%E6%A1%A3.md",
			expected: { kind: "file", path: "/Users/dev/my repo/文档.md" },
		},
		{
			input: "file://localhost/Users/dev/open-vetta/src/app.ts#L42-L50",
			expected: { kind: "file", path: "/Users/dev/open-vetta/src/app.ts", line: 42, endLine: 50 },
		},
		{
			input: "file:///Users/dev/open-vetta/src/app.ts:42:10",
			expected: { kind: "file", path: "/Users/dev/open-vetta/src/app.ts", line: 42, column: 10 },
		},
		{
			input: "file:///C:/Users/dev/open-vetta/src/app.ts#L12C4",
			expected: { kind: "file", path: "C:/Users/dev/open-vetta/src/app.ts", line: 12, column: 4 },
		},
		{
			input: "https://example.com/docs?page=1#intro",
			expected: { kind: "url", url: "https://example.com/docs?page=1#intro" },
		},
		{
			input: "http://localhost:5173/dashboard",
			expected: { kind: "url", url: "http://localhost:5173/dashboard" },
		},
		{
			input: "mailto:dev@example.com",
			expected: { kind: "url", url: "mailto:dev@example.com" },
		},
		{
			input: "apps/desktop/src/App.tsx:133-194",
			expected: { kind: "file", path: "apps/desktop/src/App.tsx", line: 133, endLine: 194 },
		},
		{
			input: "src/foo.ts(42,10)",
			expected: { kind: "file", path: "src/foo.ts", line: 42, column: 10 },
		},
		{
			input: "C:\\work\\repo\\src\\index.ts:9",
			expected: { kind: "file", path: "C:\\work\\repo\\src\\index.ts", line: 9 },
		},
		{
			input: "README.md:12",
			expected: { kind: "file", path: "README.md", line: 12 },
		},
		{
			input: "javascript:alert(1)",
			expected: null,
		},
		{
			input: "data:text/html,<script>alert(1)</script>",
			expected: null,
		},
		{
			input: "file://remote-host/share/secret.txt",
			expected: null,
		},
		{
			input: "file:///",
			expected: null,
		},
	])("parses $input", ({ input, expected }) => {
		expect(parseTerminalLinkTarget(input)).toEqual(expected);
	});
});

describe("findTerminalFilePathMatches", () => {
	it.each<{
		readonly line: string;
		readonly expected: ReadonlyArray<{
			readonly raw: string;
			readonly path: string;
			readonly line?: number;
			readonly endLine?: number;
			readonly column?: number;
		}>;
	}>([
		{
			line: "  apps/desktop/src/renderer/domains/conversation/components/chat-view/DefaultChatView.tsx:133-194",
			expected: [
				{
					raw: "apps/desktop/src/renderer/domains/conversation/components/chat-view/DefaultChatView.tsx:133-194",
					path: "apps/desktop/src/renderer/domains/conversation/components/chat-view/DefaultChatView.tsx",
					line: 133,
					endLine: 194,
				},
			],
		},
		{
			line: "Error in ./src/index.ts:42:10 and ../README.md.",
			expected: [
				{ raw: "./src/index.ts:42:10", path: "./src/index.ts", line: 42, column: 10 },
				{ raw: "../README.md", path: "../README.md" },
			],
		},
		{
			line: "See (/Users/dev/open-vetta/AGENTS.md) or C:\\work\\app.ts:8:2",
			expected: [
				{ raw: "/Users/dev/open-vetta/AGENTS.md", path: "/Users/dev/open-vetta/AGENTS.md" },
				{ raw: "C:\\work\\app.ts:8:2", path: "C:\\work\\app.ts", line: 8, column: 2 },
			],
		},
		{
			line: "TS2322: src/utils/format.ts(18,5) failed, check `package.json` and Dockerfile.",
			expected: [
				{ raw: "src/utils/format.ts(18,5)", path: "src/utils/format.ts", line: 18, column: 5 },
				{ raw: "package.json", path: "package.json" },
				{ raw: "Dockerfile", path: "Dockerfile" },
			],
		},
		{
			line: "Plain file uri: file:///Users/dev/open-vetta/docs/plugins.md#L20",
			expected: [
				{
					raw: "file:///Users/dev/open-vetta/docs/plugins.md#L20",
					path: "/Users/dev/open-vetta/docs/plugins.md",
					line: 20,
				},
			],
		},
		{
			line: "查看 .agents/skills/vetta-testing/SKILL.md 与 apps/desktop/.gitignore。",
			expected: [
				{ raw: ".agents/skills/vetta-testing/SKILL.md", path: ".agents/skills/vetta-testing/SKILL.md" },
				{ raw: "apps/desktop/.gitignore", path: "apps/desktop/.gitignore" },
			],
		},
		{
			line: "打开README.md:12或DefaultChatView.tsx:133-194",
			expected: [
				{ raw: "README.md:12", path: "README.md", line: 12 },
				{ raw: "DefaultChatView.tsx:133-194", path: "DefaultChatView.tsx", line: 133, endLine: 194 },
			],
		},
	])("extracts file paths from $line", ({ line, expected }) => {
		const actual = findTerminalFilePathMatches(line).map((match) => ({
			raw: match.raw,
			path: match.target.path,
			...(match.target.line !== undefined ? { line: match.target.line } : {}),
			...(match.target.endLine !== undefined ? { endLine: match.target.endLine } : {}),
			...(match.target.column !== undefined ? { column: match.target.column } : {}),
		}));
		expect(actual).toEqual(expected);
	});

	it("ignores HTTP URLs, git branches, MIME types, dates, scoped packages, and JS property accesses", () => {
		const noisyLine = [
			"https://github.com/org/repo/blob/main/src/app.ts",
			"feat/multi-agent",
			"origin/main",
			"perf/desktop-pack-size",
			"/api/v1/sessions",
			"application/json",
			"dark/light",
			"2026/12/30",
			"3/4",
			"@vetta-org/theme-ui/activity",
			"console.log",
			"process.env",
			"entry.path",
			"v1.2.3",
			"github.com",
		].join(" ");
		expect(findTerminalFilePathMatches(noisyLine)).toEqual([]);
	});
});

describe("xterm link handlers and provider", () => {
	it("aligns CJK wide-character columns and multi-row wrapped file paths accurately", () => {
		const activated: Array<{ readonly target: TerminalLinkTarget; readonly alternate: boolean }> = [];
		const lines = [
			// "查看 " => 宽字符 '查'(1-2) + '看'(3-4) + ' '(5) => "src/a.ts" 在列 6..13
			createFakeBufferLine("查看 src/a.ts 结束"),
			// 长路径在两行间折行：第 2 行 "  apps/desktop/src/" (列 3..19)，第 3 行折行 "App.tsx:42" (列 1..10)
			createFakeBufferLine("  apps/desktop/src/", { trailingEmptyCells: 1 }),
			createFakeBufferLine("App.tsx:42 完", { isWrapped: true }),
		];
		const host = createFakeBufferHost(lines);
		const provider = createTerminalFilePathLinkProvider(host, () => (target, event) => {
			activated.push({ target, alternate: event.alternate === true });
		});

		let row1Links: ILink[] | undefined;
		provider.provideLinks(1, (links) => {
			row1Links = links;
		});
		expect(row1Links).toHaveLength(1);
		expect(row1Links?.[0]?.text).toBe("src/a.ts");
		expect(row1Links?.[0]?.range).toEqual({
			start: { x: 6, y: 1 },
			end: { x: 13, y: 1 },
		});

		let row3Links: ILink[] | undefined;
		provider.provideLinks(3, (links) => {
			row3Links = links;
		});
		expect(row3Links).toHaveLength(1);
		expect(row3Links?.[0]?.text).toBe("apps/desktop/src/App.tsx:42");
		expect(row3Links?.[0]?.range).toEqual({
			start: { x: 3, y: 2 },
			end: { x: 10, y: 3 },
		});

		row3Links?.[0]?.activate(createMouseEvent(), "apps/desktop/src/App.tsx:42");
		expect(activated).toEqual([
			{
				target: { kind: "file", path: "apps/desktop/src/App.tsx", line: 42 },
				alternate: false,
			},
		]);
	});

	it("enables non-HTTP OSC 8 file links while blocking dangerous protocols, right-clicks, and drag selections", () => {
		const activated: Array<{ readonly target: TerminalLinkTarget; readonly alternate: boolean }> = [];
		let selected = false;
		const oscHandler = createTerminalOscLinkHandler(
			() => (target, event) => activated.push({ target, alternate: event.alternate === true }),
			() => selected,
		);
		const webHandler = createTerminalWebLinkHandler(
			() => (target, event) => activated.push({ target, alternate: event.alternate === true }),
			() => selected,
		);

		expect(oscHandler.allowNonHttpProtocols).toBe(true);

		const dummyRange = { start: { x: 1, y: 1 }, end: { x: 10, y: 1 } };
		oscHandler.activate(createMouseEvent(), "file:///Users/dev/open-vetta/docs/plugins.md", dummyRange);
		oscHandler.activate(createMouseEvent(), "javascript:alert(1)", dummyRange);
		oscHandler.activate(createMouseEvent({ button: 2 }), "file:///Users/dev/open-vetta/README.md", dummyRange);
		webHandler(createMouseEvent({ altKey: true }), "https://example.com/docs");

		selected = true;
		oscHandler.activate(createMouseEvent(), "file:///Users/dev/open-vetta/AGENTS.md", dummyRange);
		webHandler(createMouseEvent(), "https://example.com/ignored");

		expect(activated).toEqual([
			{ target: { kind: "file", path: "/Users/dev/open-vetta/docs/plugins.md" }, alternate: false },
			{ target: { kind: "url", url: "https://example.com/docs" }, alternate: true },
		]);
	});
});
