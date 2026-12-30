export const TERMINAL_PALETTE_KEYS = [
	"background",
	"foreground",
	"cursor",
	"selectionBackground",
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white",
	"brightBlack",
	"brightRed",
	"brightGreen",
	"brightYellow",
	"brightBlue",
	"brightMagenta",
	"brightCyan",
	"brightWhite",
] as const;

export type TerminalPaletteColorKey = (typeof TERMINAL_PALETTE_KEYS)[number];

export type TerminalColorPalette = Partial<Record<TerminalPaletteColorKey, string>>;

export type ExternalTerminalConfigKind = "ghostty" | "kitty" | "warp";

export interface ImportedTerminalConfigMeta {
	readonly kind: ExternalTerminalConfigKind;
	readonly label: string;
	readonly configPath: string;
	readonly importedAt: number;
}

export interface TerminalAppearanceSettings {
	readonly fontFamily?: string;
	readonly fontSize?: number;
	readonly lineHeight?: number;
	readonly cursorBlink?: boolean;
	readonly palette?: TerminalColorPalette;
	readonly importedFrom?: ImportedTerminalConfigMeta;
}

export interface DetectedExternalTerminalConfig {
	readonly kind: ExternalTerminalConfigKind;
	readonly label: string;
	readonly configPath: string;
}

export type ExternalTerminalImportResult =
	| {
			readonly ok: true;
			readonly settings: TerminalAppearanceSettings;
			readonly appliedFields: readonly string[];
			readonly configPath: string;
	  }
	| {
			readonly ok: false;
			readonly canceled?: boolean;
			readonly error?: string;
	  };

export const TERMINAL_APPEARANCE_DEFAULTS = {
	fontSize: 12,
	lineHeight: 1.2,
	cursorBlink: true,
	minFontSize: 10,
	maxFontSize: 24,
	minLineHeight: 1.0,
	maxLineHeight: 1.8,
} as const;

const ANSI_INDEX_TO_KEY: readonly TerminalPaletteColorKey[] = [
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white",
	"brightBlack",
	"brightRed",
	"brightGreen",
	"brightYellow",
	"brightBlue",
	"brightMagenta",
	"brightCyan",
	"brightWhite",
];

const HEX_COLOR_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeHexColor(raw: string): string | null {
	const cleaned = raw.trim().replace(/^["']|["']$/g, "");
	const match = HEX_COLOR_RE.exec(cleaned);
	if (!match) return null;
	const digits = match[1]!;
	if (digits.length === 3) {
		return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`.toLowerCase();
	}
	return `#${digits.toLowerCase()}`;
}

function stripWrappingQuotes(raw: string): string {
	const trimmed = raw.trim();
	if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

function clampFontSize(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	return Math.round(
		Math.min(TERMINAL_APPEARANCE_DEFAULTS.maxFontSize, Math.max(TERMINAL_APPEARANCE_DEFAULTS.minFontSize, value)),
	);
}

function clampLineHeight(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	const clamped = Math.min(
		TERMINAL_APPEARANCE_DEFAULTS.maxLineHeight,
		Math.max(TERMINAL_APPEARANCE_DEFAULTS.minLineHeight, value),
	);
	return Math.round(clamped * 100) / 100;
}

function normalizeFontFamily(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = stripWrappingQuotes(value).slice(0, 160);
	return cleaned || undefined;
}

function normalizePalette(value: unknown): TerminalColorPalette | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const input = value as Record<string, unknown>;
	const result: Record<string, string> = {};
	let count = 0;
	for (const key of TERMINAL_PALETTE_KEYS) {
		const raw = input[key];
		if (typeof raw !== "string") continue;
		const hex = normalizeHexColor(raw);
		if (!hex) continue;
		result[key] = hex;
		count += 1;
	}
	return count > 0 ? (result as TerminalColorPalette) : undefined;
}

export function normalizeTerminalAppearance(value: unknown): TerminalAppearanceSettings {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
	const raw = value as Record<string, unknown>;
	const fontFamily = normalizeFontFamily(raw.fontFamily);
	const fontSize = clampFontSize(raw.fontSize);
	const lineHeight = clampLineHeight(raw.lineHeight);
	const cursorBlink = typeof raw.cursorBlink === "boolean" ? raw.cursorBlink : undefined;
	const palette = normalizePalette(raw.palette);
	let importedFrom: ImportedTerminalConfigMeta | undefined;
	if (typeof raw.importedFrom === "object" && raw.importedFrom !== null && !Array.isArray(raw.importedFrom)) {
		const meta = raw.importedFrom as Record<string, unknown>;
		const kind = meta.kind === "ghostty" || meta.kind === "kitty" || meta.kind === "warp" ? meta.kind : undefined;
		const label = typeof meta.label === "string" ? meta.label.trim().slice(0, 120) : "";
		const configPath = typeof meta.configPath === "string" ? meta.configPath.trim().slice(0, 1024) : "";
		const importedAt = typeof meta.importedAt === "number" && Number.isFinite(meta.importedAt) ? meta.importedAt : 0;
		if (kind && label && configPath) {
			importedFrom = { kind, label, configPath, importedAt };
		}
	}
	return {
		...(fontFamily ? { fontFamily } : {}),
		...(fontSize !== undefined ? { fontSize } : {}),
		...(lineHeight !== undefined ? { lineHeight } : {}),
		...(cursorBlink !== undefined ? { cursorBlink } : {}),
		...(palette ? { palette } : {}),
		...(importedFrom ? { importedFrom } : {}),
	};
}

export interface ParsedExternalTerminalConfig {
	readonly patch: Omit<TerminalAppearanceSettings, "importedFrom">;
	readonly appliedFields: readonly string[];
	readonly themeName?: string;
}

/** 解析 Ghostty 配置文件（key = value 格式）。 */
export function parseGhosttyConfig(raw: string): ParsedExternalTerminalConfig {
	const palette: Record<string, string> = {};
	let fontFamily: string | undefined;
	let fontSize: number | undefined;
	let cursorBlink: boolean | undefined;
	const applied = new Set<string>();

	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eqIndex = trimmed.indexOf("=");
		if (eqIndex <= 0) continue;
		const key = trimmed.slice(0, eqIndex).trim().toLowerCase();
		const value = trimmed.slice(eqIndex + 1).trim();
		if (!value) continue;

		if (key === "font-family") {
			const parsed = normalizeFontFamily(value);
			if (parsed) {
				fontFamily = parsed;
				applied.add("fontFamily");
			}
			continue;
		}
		if (key === "font-size") {
			const num = Number.parseFloat(value);
			const clamped = clampFontSize(num);
			if (clamped !== undefined) {
				fontSize = clamped;
				applied.add("fontSize");
			}
			continue;
		}
		if (key === "cursor-style-blink") {
			if (value === "true" || value === "false") {
				cursorBlink = value === "true";
				applied.add("cursorBlink");
			}
			continue;
		}
		if (key === "background" || key === "foreground") {
			const hex = normalizeHexColor(value);
			if (hex) {
				palette[key] = hex;
				applied.add("palette");
			}
			continue;
		}
		if (key === "cursor-color") {
			const hex = normalizeHexColor(value);
			if (hex) {
				palette.cursor = hex;
				applied.add("palette");
			}
			continue;
		}
		if (key === "selection-background") {
			const hex = normalizeHexColor(value);
			if (hex) {
				palette.selectionBackground = hex;
				applied.add("palette");
			}
			continue;
		}
		if (key === "palette") {
			const match = /^(\d{1,2})\s*=\s*(.+)$/.exec(value);
			if (match) {
				const idx = Number.parseInt(match[1]!, 10);
				const colorKey = ANSI_INDEX_TO_KEY[idx];
				const hex = colorKey ? normalizeHexColor(match[2]!) : null;
				if (colorKey && hex) {
					palette[colorKey] = hex;
					applied.add("palette");
				}
			}
		}
	}

	const normalizedPalette = normalizePalette(palette);
	return {
		patch: {
			...(fontFamily ? { fontFamily } : {}),
			...(fontSize !== undefined ? { fontSize } : {}),
			...(cursorBlink !== undefined ? { cursorBlink } : {}),
			...(normalizedPalette ? { palette: normalizedPalette } : {}),
		},
		appliedFields: [...applied],
	};
}

/** 解析 Kitty 配置文件（key value 空格分隔格式）。 */
export function parseKittyConfig(raw: string): ParsedExternalTerminalConfig {
	const palette: Record<string, string> = {};
	let fontFamily: string | undefined;
	let fontSize: number | undefined;
	let cursorBlink: boolean | undefined;
	const applied = new Set<string>();

	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const match = /^([A-Za-z0-9_]+)\s+(.+)$/.exec(trimmed);
		if (!match) continue;
		const key = match[1]!.toLowerCase();
		const value = match[2]!.trim();

		if (key === "font_family") {
			if (value.toLowerCase() !== "auto") {
				const parsed = normalizeFontFamily(value);
				if (parsed) {
					fontFamily = parsed;
					applied.add("fontFamily");
				}
			}
			continue;
		}
		if (key === "font_size") {
			const clamped = clampFontSize(Number.parseFloat(value));
			if (clamped !== undefined) {
				fontSize = clamped;
				applied.add("fontSize");
			}
			continue;
		}
		if (key === "cursor_blink_interval") {
			const num = Number.parseFloat(value);
			if (Number.isFinite(num)) {
				cursorBlink = num !== 0;
				applied.add("cursorBlink");
			}
			continue;
		}
		if (key === "background" || key === "foreground" || key === "cursor") {
			const hex = normalizeHexColor(value);
			if (hex) {
				palette[key] = hex;
				applied.add("palette");
			}
			continue;
		}
		if (key === "selection_background") {
			const hex = normalizeHexColor(value);
			if (hex) {
				palette.selectionBackground = hex;
				applied.add("palette");
			}
			continue;
		}
		const colorMatch = /^color(\d{1,2})$/.exec(key);
		if (colorMatch) {
			const idx = Number.parseInt(colorMatch[1]!, 10);
			const colorKey = ANSI_INDEX_TO_KEY[idx];
			const hex = colorKey ? normalizeHexColor(value) : null;
			if (colorKey && hex) {
				palette[colorKey] = hex;
				applied.add("palette");
			}
		}
	}

	const normalizedPalette = normalizePalette(palette);
	return {
		patch: {
			...(fontFamily ? { fontFamily } : {}),
			...(fontSize !== undefined ? { fontSize } : {}),
			...(cursorBlink !== undefined ? { cursorBlink } : {}),
			...(normalizedPalette ? { palette: normalizedPalette } : {}),
		},
		appliedFields: [...applied],
	};
}

const WARP_COLOR_NAMES = new Set(["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"]);

/** 解析 Warp 主题 YAML 文件（支持 accent/background/foreground 及 terminal_colors.normal/bright）。 */
export function parseWarpThemeYaml(raw: string): ParsedExternalTerminalConfig {
	const palette: Record<string, string> = {};
	const applied = new Set<string>();
	let themeName: string | undefined;
	let section: "root" | "terminal_colors" | "normal" | "bright" = "root";

	const lines = raw.split(/\r?\n/).map((line) => line.replace(/\s+#.*$/, ""));
	let rootIndent = Number.POSITIVE_INFINITY;
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const indent = line.length - line.trimStart().length;
		if (indent < rootIndent) rootIndent = indent;
	}
	if (!Number.isFinite(rootIndent)) rootIndent = 0;

	for (const withoutComment of lines) {
		const trimmed = withoutComment.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;

		const indent = withoutComment.length - withoutComment.trimStart().length;
		const colonIdx = trimmed.indexOf(":");
		if (colonIdx <= 0) continue;
		const key = trimmed.slice(0, colonIdx).trim().toLowerCase();
		const value = stripWrappingQuotes(trimmed.slice(colonIdx + 1));

		if (indent <= rootIndent) {
			if (key === "terminal_colors") {
				section = "terminal_colors";
				continue;
			}
			section = "root";
			if (key === "name" && value) {
				themeName = value;
			} else if (key === "background" || key === "foreground") {
				const hex = normalizeHexColor(value);
				if (hex) {
					palette[key] = hex;
					applied.add("palette");
				}
			} else if (key === "accent") {
				const hex = normalizeHexColor(value);
				if (hex) {
					palette.cursor = hex;
					applied.add("palette");
				}
			}
			continue;
		}

		if (key === "normal" && !value) {
			section = "normal";
			continue;
		}
		if (key === "bright" && !value) {
			section = "bright";
			continue;
		}

		if ((section === "normal" || section === "bright") && WARP_COLOR_NAMES.has(key)) {
			const hex = normalizeHexColor(value);
			if (!hex) continue;
			const targetKey = section === "bright" ? `bright${key[0]!.toUpperCase()}${key.slice(1)}` : key;
			palette[targetKey] = hex;
			applied.add("palette");
		}
	}

	const normalizedPalette = normalizePalette(palette);
	return {
		patch: {
			...(normalizedPalette ? { palette: normalizedPalette } : {}),
		},
		appliedFields: [...applied],
		...(themeName ? { themeName } : {}),
	};
}

export function parseExternalTerminalConfig(
	kind: ExternalTerminalConfigKind,
	raw: string,
): ParsedExternalTerminalConfig {
	switch (kind) {
		case "ghostty":
			return parseGhosttyConfig(raw);
		case "kitty":
			return parseKittyConfig(raw);
		case "warp":
			return parseWarpThemeYaml(raw);
	}
}
