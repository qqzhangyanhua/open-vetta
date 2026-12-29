import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { locateGrokSessionTitleAsync } from "./grok-session-locator.js";

const MAX_TITLE_LENGTH = 80;
/** 允许文件系统 mtime 精度误差（部分 FS 精度为 1s），跳过早于本次启动的旧文件。 */
const MTIME_SLACK_MS = 2_000;
const GENERIC_CURSOR_TITLES = new Set(["", "New Agent", "Cursor Agent Chat"]);

export interface LocateExternalSessionTitleInput {
	readonly agentId: string;
	readonly sessionsRoot: string;
	readonly cwd: string;
	readonly startedAt: number;
	readonly externalSessionId?: string | null;
}

interface LocatedTitleCandidate {
	readonly id: string;
	readonly cwd: string;
	readonly lastActiveAt: number;
	readonly title: string;
}

/**
 * 异步定位外部 Agent 本次运行写出的会话标题（或首条用户输入）。
 * 只读取修改时间不早于 `startedAt`（或精确匹配 `externalSessionId`）的文件，避免扫盘阻塞主进程。
 */
export async function locateExternalSessionTitleAsync(input: LocateExternalSessionTitleInput): Promise<string | null> {
	const cutoff = input.startedAt - MTIME_SLACK_MS;
	try {
		switch (input.agentId) {
			case "claude-code":
				return await locateFromJsonlFiles(input, 2, cutoff, parseClaudeCodeCandidate);
			case "codex":
				return await locateFromJsonlFiles(input, 4, cutoff, parseCodexCandidate, (name) =>
					name.startsWith("rollout-"),
				);
			case "omp":
				return await locateFromJsonlFiles(input, 2, cutoff, parseOmpCandidate);
			case "grok":
				return await locateGrokSessionTitleAsync({ ...input, maxLength: MAX_TITLE_LENGTH });
			case "cursor-agent":
				return await locateCursorTitle(input, cutoff);
			default:
				return null;
		}
	} catch {
		return null;
	}
}

async function locateFromJsonlFiles(
	input: LocateExternalSessionTitleInput,
	maxDepth: number,
	cutoff: number,
	parse: (path: string, text: string) => LocatedTitleCandidate | null,
	includeName?: (name: string) => boolean,
): Promise<string | null> {
	const files = await collectMatchingFiles(input.sessionsRoot, maxDepth, (name) => {
		if (!name.endsWith(".jsonl")) return false;
		return includeName ? includeName(name) : true;
	});
	const candidates: LocatedTitleCandidate[] = [];
	for (const file of files) {
		if (!(await shouldInspectFile(file, cutoff, input.externalSessionId))) continue;
		const text = await readFile(file, "utf8").catch(() => null);
		if (!text) continue;
		const parsed = parse(file, text);
		if (parsed) candidates.push(parsed);
	}
	return pickTitle(candidates, input);
}

async function locateCursorTitle(input: LocateExternalSessionTitleInput, cutoff: number): Promise<string | null> {
	const files = await collectMatchingFiles(input.sessionsRoot, 2, (name) => name === "meta.json");
	const candidates: LocatedTitleCandidate[] = [];
	for (const file of files) {
		if (!(await shouldInspectFile(file, cutoff, input.externalSessionId))) continue;
		const text = await readFile(file, "utf8").catch(() => null);
		if (!text) continue;
		const parsed = await parseCursorCandidate(file, text);
		if (parsed) candidates.push(parsed);
	}
	return pickTitle(candidates, input);
}

function pickTitle(
	candidates: readonly LocatedTitleCandidate[],
	input: Pick<LocateExternalSessionTitleInput, "cwd" | "startedAt" | "externalSessionId">,
): string | null {
	if (input.externalSessionId) {
		const exact = candidates.find((candidate) => candidate.id === input.externalSessionId && candidate.title);
		if (exact) return exact.title;
	}
	const wantCwd = normalizePath(input.cwd);
	let best: LocatedTitleCandidate | null = null;
	for (const candidate of candidates) {
		if (!candidate.title) continue;
		if (normalizePath(candidate.cwd) !== wantCwd) continue;
		if (candidate.lastActiveAt < input.startedAt - MTIME_SLACK_MS) continue;
		if (!best || candidate.lastActiveAt >= best.lastActiveAt) best = candidate;
	}
	return best?.title ?? null;
}

async function shouldInspectFile(file: string, cutoff: number, externalSessionId?: string | null): Promise<boolean> {
	if (externalSessionId && file.includes(externalSessionId)) return true;
	const info = await stat(file).catch(() => null);
	return info !== null && info.mtimeMs >= cutoff;
}

async function collectMatchingFiles(
	root: string,
	depth: number,
	include: (name: string) => boolean,
): Promise<string[]> {
	if (depth < 0) return [];
	const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
	const files: string[] = [];
	for (const entry of entries) {
		if (entry.name === "subagent-artifacts") continue;
		const fullPath = join(root, entry.name);
		if (entry.isFile() && include(entry.name)) files.push(fullPath);
		else if (entry.isDirectory() && depth > 0) {
			files.push(...(await collectMatchingFiles(fullPath, depth - 1, include)));
		}
	}
	return files;
}

function parseClaudeCodeCandidate(path: string, text: string): LocatedTitleCandidate | null {
	let id = "";
	let cwd = "";
	let lastActiveAt = 0;
	let title = "";
	for (const record of parseJsonlLines(text)) {
		if (typeof record.sessionId === "string" && record.sessionId.length > 0) id = record.sessionId;
		else if (typeof record.session_id === "string" && record.session_id.length > 0) id = record.session_id;
		if (typeof record.cwd === "string" && record.cwd.length > 0) cwd = record.cwd;
		const stamp = readTimestamp(record.timestamp);
		if (stamp !== undefined && stamp >= lastActiveAt) lastActiveAt = stamp;
		if (!title && record.type === "user" && record.isMeta !== true) {
			const candidate = extractClaudeUserPrompt(record);
			if (candidate) title = candidate;
		}
	}
	if (!id) id = fileStem(path);
	if (!id || !cwd || !title) return null;
	return { id, cwd, lastActiveAt, title };
}

function extractClaudeUserPrompt(record: Record<string, unknown>): string | null {
	const message = asRecord(record.message) ?? record;
	const content = message.content;
	let raw = "";
	if (typeof content === "string") {
		raw = content;
	} else if (Array.isArray(content)) {
		raw = content
			.flatMap((part) => {
				const block = asRecord(part);
				if (!block || block.type === "tool_result") return [];
				return [readTextParts(block.type === "text" ? block.text : block)];
			})
			.join(" ");
	}
	const unwrapped = unwrapUserQuery(raw);
	if (!unwrapped || isInternalControlBlock(unwrapped)) return null;
	return normalizeExternalTitle(unwrapped);
}

function parseCodexCandidate(path: string, text: string): LocatedTitleCandidate | null {
	let id = "";
	let cwd = "";
	let lastActiveAt = 0;
	let title = "";
	for (const record of parseJsonlLines(text)) {
		const outerStamp = readTimestamp(record.timestamp);
		if (outerStamp !== undefined && outerStamp >= lastActiveAt) lastActiveAt = outerStamp;
		const payload = asRecord(record.payload);
		if (!payload) continue;
		if (record.type === "session_meta") {
			if (typeof payload.id === "string" && payload.id.length > 0) id = payload.id;
			if (typeof payload.cwd === "string" && payload.cwd.length > 0) cwd = payload.cwd;
			const innerStamp = readTimestamp(payload.timestamp);
			if (innerStamp !== undefined && innerStamp >= lastActiveAt) lastActiveAt = innerStamp;
		}
		if (!title && record.type === "response_item" && payload.type === "message" && payload.role === "user") {
			const raw = readTextParts(payload.content).trim();
			if (raw && !isInternalControlBlock(raw)) {
				const normalized = normalizeExternalTitle(raw);
				if (normalized) title = normalized;
			}
		}
	}
	if (!id) id = fileStem(path);
	if (!id || !cwd || !title) return null;
	return { id, cwd, lastActiveAt, title };
}

function parseOmpCandidate(path: string, text: string): LocatedTitleCandidate | null {
	let id = "";
	let cwd = "";
	let lastActiveAt = 0;
	let title = "";
	for (const record of parseJsonlLines(text)) {
		if (record.type === "title" || record.type === "title_change") {
			const candidate = normalizeExternalTitle(typeof record.title === "string" ? record.title : "");
			if (candidate) title = candidate;
			const stamp = readTimestamp(record.updatedAt ?? record.timestamp);
			if (stamp !== undefined && stamp >= lastActiveAt) lastActiveAt = stamp;
		}
		if (record.type === "session") {
			if (typeof record.id === "string" && record.id.length > 0) id = record.id;
			if (typeof record.cwd === "string") cwd = record.cwd;
			const candidate = normalizeExternalTitle(typeof record.title === "string" ? record.title : "");
			if (candidate) title = candidate;
			const stamp = readTimestamp(record.timestamp);
			if (stamp !== undefined && stamp >= lastActiveAt) lastActiveAt = stamp;
		}
		if (!title && record.type === "message") {
			const message = asRecord(record.message);
			if (message?.role === "user") {
				const candidate = normalizeExternalTitle(readTextParts(message.content));
				if (candidate) title = candidate;
			}
		}
	}
	if (!id) id = fileStem(path);
	if (!id || !cwd || !title) return null;
	return { id, cwd, lastActiveAt, title };
}

async function parseCursorCandidate(path: string, text: string): Promise<LocatedTitleCandidate | null> {
	let record: Record<string, unknown> | undefined;
	try {
		record = asRecord(JSON.parse(text) as unknown);
	} catch {
		return null;
	}
	if (!record) return null;
	const cwd = typeof record.cwd === "string" ? record.cwd : "";
	const updatedAtMs = typeof record.updatedAtMs === "number" ? record.updatedAtMs : 0;
	const id = dirname(path).split(/[/\\]/).pop() ?? "";
	if (!id || !cwd) return null;
	const rawMetaTitle = typeof record.title === "string" ? record.title.trim() : "";
	let title = GENERIC_CURSOR_TITLES.has(rawMetaTitle) ? null : normalizeExternalTitle(rawMetaTitle);
	if (!title) {
		const historyText = await readFile(join(dirname(path), "prompt_history.json"), "utf8").catch(() => null);
		if (historyText) {
			title = extractFirstCursorPrompt(historyText);
		}
	}
	if (!title) return null;
	return { id, cwd, lastActiveAt: updatedAtMs, title };
}

function extractFirstCursorPrompt(text: string): string | null {
	try {
		const parsed: unknown = JSON.parse(text);
		if (!Array.isArray(parsed)) return null;
		for (const item of parsed) {
			if (typeof item === "string") {
				const normalized = normalizeExternalTitle(item);
				if (normalized) return normalized;
			} else {
				const record = asRecord(item);
				const candidate =
					typeof record?.text === "string" ? record.text : typeof record?.prompt === "string" ? record.prompt : "";
				const normalized = normalizeExternalTitle(candidate);
				if (normalized) return normalized;
			}
		}
		return null;
	} catch {
		return null;
	}
}

function parseJsonlLines(text: string): Record<string, unknown>[] {
	const records: Record<string, unknown>[] = [];
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const record = asRecord(JSON.parse(line) as unknown);
			if (record) records.push(record);
		} catch {
			// Skip incomplete/corrupted lines while the external CLI is still writing.
		}
	}
	return records;
}

function isInternalControlBlock(text: string): boolean {
	return /^<(?:command-name|command-message|local-command-|environment_context|system-reminder|AGENTS\.md)/i.test(
		text.trim(),
	);
}

function unwrapUserQuery(text: string): string {
	const match = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(text);
	return (match?.[1] ?? text).trim();
}

function readTextParts(value: unknown): string {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	return value
		.flatMap((part) => {
			if (typeof part === "string") return [part];
			const record = asRecord(part);
			if (!record) return [];
			const text =
				typeof record.text === "string" ? record.text : typeof record.content === "string" ? record.content : "";
			return text ? [text] : [];
		})
		.join(" ");
}

function normalizeExternalTitle(text: string): string | null {
	const normalized = text.replace(/\s+/g, " ").trim();
	if (!normalized) return null;
	return normalized.slice(0, MAX_TITLE_LENGTH);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function fileStem(path: string): string {
	const name = path.split(/[/\\]/).pop() ?? "";
	return name.replace(/\.jsonl$/i, "");
}

function readTimestamp(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value < 1_000_000_000_000 ? value * 1000 : value;
	if (typeof value !== "string") return undefined;
	const timestamp = Date.parse(value);
	return Number.isFinite(timestamp) ? timestamp : undefined;
}

function normalizePath(path: string): string {
	const slash = path.replace(/\\/g, "/").replace(/\/+$/, "");
	return slash.length === 0 ? "/" : slash;
}
