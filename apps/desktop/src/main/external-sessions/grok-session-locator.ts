import { readdirSync, readFileSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	EXTERNAL_SESSION_TOOL_IDS,
	type ExternalSessionToolId,
	findGrokSummaryHeader,
	GROK_SUMMARY_SIDECAR_NAME,
	resolveExternalSessionDirectory,
	resolveGrokSessionsDirectory,
} from "@vetta/coding-agent/external-sessions";

export interface GrokSessionsDirectoryDetection {
	/** Absolute path to the Grok sessions root, if that directory exists. */
	readonly path?: string;
}

export interface DetectGrokSessionsDirectoryOptions {
	readonly grokHome?: string;
	readonly homeDirectory?: string;
	readonly exists?: (path: string) => boolean;
}

export interface DetectExternalSessionDirectoryOptions {
	readonly homeDirectory?: string;
	readonly exists?: (path: string) => boolean;
}

function isExistingDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

function resolveToolSessionDirectory(tool: ExternalSessionToolId, homeDirectory: string): string {
	if (tool === "grok") {
		return resolveGrokSessionsDirectory({
			grokHome: process.env.GROK_HOME,
			homeDirectory,
			join,
		});
	}
	return resolveExternalSessionDirectory(tool, {
		homeDirectory,
		grokHome: process.env.GROK_HOME,
		claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
		codexHome: process.env.CODEX_HOME,
		cursorHome: process.env.CURSOR_HOME,
		piHome: process.env.PI_HOME,
		ompHome: process.env.OMP_HOME,
		join,
	});
}

/** Well-known path Grok-style: `$HOME/<tool-root>`. Directory may not exist. */
export function resolveDefaultExternalSessionDirectory(tool: ExternalSessionToolId): string {
	return resolveToolSessionDirectory(tool, homedir());
}

/** Resolve the well-known Grok sessions root and report it only when the directory exists. */
export function detectGrokSessionsDirectory(
	options: DetectGrokSessionsDirectoryOptions = {},
): GrokSessionsDirectoryDetection {
	const path = resolveGrokSessionsDirectory({
		grokHome: options.grokHome ?? process.env.GROK_HOME,
		homeDirectory: options.homeDirectory ?? homedir(),
		join,
	});
	const exists = options.exists ?? isExistingDirectory;
	return exists(path) ? { path } : {};
}

/** 外部调用的代理 id 对应的会话格式；会话文件读不懂的代理（agy、droid 等）返回 undefined。 */
export function externalSessionToolOf(agentId: string): ExternalSessionToolId | undefined {
	return EXTERNAL_SESSION_TOOL_IDS.find((id) => id === agentId);
}

/** Same as Grok: one well-known path under the user home, only if that directory exists. */
export function detectExternalSessionDirectory(
	tool: ExternalSessionToolId,
	options: DetectExternalSessionDirectoryOptions = {},
): string | undefined {
	if (tool === "grok") return detectGrokSessionsDirectory(options).path;
	const path = resolveToolSessionDirectory(tool, options.homeDirectory ?? homedir());
	const exists = options.exists ?? isExistingDirectory;
	return exists(path) ? path : undefined;
}

/** 在 Grok 会话根下找出这次运行写过的会话：目录匹配，且最后活跃时间不早于启动时刻。多个时取最近的一条。 */
export function locateGrokSessionId(input: { sessionsRoot: string; cwd: string; startedAt: number }): string | null {
	const want = normalizePath(input.cwd);
	let best: { id: string; at: number } | null = null;
	for (const header of readGrokSummaries(input.sessionsRoot)) {
		if (header.kind !== "ok") continue;
		if (normalizePath(header.summary.cwd) !== want) continue;
		if (header.summary.lastActiveAt < input.startedAt) continue;
		if (!best || header.summary.lastActiveAt >= best.at) {
			best = { id: header.summary.id, at: header.summary.lastActiveAt };
		}
	}
	return best?.id ?? null;
}

function readGrokSummaries(root: string): ReturnType<typeof findGrokSummaryHeader>[] {
	let workspaces: string[] = [];
	try {
		workspaces = readdirSync(root, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
	} catch {
		return [];
	}
	const headers: ReturnType<typeof findGrokSummaryHeader>[] = [];
	for (const workspace of workspaces) {
		let sessions: string[] = [];
		try {
			sessions = readdirSync(join(root, workspace), { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => entry.name);
		} catch {
			continue;
		}
		for (const session of sessions) {
			try {
				const text = readFileSync(join(root, workspace, session, GROK_SUMMARY_SIDECAR_NAME), "utf8");
				headers.push(findGrokSummaryHeader(text));
			} catch {
				// 缺 sidecar 或读失败的目录不是这次要定位的会话。
			}
		}
	}
	return headers;
}

/** 异步定位 Grok 本次运行写出的会话标题，跳过早于 startedAt 的旧文件，不阻塞主进程。 */
export async function locateGrokSessionTitleAsync(input: {
	readonly sessionsRoot: string;
	readonly cwd: string;
	readonly startedAt: number;
	readonly externalSessionId?: string | null;
	readonly maxLength?: number;
}): Promise<string | null> {
	const cutoff = input.startedAt - 2_000;
	const maxLength = input.maxLength ?? 80;
	const workspaces = await readdir(input.sessionsRoot, { withFileTypes: true }).catch(() => []);
	const candidates: Array<{ id: string; cwd: string; lastActiveAt: number; title: string }> = [];
	for (const workspace of workspaces) {
		if (!workspace.isDirectory()) continue;
		const workspaceDir = join(input.sessionsRoot, workspace.name);
		const sessions = await readdir(workspaceDir, { withFileTypes: true }).catch(() => []);
		for (const session of sessions) {
			if (!session.isDirectory()) continue;
			const file = join(workspaceDir, session.name, GROK_SUMMARY_SIDECAR_NAME);
			const matchesExactId = Boolean(input.externalSessionId && session.name === input.externalSessionId);
			if (!matchesExactId) {
				const info = await stat(file).catch(() => null);
				if (!info || info.mtimeMs < cutoff) continue;
			}
			const text = await readFile(file, "utf8").catch(() => null);
			if (!text) continue;
			const header = findGrokSummaryHeader(text);
			if (header.kind !== "ok") continue;
			const title = header.summary.title.replace(/\s+/g, " ").trim().slice(0, maxLength);
			if (!title) continue;
			candidates.push({
				id: header.summary.id,
				cwd: header.summary.cwd,
				lastActiveAt: header.summary.lastActiveAt,
				title,
			});
		}
	}
	if (input.externalSessionId) {
		const exact = candidates.find((candidate) => candidate.id === input.externalSessionId);
		if (exact) return exact.title;
	}
	const want = normalizePath(input.cwd);
	let best: { title: string; lastActiveAt: number } | null = null;
	for (const candidate of candidates) {
		if (normalizePath(candidate.cwd) !== want) continue;
		if (candidate.lastActiveAt < cutoff) continue;
		if (!best || candidate.lastActiveAt >= best.lastActiveAt) {
			best = { title: candidate.title, lastActiveAt: candidate.lastActiveAt };
		}
	}
	return best?.title ?? null;
}

function normalizePath(path: string): string {
	const slash = path.replace(/\\/g, "/").replace(/\/+$/, "");
	return slash.length === 0 ? "/" : slash;
}
