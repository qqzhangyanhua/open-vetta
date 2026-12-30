import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { selectTerminalRenderer } from "./select-terminal-renderer";
import { buildTerminalTheme } from "./terminal-theme";

function reader(values: Record<string, string>) {
	return (name: string) => values[name] ?? "";
}

describe("buildTerminalTheme", () => {
	it("把 token 解析成具体色值（xterm 不认 var()）", () => {
		const theme = buildTerminalTheme(
			reader({ "--background": "rgb(1, 2, 3)", "--foreground": "rgb(4, 5, 6)", "--term-red": "rgb(9, 9, 9)" }),
		);

		expect(theme.background).toBe("rgb(1, 2, 3)");
		expect(theme.foreground).toBe("rgb(4, 5, 6)");
		expect(theme.red).toBe("rgb(9, 9, 9)");
	});

	it("变量缺失时用 fallback，而不是留空让 xterm 用自带配色", () => {
		const theme = buildTerminalTheme(reader({}));

		expect(theme.background).toBeTruthy();
		expect(theme.brightWhite).toBeTruthy();
		expect(theme.blue).toBeTruthy();
		expect(theme.selectionBackground).toBe("rgba(122, 162, 247, 0.3)");
	});

	it("浅色默认主题的选区向 xterm 提供可解析的透明色，并保持文字可读", () => {
		const theme = buildTerminalTheme(
			reader({
				"--background": "rgb(255, 255, 255)",
				"--foreground": "rgb(0, 0, 0)",
				"--primary": "rgb(0, 0, 0)",
			}),
		);

		expect(theme.cursor).toBe("rgb(0, 0, 0)");
		expect(theme.selectionBackground).toBe("rgba(0, 0, 0, 0.3)");
		expect(theme.selectionForeground).toBe("rgb(0, 0, 0)");
	});

	it("解析出完整 16 色，缺一个都会让部分输出失色", () => {
		const theme = buildTerminalTheme(reader({}));
		const ansi = [
			theme.black,
			theme.red,
			theme.green,
			theme.yellow,
			theme.blue,
			theme.magenta,
			theme.cyan,
			theme.white,
			theme.brightBlack,
			theme.brightRed,
			theme.brightGreen,
			theme.brightYellow,
			theme.brightBlue,
			theme.brightMagenta,
			theme.brightCyan,
			theme.brightWhite,
		];

		expect(ansi.filter(Boolean)).toHaveLength(16);
	});

	it("允许叠加从外部终端导入的自定义色板，未指定的颜色继续回落到应用主题", () => {
		const theme = buildTerminalTheme(
			reader({ "--background": "#ffffff", "--foreground": "#000000", "--term-blue": "#0000ff" }),
			{ background: "#1a1b26", cursor: "#7aa2f7", red: "#f7768e" },
		);

		expect(theme.background).toBe("#1a1b26");
		expect(theme.foreground).toBe("#000000");
		expect(theme.cursor).toBe("#7aa2f7");
		expect(theme.red).toBe("#f7768e");
		expect(theme.blue).toBe("#0000ff");
	});
});

describe("selectTerminalRenderer", () => {
	it("只有当前活动格用 WebGL，避免多开终端互相踢掉上下文", () => {
		const base = { hasWebgl2: true, hardwareAccelerated: true };

		expect(selectTerminalRenderer({ ...base, isActiveLeaf: true })).toBe("webgl");
		expect(selectTerminalRenderer({ ...base, isActiveLeaf: false })).toBe("dom");
	});

	it("拿不到 webgl2 或关了硬件加速时一律 DOM，不走已停更的 canvas addon", () => {
		expect(selectTerminalRenderer({ hasWebgl2: false, hardwareAccelerated: true, isActiveLeaf: true })).toBe("dom");
		expect(selectTerminalRenderer({ hasWebgl2: true, hardwareAccelerated: false, isActiveLeaf: true })).toBe("dom");
	});

	it("终端实现不再加载只兼容 xterm 5 的 canvas addon，关闭时才不会读到 undefined 的 onShowLinkUnderline", () => {
		const dir = dirname(fileURLToPath(import.meta.url));
		const surface = readFileSync(join(dir, "TerminalSurface.tsx"), "utf8");
		const manifest = JSON.parse(readFileSync(join(dir, "../../../../../package.json"), "utf8")) as {
			dependencies?: Record<string, string>;
		};

		expect(surface).not.toContain("@xterm/addon-canvas");
		expect(surface).not.toContain("CanvasAddon");
		expect(manifest.dependencies?.["@xterm/addon-canvas"]).toBeUndefined();
	});
});
