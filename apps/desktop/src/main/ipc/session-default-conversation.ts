import type { Dirent } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ipcMain } from "electron";
import { type DesktopSessionCommands, deleteSessionsInDirectory } from "../conversations/desktop-session-commands.js";
import { isConversationSubCwd } from "../conversations/session-paths.js";
import { getAppLogger } from "../logger.js";
import { peekSharedRuntime } from "../runtime.js";
import { getBusySessionPaths } from "../swarm/swarm-activity.js";
import {
	DEFAULT_CONVERSATION_CWD,
	DEFAULT_CONVERSATION_SESSION_DIR,
	DEFAULT_IM_CONVERSATION_CWD,
	DEFAULT_IM_CONVERSATION_SESSION_DIR,
} from "./fs.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";

/** ADR-0007 per-session dir name under conversation roots (UUID). */
function isSessionArtifactDirName(name: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name);
}

/** Wipe files/dirs inside dir but keep dir itself (for session cwd recovery). */
async function clearDirectoryContents(dir: string): Promise<void> {
	let entries: Dirent[];
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	await Promise.all(entries.map((entry) => rm(join(dir, entry.name), { recursive: true, force: true })));
}

/**
 * 递归删除 dir 下内容，但保留 preserve 集合中的文件以及通往它们的祖先目录。
 * 返回 true 表示本目录尚有保留内容（调用方据此判断是否还能整体删除）。
 */
async function rmExceptPreserved(dir: string, preserve: Set<string>): Promise<boolean> {
	let entries: Dirent[];
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch {
		return false;
	}
	let kept = false;
	await Promise.all(
		entries.map(async (entry) => {
			const full = join(dir, entry.name);
			const abs = resolve(full);
			if (preserve.has(abs)) {
				kept = true;
				return;
			}
			if (entry.isDirectory()) {
				const childKept = await rmExceptPreserved(full, preserve);
				if (childKept) {
					kept = true;
				} else {
					await rm(full, { recursive: true, force: true });
				}
			} else {
				await rm(full, { force: true });
			}
		}),
	);
	return kept;
}

const sessionLog = getAppLogger("session");

export interface SessionDefaultConversationIpcContext {
	readonly getSessionCommands: () => DesktopSessionCommands;
	readonly sessionCwdMap: ReadonlyMap<string, string>;
	readonly disposeInteractiveSession: (sessionId: string) => Promise<void>;
	readonly handleSessionsDeleted: (isDeleted: (sessionPath: string) => boolean) => void;
}

/** 清空默认「对话」与 Claw 项目的会话和产物文件的 handler；不持有要清理的状态。 */
export function registerSessionDefaultConversationIpc({
	getSessionCommands,
	sessionCwdMap,
	disposeInteractiveSession,
	handleSessionsDeleted,
}: SessionDefaultConversationIpcContext): void {
	ipcMain.handle(CHANNELS.CLEAR_DEFAULT_CONVERSATION, async (_event, scope: unknown) => {
		// 物理分家后（ADR-0005）每个 scope 对应一个独立 cwd，互不干扰：
		// - "conversation"：清桌面「对话」cwd 下 .vetta/sessions 内的全部会话及其工作目录
		// - "claw"：清 IM cwd 下 .vetta/sessions 内的全部会话
		if (scope !== "conversation" && scope !== "claw") {
			throw new Error("Invalid scope for clearDefaultConversation");
		}
		const targetCwd = resolve(scope === "claw" ? DEFAULT_IM_CONVERSATION_CWD : DEFAULT_CONVERSATION_CWD);
		const targetSessionDir = resolve(
			scope === "claw" ? DEFAULT_IM_CONVERSATION_SESSION_DIR : DEFAULT_CONVERSATION_SESSION_DIR,
		);

		const clearingRuntime = peekSharedRuntime();
		const running = clearingRuntime ? getBusySessionPaths(clearingRuntime) : [];
		const sessionDirWithSep = `${targetSessionDir}/`;
		const blocking = running.filter((p) => resolve(p).startsWith(sessionDirWithSep));
		if (blocking.length > 0) {
			throw new Error(
				scope === "claw"
					? "存在运行中的 Claw 会话，请先停止后再清空。"
					: "默认项目存在运行中的会话，请先停止后再清空。",
			);
		}

		const toDispose: string[] = [];
		for (const [sessionId, cwd] of sessionCwdMap.entries()) {
			const absCwd = resolve(cwd);
			// "conversation" 场景下 session cwd 可能是 DEFAULT_CONVERSATION_CWD
			// 本身（老 session）或其 per-session 子目录（ADR-0007 之后的新 session）。
			const matched = absCwd === targetCwd || (scope === "conversation" && isConversationSubCwd(cwd));
			if (!matched) continue;
			toDispose.push(sessionId);
		}
		await Promise.all(
			toDispose.map(async (sessionId) => {
				try {
					await disposeInteractiveSession(sessionId);
				} catch (err) {
					sessionLog.error("clear-default-conversation dispose failed", sessionId, err);
				}
			}),
		);

		// 逐条走普通会话删除：工作目录、置顶、标签、批注、自动化绑定都跟着回收。只删 jsonl 会把
		// 每个会话的 uuid 工作目录留成看不见的孤儿，越清越多。Agent Team 名下的会话不归它管，
		// 由最后的会话目录清理兜底。
		await deleteSessionsInDirectory({
			dir: targetSessionDir,
			commands: getSessionCommands(),
			onError: (sessionPath, error) =>
				sessionLog.error("clear-default-conversation delete failed", sessionPath, error),
		});

		try {
			await rmExceptPreserved(targetSessionDir, new Set());
		} catch (err) {
			sessionLog.error("clear-default-conversation failed to clear session dir", err);
			throw err;
		}
		await mkdir(targetSessionDir, { recursive: true });
		handleSessionsDeleted((path) => resolve(path).startsWith(sessionDirWithSep));
	});

	ipcMain.handle(CHANNELS.CLEAR_DEFAULT_ARTIFACTS, async (_event, scope: unknown) => {
		// 清空「对话」或 Claw cwd 下的产物文件（保留 .vetta 目录，会话不受影响）。
		// ADR-0007：UUID 子目录 *就是* session 的运行 cwd，不能整目录删除——否则 header
		// 仍指向该路径，重开/编辑后 bash、文件树全部 ENOENT。只清空目录内容并保留壳。
		if (scope !== "conversation" && scope !== "claw") {
			throw new Error("Invalid scope for clearDefaultArtifacts");
		}
		const targetCwd = resolve(scope === "claw" ? DEFAULT_IM_CONVERSATION_CWD : DEFAULT_CONVERSATION_CWD);

		let entries: Dirent[];
		try {
			entries = await readdir(targetCwd, { withFileTypes: true });
		} catch {
			return;
		}
		await Promise.all(
			entries
				.filter((entry) => entry.name !== ".vetta")
				.map(async (entry) => {
					const full = join(targetCwd, entry.name);
					if (entry.isDirectory() && isSessionArtifactDirName(entry.name)) {
						await clearDirectoryContents(full);
						return;
					}
					await rm(full, { recursive: true, force: true });
				}),
		);
	});
}
