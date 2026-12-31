import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { HistoryEntry } from "@vetta/runtime-core";
import { createDesktopExternalSessionFormat } from "@vetta/runtime-desktop";

/** codex 的会话放在 `sessions/YYYY/MM/DD/` 下，四层够所有已知格式。 */
const SCAN_DEPTH = 4;
/** 会话文件的修改时间与本机时钟之间留一点余量。 */
const CLOCK_SLACK_MS = 5_000;
/** 用任务开头这么多字认会话，CLI 在任务前后加的包装不影响匹配。 */
const TASK_MATCH_CHARS = 200;
/** 「发给」会把提到的文件写成 `@路径` 挪到提问最前面，比对时两边都去掉。 */
const MENTION_TOKEN = /@"[^"]*"|@\S+/g;
/** 对方报告「做完」和把最后一条回复写进会话文件之间可能差一点。 */
const FLUSH_RETRY_DELAYS_MS = [300, 700] as const;

export interface ExternalDelegationReplySource {
	/** 外部会话格式里的工具 id，决定按哪种格式读。 */
	readonly tool: string;
	readonly sessionsRoot: string;
	readonly startedAt: number;
	readonly task: string;
}

/**
 * 读出委派这一轮对方最后说的话。只认这次委派自己开的会话：委派开始后写过，且用户消息里有交出去的任务。
 * 认不出来返回 null，由调用方退回终端输出，不拿用户自己在同一目录开的会话顶替。
 * 不经过会话目录（catalog）：那条路要同步读遍对方所有会话文件的开头，而且只在用户开了导入时才有根目录。
 */
export async function readExternalDelegationReply(
	source: ExternalDelegationReplySource,
	wait: (ms: number) => Promise<void> = delay,
): Promise<string | null> {
	for (const pause of [0, ...FLUSH_RETRY_DELAYS_MS]) {
		if (pause > 0) await wait(pause);
		const reply = await readReplyOnce(source);
		if (reply) return reply;
	}
	return null;
}

/**
 * 一次外部调用自己的会话文件，认法与读委派回复相同：调用开始后写过，且用户消息里有这次的指令；最近写过的优先。
 * 认不出来（对方还没写出会话、或者格式读不懂）返回 null，不拿同一目录里别的会话顶替（ADR-0201）。
 */
export async function findExternalSessionFile(source: ExternalDelegationReplySource): Promise<string | null> {
	for await (const session of recentSessions(source)) {
		if (replyAfterTask(session.history, source.task) !== null) return session.path;
	}
	return null;
}

async function readReplyOnce(source: ExternalDelegationReplySource): Promise<string | null> {
	for await (const session of recentSessions(source)) {
		const reply = replyAfterTask(session.history, source.task);
		if (reply) return reply;
	}
	return null;
}

/** 调用开始后写过、读得懂的会话，最近写过的在前。 */
async function* recentSessions(
	source: ExternalDelegationReplySource,
): AsyncGenerator<{ readonly path: string; readonly history: readonly HistoryEntry[] }> {
	const { sessionFileHistoryReader: reader } = createDesktopExternalSessionFormat({
		resolveSessionRoots: () => [{ tool: source.tool, path: source.sessionsRoot }],
	});
	const files = await filesModifiedSince(source.sessionsRoot, source.startedAt - CLOCK_SLACK_MS, SCAN_DEPTH);
	files.sort((left, right) => right.modifiedAt - left.modifiedAt);
	for (const file of files) {
		if (!(await reader.canRead(file.path))) continue;
		const { history } = await reader.read(file.path);
		yield { path: file.path, history };
	}
}

/** 最后一条含任务的用户消息之后，对方最后一条有文字的回复。找不到任务返回 null，还没回复返回空串。 */
export function replyAfterTask(history: readonly HistoryEntry[], task: string): string | null {
	const needle = comparable(task).slice(0, TASK_MATCH_CHARS);
	if (!needle) return null;
	let taskIndex = -1;
	history.forEach((entry, index) => {
		if (entry.type !== "message" || entry.message.role !== "user") return;
		if (comparable(messageText(entry.message.content)).includes(needle)) taskIndex = index;
	});
	if (taskIndex < 0) return null;
	let reply = "";
	for (const entry of history.slice(taskIndex + 1)) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const text = messageText(entry.message.content).trim();
		if (text) reply = text;
	}
	return reply;
}

function messageText(content: string | readonly unknown[]): string {
	if (typeof content === "string") return content;
	return content.flatMap((part) => textOf(part) ?? []).join("\n");
}

function textOf(part: unknown): string | null {
	if (typeof part !== "object" || part === null) return null;
	const block = part as { readonly type?: unknown; readonly text?: unknown };
	return block.type === "text" && typeof block.text === "string" ? block.text : null;
}

/** 比对用的文字：去掉 `@路径`，空白折成一个空格。 */
function comparable(text: string): string {
	return text.replace(MENTION_TOKEN, " ").replace(/\s+/g, " ").trim();
}

async function filesModifiedSince(
	directory: string,
	since: number,
	depth: number,
): Promise<Array<{ readonly path: string; readonly modifiedAt: number }>> {
	let entries: Dirent[];
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch {
		return [];
	}
	const nested = await Promise.all(
		entries.map(async (entry) => {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) return depth > 0 ? filesModifiedSince(path, since, depth - 1) : [];
			if (!entry.isFile()) return [];
			const modifiedAt = await stat(path).then(
				(info) => info.mtimeMs,
				() => 0,
			);
			return modifiedAt >= since ? [{ path, modifiedAt }] : [];
		}),
	);
	return nested.flat();
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
