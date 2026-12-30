import { WebLinksAddon } from "@xterm/addon-web-links";
import type { IBufferRange, IDisposable, ILink, ILinkHandler, ILinkProvider, Terminal } from "@xterm/xterm";

export type TerminalLinkTarget =
	| {
			readonly kind: "file";
			readonly path: string;
			readonly line?: number;
			readonly endLine?: number;
			readonly column?: number;
	  }
	| {
			readonly kind: "url";
			readonly url: string;
	  };

export interface TerminalLinkActivationEvent {
	readonly alternate?: boolean;
}

export type TerminalLinkActivateHandler = (target: TerminalLinkTarget, event: TerminalLinkActivationEvent) => void;

export interface TerminalFilePathMatch {
	readonly raw: string;
	readonly startIndex: number;
	readonly endIndex: number;
	readonly target: Extract<TerminalLinkTarget, { readonly kind: "file" }>;
}

/** 满足 xterm `Terminal` 子集的窄接口，便于单元测试直接构造含宽字符和折行的缓冲。 */
export interface TerminalLinkBufferCellLike {
	getWidth(): number;
	getChars(): string;
}

export interface TerminalLinkBufferLineLike {
	readonly isWrapped: boolean;
	readonly length: number;
	getCell(x: number, cell?: TerminalLinkBufferCellLike): TerminalLinkBufferCellLike | undefined;
}

export interface TerminalLinkBufferHost {
	readonly buffer: {
		readonly active: {
			getLine(y: number): TerminalLinkBufferLineLike | undefined;
			getNullCell(): TerminalLinkBufferCellLike;
		};
	};
	hasSelection(): boolean;
}

interface ParsedLocation {
	readonly path: string;
	readonly line?: number;
	readonly endLine?: number;
	readonly column?: number;
}

const ALLOWED_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * 不含路径分隔符的裸文件名允许的扩展名白名单。
 * 刻意排除 `.log` / `.env` / 常见域名后缀（`.com` / `.io` / `.dev`）和单字母后缀，
 * 避免 `console.log`、`process.env`、`github.com`、`entry.path` 等代码或日志文本被误标为文件链接。
 */
const SAFE_BARE_FILE_EXTENSIONS = new Set([
	"md",
	"mdx",
	"markdown",
	"ts",
	"tsx",
	"mts",
	"cts",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"json",
	"jsonc",
	"yaml",
	"yml",
	"toml",
	"css",
	"scss",
	"less",
	"html",
	"htm",
	"xml",
	"svg",
	"py",
	"go",
	"rs",
	"rb",
	"java",
	"kt",
	"kts",
	"swift",
	"cpp",
	"hpp",
	"cc",
	"cs",
	"php",
	"sh",
	"bash",
	"zsh",
	"sql",
	"graphql",
	"gql",
	"proto",
	"prisma",
	"vue",
	"svelte",
	"astro",
	"txt",
	"csv",
	"tsv",
	"ipynb",
	"pdf",
	"png",
	"jpg",
	"jpeg",
	"webp",
	"gif",
	"lock",
	"rst",
	"tex",
	"ini",
	"cfg",
	"conf",
	"cmake",
	"gradle",
	"xcstrings",
]);

const KNOWN_EXTENSIONLESS_FILENAMES = new Set([
	"Makefile",
	"Dockerfile",
	"Jenkinsfile",
	"Justfile",
	"Procfile",
	"Gemfile",
	"Rakefile",
	"LICENSE",
	"NOTICE",
	"CHANGELOG",
	"README",
	"AUTHORS",
	"OWNERS",
	"CODEOWNERS",
]);

const KNOWN_DOTFILES = new Set([
	".gitignore",
	".gitattributes",
	".gitmodules",
	".env",
	".npmrc",
	".nvmrc",
	".editorconfig",
	".prettierrc",
	".eslintrc",
	".bashrc",
	".zshrc",
	".profile",
	".dockerignore",
	".npmignore",
	".biomeignore",
]);

const SCHEME_REGEX = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const WINDOWS_DRIVE_PREFIX_REGEX = /^[A-Za-z]:[\\/]/;
const NON_FILE_URL_SPAN_REGEX = /\b(?:https?|mailto|ssh):\/\/[^\s"'<>`()[\]{}]+|\bmailto:[^\s"'<>`()[\]{}]+/gi;
const LOCATION_SUFFIX_SOURCE =
	"(?::\\d+(?::\\d+)?(?:-\\d+(?::\\d+)?)?|#L?\\d+(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?|\\(\\d+(?:,\\s*\\d+)?\\))?";
const CANDIDATE_TOKEN_REGEX = new RegExp(
	[
		"file:\\/\\/[^\\s\"'<>`()[\\]{}]+",
		"[A-Za-z]:[\\\\/][^\\s\"'<>`()[\\]{}|*?]+",
		"(?:\\.\\.?[\\\\/]|\\/)[^\\s\"'<>`()[\\]{}|*?]+",
		`[A-Za-z0-9._@+-]+(?:[\\\\/][A-Za-z0-9._@+-]+)+${LOCATION_SUFFIX_SOURCE}`,
		`[A-Za-z0-9_.-]+${LOCATION_SUFFIX_SOURCE}`,
	].join("|"),
	"g",
);
const MAX_WRAPPED_ROW_SPAN = 16;
const MAX_LOGICAL_LINE_CHARS = 4096;

function parsePositiveInt(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const value = Number.parseInt(raw, 10);
	return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseHashLocation(hash: string): { line?: number; endLine?: number; column?: number } {
	if (!hash) return {};
	const match = hash.match(/^#L?(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?$/i);
	if (!match) return {};
	return {
		line: parsePositiveInt(match[1]),
		column: parsePositiveInt(match[2]),
		endLine: parsePositiveInt(match[3]),
	};
}

function stripPathLocationSuffix(raw: string): ParsedLocation {
	// `#L42` / `#L42-L50` / `#L42C10`
	const hashIdx = raw.lastIndexOf("#");
	if (hashIdx > 0) {
		const loc = parseHashLocation(raw.slice(hashIdx));
		if (loc.line !== undefined) {
			return { path: raw.slice(0, hashIdx), ...loc };
		}
	}

	// `src/app.ts(42,10)` or `src/app.ts(42)`
	const parenMatch = raw.match(/^(.+)\((\d+)(?:,\s*(\d+))?\)$/);
	if (parenMatch) {
		const path = parenMatch[1] ?? raw;
		const line = parsePositiveInt(parenMatch[2]);
		const column = parsePositiveInt(parenMatch[3]);
		if (line !== undefined) return { path, line, ...(column !== undefined ? { column } : {}) };
	}

	// `src/app.ts:133-194` or `src/app.ts:42:10` or `src/app.ts:42` or `src/app.ts:10:1-12:5`
	const colonMatch = raw.match(/^(.+?):(\d+)(?::(\d+))?(?:-(\d+)(?::\d+)?)?$/);
	if (colonMatch) {
		const base = colonMatch[1] ?? "";
		// 避免把 Windows 盘符本身（如 `C:`）误拆成路径 + 行号。
		if (base.length > 1) {
			const line = parsePositiveInt(colonMatch[2]);
			const column = parsePositiveInt(colonMatch[3]);
			const endLine = parsePositiveInt(colonMatch[4]);
			if (line !== undefined) {
				return {
					path: base,
					line,
					...(column !== undefined ? { column } : {}),
					...(endLine !== undefined ? { endLine } : {}),
				};
			}
		}
	}

	return { path: raw };
}

function safeDecodeURIComponent(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function parseFileUri(raw: string): Extract<TerminalLinkTarget, { readonly kind: "file" }> | null {
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}
	if (parsed.protocol.toLowerCase() !== "file:") return null;
	// 只接受本机 file:// 路径（空 host 或 localhost）；拒绝远程 UNC/任意主机名以防意外网络访问。
	if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") return null;

	const decodedPath = safeDecodeURIComponent(parsed.pathname);
	if (!decodedPath || decodedPath === "/") return null;

	const normalizedWindows = /^\/[A-Za-z]:\//.test(decodedPath) ? decodedPath.slice(1) : decodedPath;
	const hashLoc = parseHashLocation(parsed.hash);
	const stripped = stripPathLocationSuffix(normalizedWindows);
	if (!stripped.path) return null;

	const line = stripped.line ?? hashLoc.line;
	const endLine = stripped.endLine ?? hashLoc.endLine;
	const column = stripped.column ?? hashLoc.column;
	return {
		kind: "file",
		path: stripped.path,
		...(line !== undefined ? { line } : {}),
		...(endLine !== undefined ? { endLine } : {}),
		...(column !== undefined ? { column } : {}),
	};
}

/**
 * 解析终端里的链接目标（OSC 8、WebLinksAddon 或文件路径）。
 *
 * 安全策略（fail-closed）：仅放行 `http:` / `https:` / `mailto:` / `file:` 以及普通本地路径，
 * 拒绝 `javascript:`、`data:`、`vbscript:` 等其它协议。
 */
export function parseTerminalLinkTarget(raw: string): TerminalLinkTarget | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;

	if (!WINDOWS_DRIVE_PREFIX_REGEX.test(trimmed)) {
		const schemeMatch = trimmed.match(SCHEME_REGEX);
		if (schemeMatch) {
			const protocol = `${schemeMatch[1]!.toLowerCase()}:`;
			if (protocol === "file:") return parseFileUri(trimmed);
			if (ALLOWED_URL_PROTOCOLS.has(protocol)) {
				try {
					const parsed = new URL(trimmed);
					if (ALLOWED_URL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
						return { kind: "url", url: trimmed };
					}
				} catch {
					return null;
				}
			}
			// 形如 `src/app.ts:42` 不含协议前缀，`schemeMatch` 只在开头单词紧跟 `:` 时触发。
			// 若前面是合法路径后缀（例如 `README.md:12`、`Makefile:4`），不要误判成未知 URL 协议！
			const looksLikePathWithLine = /^[^/\\:]+:\d+(?:[:-]\d+)?$/.test(trimmed);
			if (!looksLikePathWithLine) return null;
		}
	}

	const stripped = stripPathLocationSuffix(trimmed);
	if (!stripped.path) return null;
	return {
		kind: "file",
		path: stripped.path,
		...(stripped.line !== undefined ? { line: stripped.line } : {}),
		...(stripped.endLine !== undefined ? { endLine: stripped.endLine } : {}),
		...(stripped.column !== undefined ? { column: stripped.column } : {}),
	};
}

function isWordBoundaryBefore(text: string, index: number): boolean {
	if (index <= 0) return true;
	const prev = text[index - 1] ?? "";
	return !/[A-Za-z0-9_.\-/\\:@]/.test(prev);
}

function isWordBoundaryAfter(text: string, endIndex: number): boolean {
	if (endIndex >= text.length) return true;
	const next = text[endIndex] ?? "";
	return !/[A-Za-z0-9_/\\]/.test(next);
}

function trimTrailingPunctuation(token: string): string {
	let result = token;
	while (result.length > 0) {
		const last = result[result.length - 1]!;
		if (/[.,;:!?'"`>」』】）。，、]/.test(last)) {
			result = result.slice(0, -1);
			continue;
		}
		if (last === ")") {
			// 保留合法的 `(line)` / `(line,col)` 位置后缀，剥掉句末多余的右括号。
			if (/\(\d+(?:,\s*\d+)?\)$/.test(result)) break;
			const openCount = (result.match(/\(/g) ?? []).length;
			const closeCount = (result.match(/\)/g) ?? []).length;
			if (closeCount > openCount) {
				result = result.slice(0, -1);
				continue;
			}
		}
		break;
	}
	return result;
}

function splitBaseName(filePath: string): string {
	const normalized = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
	const slash = normalized.lastIndexOf("/");
	return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

function hasValidExtension(fileName: string, allowAnyShortExtension: boolean): boolean {
	const dot = fileName.lastIndexOf(".");
	if (dot <= 0 || dot === fileName.length - 1) return false;
	const ext = fileName.slice(dot + 1).toLowerCase();
	if (!/^[a-z0-9]+$/.test(ext)) return false;
	if (!allowAnyShortExtension) return SAFE_BARE_FILE_EXTENSIONS.has(ext);
	// 带目录分隔符的路径放宽到常见扩展名形态，但仍排除纯数字版本号（如 `v1.2`）和过长噪声。
	return /[a-z]/.test(ext) && ext.length <= 12;
}

function isLikelyPlainFilePath(pathText: string, hasLocation: boolean): boolean {
	if (!pathText || pathText === "." || pathText === ".." || pathText === "/") return false;
	const normalized = pathText.replace(/\\/g, "/");
	const segments = normalized.split("/").filter(Boolean);
	if (segments.length === 0) return false;

	const fileName = splitBaseName(normalized);
	if (!fileName || fileName === "." || fileName === "..") return false;

	const hasSlash = normalized.includes("/");
	const isAbsolute = normalized.startsWith("/") || WINDOWS_DRIVE_PREFIX_REGEX.test(pathText);
	const isExplicitRelative = normalized.startsWith("./") || normalized.startsWith("../");

	// 无斜杠的裸文件名：必须在安全扩展名白名单或已知无扩展名文件里，防止误标代码属性和域名。
	if (!hasSlash) {
		if (KNOWN_EXTENSIONLESS_FILENAMES.has(fileName) || KNOWN_DOTFILES.has(fileName)) return true;
		return hasValidExtension(fileName, false);
	}

	// 排除纯数字日期/分数（如 `2026/12/30`、`3/4`）。
	if (!isAbsolute && !isExplicitRelative && segments.every((seg) => /^\d+$/.test(seg))) return false;

	// 排除 scoped 包名（如 `@vetta-org/theme-ui/activity`），除非明确带文件扩展名或行号。
	if (normalized.startsWith("@") && !hasLocation && !hasValidExtension(fileName, true)) return false;

	// 排除单段根路径（如 `/a`、`/tmp`）除非带扩展名、已知文件名或行号。
	if (isAbsolute && !WINDOWS_DRIVE_PREFIX_REGEX.test(pathText) && segments.length < 2) {
		return hasLocation || KNOWN_EXTENSIONLESS_FILENAMES.has(fileName) || hasValidExtension(fileName, false);
	}

	// 有路径分隔符：命中扩展名、已知 dotfile、已知无扩展名文件，或带明确 `:line` / `(line,col)` 位置后缀。
	if (hasLocation) return true;
	if (KNOWN_EXTENSIONLESS_FILENAMES.has(fileName) || KNOWN_DOTFILES.has(fileName)) return true;
	if (fileName.startsWith(".") && fileName.length > 1 && hasValidExtension(fileName.slice(1), true)) return true;
	return hasValidExtension(fileName, true);
}

/** 扫描单行（或已合并折行的逻辑行）文本中的文件路径与 `file://` 链接。 */
export function findTerminalFilePathMatches(lineText: string): TerminalFilePathMatch[] {
	if (!lineText) return [];

	const ignoredSpans: Array<{ readonly start: number; readonly end: number }> = [];
	NON_FILE_URL_SPAN_REGEX.lastIndex = 0;
	for (
		let match = NON_FILE_URL_SPAN_REGEX.exec(lineText);
		match !== null;
		match = NON_FILE_URL_SPAN_REGEX.exec(lineText)
	) {
		ignoredSpans.push({ start: match.index, end: match.index + match[0].length });
	}
	const overlapsIgnored = (start: number, end: number): boolean =>
		ignoredSpans.some((span) => start < span.end && end > span.start);

	const matches: TerminalFilePathMatch[] = [];
	CANDIDATE_TOKEN_REGEX.lastIndex = 0;
	for (
		let match = CANDIDATE_TOKEN_REGEX.exec(lineText);
		match !== null;
		match = CANDIDATE_TOKEN_REGEX.exec(lineText)
	) {
		const rawToken = match[0];
		const startIndex = match.index;
		const trimmed = trimTrailingPunctuation(rawToken);
		if (!trimmed) continue;
		const endIndex = startIndex + trimmed.length;
		if (overlapsIgnored(startIndex, endIndex)) continue;
		if (!isWordBoundaryBefore(lineText, startIndex) || !isWordBoundaryAfter(lineText, endIndex)) continue;

		if (/^file:\/\//i.test(trimmed)) {
			const target = parseFileUri(trimmed);
			if (target) {
				matches.push({ raw: trimmed, startIndex, endIndex, target });
			}
			continue;
		}

		const stripped = stripPathLocationSuffix(trimmed);
		const hasLocation = stripped.line !== undefined;
		if (!isLikelyPlainFilePath(stripped.path, hasLocation)) continue;

		matches.push({
			raw: trimmed,
			startIndex,
			endIndex,
			target: {
				kind: "file",
				path: stripped.path,
				...(stripped.line !== undefined ? { line: stripped.line } : {}),
				...(stripped.endLine !== undefined ? { endLine: stripped.endLine } : {}),
				...(stripped.column !== undefined ? { column: stripped.column } : {}),
			},
		});
	}

	return matches;
}

interface CharCellCoord {
	/** 1-based inclusive start column in terminal buffer */
	readonly startX: number;
	/** 1-based inclusive end column (accounts for width-2 CJK glyphs) */
	readonly endX: number;
	/** 1-based buffer row */
	readonly y: number;
}

function readLogicalLineWithCellMap(
	terminal: TerminalLinkBufferHost,
	zeroBasedLine: number,
): { readonly text: string; readonly coords: readonly CharCellCoord[] } | null {
	const activeBuffer = terminal.buffer.active;
	const targetLine = activeBuffer.getLine(zeroBasedLine);
	if (!targetLine) return null;

	let startLine = zeroBasedLine;
	let walkedUp = 0;
	while (startLine > 0 && walkedUp < MAX_WRAPPED_ROW_SPAN) {
		const current = activeBuffer.getLine(startLine);
		if (!current?.isWrapped) break;
		startLine -= 1;
		walkedUp += 1;
	}

	let endLine = zeroBasedLine;
	let walkedDown = 0;
	while (walkedDown < MAX_WRAPPED_ROW_SPAN) {
		const next = activeBuffer.getLine(endLine + 1);
		if (!next?.isWrapped) break;
		endLine += 1;
		walkedDown += 1;
	}

	const nullCell = activeBuffer.getNullCell();
	let text = "";
	const coords: CharCellCoord[] = [];

	for (let row = startLine; row <= endLine; row += 1) {
		const line = activeBuffer.getLine(row);
		if (!line) break;

		// 找出行内最后一个非空单元格：同时裁掉行尾未写入空白与宽字符折行时留在行尾的空占位格。
		let lastNonEmptyCol = -1;
		for (let col = line.length - 1; col >= 0; col -= 1) {
			const cell = line.getCell(col, nullCell);
			if (cell && cell.getChars() !== "") {
				lastNonEmptyCol = col;
				break;
			}
		}

		for (let col = 0; col <= lastNonEmptyCol; col += 1) {
			const cell = line.getCell(col, nullCell);
			if (!cell) continue;
			const width = cell.getWidth();
			if (width === 0) continue;
			const chars = cell.getChars() || " ";
			if (text.length + chars.length > MAX_LOGICAL_LINE_CHARS) {
				return { text, coords };
			}
			const coord: CharCellCoord = {
				startX: col + 1,
				endX: col + width,
				y: row + 1,
			};
			text += chars;
			for (let i = 0; i < chars.length; i += 1) {
				coords.push(coord);
			}
		}
	}

	return { text, coords };
}

function shouldActivateLinkClick(event: MouseEvent, hasSelection: () => boolean): boolean {
	if (event.button !== 0) return false;
	if (hasSelection()) return false;
	return true;
}

/** 创建 OSC 8 超链接处理器：显式启用 `allowNonHttpProtocols` 以接管 Codex / CLI 输出的 `file://` 链接。 */
export function createTerminalOscLinkHandler(
	getHandler: () => TerminalLinkActivateHandler | undefined,
	hasSelection: () => boolean,
): ILinkHandler {
	return {
		allowNonHttpProtocols: true,
		activate(event: MouseEvent, text: string) {
			if (!shouldActivateLinkClick(event, hasSelection)) return;
			const target = parseTerminalLinkTarget(text);
			if (!target) return;
			getHandler()?.(target, { alternate: event.altKey });
		},
	};
}

/** 创建 `WebLinksAddon` 点击回调，统一走 Vetta 的外链 / 内置浏览器打开策略。 */
export function createTerminalWebLinkHandler(
	getHandler: () => TerminalLinkActivateHandler | undefined,
	hasSelection: () => boolean,
): (event: MouseEvent, uri: string) => void {
	return (event: MouseEvent, uri: string) => {
		if (!shouldActivateLinkClick(event, hasSelection)) return;
		const target = parseTerminalLinkTarget(uri);
		if (!target) return;
		getHandler()?.(target, { alternate: event.altKey });
	};
}

/** 创建终端普通文本文件路径链接提供器，支持折行路径与 CJK 宽字符列偏移对齐。 */
export function createTerminalFilePathLinkProvider(
	terminal: TerminalLinkBufferHost,
	getHandler: () => TerminalLinkActivateHandler | undefined,
): ILinkProvider {
	return {
		provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void) {
			const logical = readLogicalLineWithCellMap(terminal, bufferLineNumber - 1);
			if (!logical || !logical.text) {
				callback(undefined);
				return;
			}
			const matches = findTerminalFilePathMatches(logical.text);
			if (matches.length === 0) {
				callback(undefined);
				return;
			}

			const links: ILink[] = [];
			for (const match of matches) {
				const startCoord = logical.coords[match.startIndex];
				const endCoord = logical.coords[match.endIndex - 1];
				if (!startCoord || !endCoord) continue;
				if (startCoord.y > bufferLineNumber || endCoord.y < bufferLineNumber) continue;
				const range: IBufferRange = {
					start: { x: startCoord.startX, y: startCoord.y },
					end: { x: endCoord.endX, y: endCoord.y },
				};
				links.push({
					range,
					text: match.raw,
					decorations: { pointerCursor: true, underline: true },
					activate(event: MouseEvent) {
						if (!shouldActivateLinkClick(event, () => terminal.hasSelection())) return;
						getHandler()?.(match.target, { alternate: event.altKey });
					},
				});
			}

			callback(links.length > 0 ? links : undefined);
		},
	};
}

/** 为已创建的 xterm 实例统一挂载 HTTP(S) 链接与文件路径链接提供器。 */
export function bindTerminalLinkProviders(
	terminal: Terminal,
	getHandler: () => TerminalLinkActivateHandler | undefined,
): IDisposable {
	const webLinks = new WebLinksAddon(createTerminalWebLinkHandler(getHandler, () => terminal.hasSelection()));
	terminal.loadAddon(webLinks);
	const filePathProvider = terminal.registerLinkProvider(createTerminalFilePathLinkProvider(terminal, getHandler));
	return {
		dispose() {
			filePathProvider.dispose();
			webLinks.dispose();
		},
	};
}
