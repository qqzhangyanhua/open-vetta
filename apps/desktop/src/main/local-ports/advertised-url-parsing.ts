import type { LocalPortHostKind } from "../../shared/local-ports.js";

const PER_PTY_BUFFER_LIMIT = 4096;
const URL_CANDIDATE_LIMIT = 2048;

// 终端 ANSI 转义序列清理；光标移动替换成空格分隔，防止跨列输出把两个无关片段粘成假 URL，也不污染紧邻的有效 URL。
const OSC_PATTERN = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CURSOR_MOVE_PATTERN = /\x1b\[[0-?]*[ -/]*[CDGHf]/g;
const CURSOR_MOVE_URL_GUARD = " ";
const CSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ESC_2BYTE_PATTERN = /\x1b[()#%*+-./][0-9A-Za-z]|\x1b[@-Z\\-_]/g;
const CONTROL_PATTERN = /[\x00-\x08\x0b-\x1f\x7f]/g;

const URL_CANDIDATE_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/gi;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

function detachSlice(value: string): string {
	return value.length === 0 ? "" : textDecoder.decode(textEncoder.encode(value));
}

function lastLineBreak(text: string): number {
	for (let index = text.length - 1; index >= 0; index -= 1) {
		const code = text.charCodeAt(index);
		if (code === 0x0a || code === 0x0d) return index;
	}
	return -1;
}

function mayContainHttpUrl(text: string): boolean {
	return (
		(text.includes("h") || text.includes("H")) &&
		(text.includes("t") || text.includes("T")) &&
		(text.includes("p") || text.includes("P")) &&
		text.includes(":") &&
		text.includes("/")
	);
}

/** 面向单条 PTY 流的有界行缓冲：只在换行处吐出清理后的文本，跨 chunk 不丢断行 URL。 */
export class PtyUrlLineBuffer {
	private raw = "";

	ingest(chunk: string): string {
		const hasBreak = chunk.includes("\n") || chunk.includes("\r");
		if (chunk.length >= PER_PTY_BUFFER_LIMIT) {
			this.raw = detachSlice(chunk.slice(-PER_PTY_BUFFER_LIMIT));
		} else if (this.raw.length + chunk.length > PER_PTY_BUFFER_LIMIT) {
			this.raw = `${this.raw.slice(-(PER_PTY_BUFFER_LIMIT - chunk.length))}${chunk}`;
		} else {
			this.raw += chunk;
		}
		if (!hasBreak) return "";
		const cut = lastLineBreak(this.raw);
		if (cut === -1) return "";
		const finalized = this.raw.slice(0, cut + 1);
		this.raw = detachSlice(this.raw.slice(cut + 1));
		return mayContainHttpUrl(finalized) ? stripTerminalControls(finalized) : "";
	}

	/** 刷新缓冲中残留的末行（如进程输出完 URL 但未跟换行）。 */
	flush(): string {
		if (!this.raw) return "";
		const remaining = this.raw;
		this.raw = "";
		return mayContainHttpUrl(remaining) ? stripTerminalControls(remaining) : "";
	}
}

export function stripTerminalControls(text: string): string {
	let out = text;
	if (out.includes("\r")) {
		out = out.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	}
	if (out.includes("\x1b")) {
		out = out
			.replace(OSC_PATTERN, "")
			.replace(CURSOR_MOVE_PATTERN, CURSOR_MOVE_URL_GUARD)
			.replace(CSI_PATTERN, "")
			.replace(ESC_2BYTE_PATTERN, "");
	}
	return out.replace(CONTROL_PATTERN, "");
}

function parseHttpUrl(candidate: string): URL | null {
	try {
		const url = new URL(candidate);
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		if (!url.hostname) return null;
		return url;
	} catch {
		return null;
	}
}

/** 从已清理控制符的终端文本中提取合法 HTTP(S) URL，保留 IPv6 闭合方括号并裁掉末尾标点。 */
export function extractUrlCandidates(cleaned: string): URL[] {
	const results: URL[] = [];
	for (const match of cleaned.matchAll(URL_CANDIDATE_PATTERN)) {
		let candidate = match[0];
		if (candidate.length > URL_CANDIDATE_LIMIT) continue;
		while (candidate.length > 0 && /[.,;:!?)\]}>'"`]/.test(candidate.slice(-1))) {
			candidate = candidate.slice(0, -1);
		}
		const url =
			parseHttpUrl(candidate) ?? (match[0][candidate.length] === "]" ? parseHttpUrl(`${candidate}]`) : null);
		if (url) results.push(url);
	}
	return results;
}

function isIpv4(value: string): boolean {
	const parts = value.split(".");
	if (parts.length !== 4) return false;
	return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function isCanonicalIpv4Loopback(value: string): boolean {
	if (!isIpv4(value)) return false;
	return value.startsWith("127.");
}

function isPrivateIpv4(value: string): boolean {
	const [a, b] = value.split(".").map((n) => Number(n));
	if (a === 10) return true;
	if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 169 && b === 254) return true;
	return false;
}

function isIpv6(value: string): boolean {
	return value.includes(":") && /^[0-9a-f:]+$/i.test(value);
}

function isPrivateIpv6(value: string): boolean {
	const lower = value.toLowerCase();
	return lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:");
}

export function isUnspecifiedHost(hostname: string): boolean {
	const stripped = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return stripped === "0.0.0.0" || stripped === "::" || stripped === "*";
}

export function classifyHost(hostname: string): LocalPortHostKind {
	const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (lower === "localhost" || lower === "::1" || isCanonicalIpv4Loopback(lower)) return "loopback";
	if (isIpv4(lower)) return isPrivateIpv4(lower) ? "private-ip" : "public-ip";
	if (isIpv6(lower)) return isPrivateIpv6(lower) ? "private-ip" : "public-ip";
	return "custom";
}

export function isDefaultPort(protocol: "http" | "https", port: number): boolean {
	return (protocol === "http" && port === 80) || (protocol === "https" && port === 443);
}

export function formatHostForOrigin(hostname: string): string {
	if (hostname.startsWith("[") && hostname.endsWith("]")) return hostname;
	if (hostname.includes(":")) return `[${hostname}]`;
	return hostname;
}

/** 仅接受本机开发服务可能打印的地址：显式端口、本机回环、私有局域网 IP 或通配地址（排除纯公网文档链接）。 */
export function isLocalPreviewCandidateUrl(url: URL): boolean {
	const hostname = url.hostname;
	if (isUnspecifiedHost(hostname)) return url.port.length > 0;
	const kind = classifyHost(hostname);
	if (kind === "loopback") return true;
	if (kind === "private-ip") return url.port.length > 0;
	// 自定义本地域名（如 *.local / *.localhost / *.test）或带显式非默认端口的开发域名。
	if (kind === "custom") {
		const lower = hostname.toLowerCase();
		if (lower.endsWith(".localhost") || lower.endsWith(".local") || lower.endsWith(".test")) {
			return true;
		}
		return false;
	}
	return false;
}

export interface NormalizedAdvertisedUrlCandidate {
	readonly url: string;
	readonly origin: string;
	readonly host: string;
	readonly hostKind: LocalPortHostKind;
	readonly protocol: "http" | "https";
	readonly port: number;
	/** 原地址为 0.0.0.0 / :: 等通配地址，规整为 localhost 后优先级略低于显式 localhost。 */
	readonly wasUnspecified: boolean;
}

export function normalizeAdvertisedUrlCandidate(raw: URL): NormalizedAdvertisedUrlCandidate | null {
	if (!isLocalPreviewCandidateUrl(raw)) return null;
	const protocol = raw.protocol === "https:" ? "https" : "http";
	const port = raw.port ? Number.parseInt(raw.port, 10) : protocol === "https" ? 443 : 80;
	if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;

	const wasUnspecified = isUnspecifiedHost(raw.hostname);
	const host = wasUnspecified ? "localhost" : raw.hostname.replace(/^\[|\]$/g, "");
	const hostKind = wasUnspecified ? "loopback" : classifyHost(host);
	const origin = `${protocol}://${formatHostForOrigin(host)}${isDefaultPort(protocol, port) ? "" : `:${port}`}`;
	const pathSuffix = raw.pathname === "/" && !raw.search && !raw.hash ? "" : `${raw.pathname}${raw.search}${raw.hash}`;
	return {
		url: `${origin}${pathSuffix}`,
		origin,
		host,
		hostKind,
		protocol,
		port,
		wasUnspecified,
	};
}

function hostKindScore(kind: LocalPortHostKind, wasUnspecified?: boolean): number {
	if (wasUnspecified) return 1.5;
	switch (kind) {
		case "custom":
			return 3;
		case "loopback":
			return 2;
		case "private-ip":
			return 1;
		case "public-ip":
			return 0;
	}
}

export function shouldReplaceAdvertisedUrl(
	existing: {
		readonly hostKind: LocalPortHostKind;
		readonly protocol: "http" | "https";
		readonly lastSeenAt: number;
		readonly wasUnspecified?: boolean;
	},
	candidate: {
		readonly hostKind: LocalPortHostKind;
		readonly protocol: "http" | "https";
		readonly lastSeenAt: number;
		readonly wasUnspecified?: boolean;
	},
): boolean {
	const oldScore = hostKindScore(existing.hostKind, existing.wasUnspecified);
	const newScore = hostKindScore(candidate.hostKind, candidate.wasUnspecified);
	if (newScore !== oldScore) return newScore > oldScore;
	if (existing.protocol !== candidate.protocol) return candidate.protocol === "https";
	return candidate.lastSeenAt >= existing.lastSeenAt;
}
