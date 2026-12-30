import type { ITheme } from "@xterm/xterm";
import type { TerminalColorPalette } from "@/shared/terminal-appearance";

/**
 * 把 CSS token 折算成 xterm 的主题，并支持叠加用户从 Ghostty/Kitty/Warp 导入的自定义配色。
 *
 * xterm 只吃具体色值，不认 `var(--x)`，所以必须在挂载时解析一次，并在明暗切换或
 * 外观配置更新后重新解析。缺失的变量走 fallback 而不是留空——留空会让 xterm 用它自己的默认配色，
 * 表现为终端配色和应用整体脱节。
 */

export type CssVariableReader = (name: string) => string;

const FALLBACKS: Record<string, string> = {
	"--background": "#14161e",
	"--foreground": "#dce0ea",
	"--primary": "#7aa2f7",
	"--muted-foreground": "#8b91a1",
	"--term-black": "#2d303a",
	"--term-red": "#ed7676",
	"--term-green": "#81c784",
	"--term-yellow": "#e5c07b",
	"--term-blue": "#7aa2f7",
	"--term-magenta": "#bb9af7",
	"--term-cyan": "#7dcfff",
	"--term-white": "#c0c5d1",
	"--term-bright-black": "#5a5f6e",
	"--term-bright-red": "#f79191",
	"--term-bright-green": "#9ed8a1",
	"--term-bright-yellow": "#efd296",
	"--term-bright-blue": "#97b8ff",
	"--term-bright-magenta": "#cdb4fa",
	"--term-bright-cyan": "#a0dfff",
	"--term-bright-white": "#e6eaf3",
};

function readColor(read: CssVariableReader, name: string): string {
	const value = read(name).trim();
	return value || (FALLBACKS[name] ?? "#000000");
}

function withOpacity(color: string, opacity: number): string {
	if (color.startsWith("rgb")) {
		const channels = color
			.match(/\d+(?:\.\d+)?/g)
			?.slice(0, 3)
			.map(Number);
		if (channels?.length === 3 && channels.every((channel) => channel >= 0 && channel <= 255)) {
			return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${opacity})`;
		}
	}

	const hex = color.match(/^#([\da-f]{3,8})$/i)?.[1];
	if (hex && [3, 4, 6, 8].includes(hex.length)) {
		const channelWidth = hex.length <= 4 ? 1 : 2;
		const channels = [0, 1, 2].map((index) => {
			const value = hex.slice(index * channelWidth, (index + 1) * channelWidth);
			return Number.parseInt(channelWidth === 1 ? value.repeat(2) : value, 16);
		});
		return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${opacity})`;
	}

	return withOpacity(FALLBACKS["--primary"], opacity);
}

export function buildTerminalTheme(read: CssVariableReader, palette?: TerminalColorPalette): ITheme {
	const background = palette?.background ?? readColor(read, "--background");
	const foreground = palette?.foreground ?? readColor(read, "--foreground");
	const primary = readColor(read, "--primary");
	const cursor = palette?.cursor ?? primary;
	return {
		background,
		foreground,
		cursor,
		cursorAccent: background,
		// xterm 会把 color-mix() 里的 rgb() 误当成不透明色，mono 浅色主题因此会画出纯黑选区。
		selectionBackground: palette?.selectionBackground ?? withOpacity(cursor, 0.3),
		selectionForeground: foreground,
		black: palette?.black ?? readColor(read, "--term-black"),
		red: palette?.red ?? readColor(read, "--term-red"),
		green: palette?.green ?? readColor(read, "--term-green"),
		yellow: palette?.yellow ?? readColor(read, "--term-yellow"),
		blue: palette?.blue ?? readColor(read, "--term-blue"),
		magenta: palette?.magenta ?? readColor(read, "--term-magenta"),
		cyan: palette?.cyan ?? readColor(read, "--term-cyan"),
		white: palette?.white ?? readColor(read, "--term-white"),
		brightBlack: palette?.brightBlack ?? readColor(read, "--term-bright-black"),
		brightRed: palette?.brightRed ?? readColor(read, "--term-bright-red"),
		brightGreen: palette?.brightGreen ?? readColor(read, "--term-bright-green"),
		brightYellow: palette?.brightYellow ?? readColor(read, "--term-bright-yellow"),
		brightBlue: palette?.brightBlue ?? readColor(read, "--term-bright-blue"),
		brightMagenta: palette?.brightMagenta ?? readColor(read, "--term-bright-magenta"),
		brightCyan: palette?.brightCyan ?? readColor(read, "--term-bright-cyan"),
		brightWhite: palette?.brightWhite ?? readColor(read, "--term-bright-white"),
	};
}

export function createDocumentCssVariableReader(element: Element): CssVariableReader {
	const style = getComputedStyle(element);
	return (name) => style.getPropertyValue(name);
}
