import { resolve, sep } from "node:path";
import { isSshProjectUri, normalizeProjectCwd } from "@vetta/ssh-transport";
import { NESTED_WORKTREES_DIR } from "../../shared/worktrees-ipc.js";
import { DEFAULT_CONVERSATION_CWD } from "../config/desktop-config-store.js";
import { isConversationCwd } from "../conversations/session-paths.js";
import { projectCwdForWorktreeSession, projectOfWorktree } from "../worktrees/worktree-state.js";

const NESTED_WORKTREES_MARKER = `${sep}${NESTED_WORKTREES_DIR.split("/").join(sep)}${sep}`;

function resolveNestedWorktreeFallback(resolvedPath: string): string | undefined {
	const markerIndex = resolvedPath.indexOf(NESTED_WORKTREES_MARKER);
	if (markerIndex <= 0) return undefined;
	const repoRoot = resolvedPath.slice(0, markerIndex);
	const afterMarker = resolvedPath.slice(markerIndex + NESTED_WORKTREES_MARKER.length);
	if (!afterMarker) return undefined;
	const slashIndex = afterMarker.indexOf(sep);
	if (slashIndex === -1) return repoRoot;
	const subPath = afterMarker.slice(slashIndex + 1);
	return subPath ? resolve(repoRoot, subPath) : repoRoot;
}

/**
 * 项目记忆挂在项目根上。
 * - 「对话」会话的运行目录是项目根下的产物子目录，这里收回到 conversation cwd。
 * - Git worktree 会话（ADR-0172）归属回主项目根，避免在 worktree 中读不到项目记忆或删除后沦为失联记忆。
 * - SSH 项目保持 `ssh://` 主键，文件仍写在本机记忆目录，不往远端或项目仓库里写。
 */
export function memoryProjectPath(cwd: string): string {
	const trimmed = cwd.trim();
	if (!trimmed) throw new Error("memory:project-unavailable");
	if (isSshProjectUri(trimmed)) return normalizeProjectCwd(trimmed, resolve);
	if (isConversationCwd(trimmed)) return DEFAULT_CONVERSATION_CWD;
	const resolved = resolve(trimmed);
	const worktreeProject =
		projectCwdForWorktreeSession(resolved) ?? projectOfWorktree(resolved) ?? resolveNestedWorktreeFallback(resolved);
	if (worktreeProject && worktreeProject !== resolved) {
		if (isSshProjectUri(worktreeProject)) return normalizeProjectCwd(worktreeProject, resolve);
		if (isConversationCwd(worktreeProject)) return DEFAULT_CONVERSATION_CWD;
		return resolve(worktreeProject);
	}
	return resolved;
}
