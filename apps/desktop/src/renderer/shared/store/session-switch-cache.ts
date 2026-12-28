import type { ConversationScenario } from "@vetta-org/plugin-sdk";
import type { ChatConversationItem, ContextUsageData, SessionExecutionMode, TurnUsageData } from "./chat-atoms";

export interface CachedSessionHydrationState {
	readonly activeToolNames: readonly string[];
	readonly contextUsage: ContextUsageData;
	readonly executionMode: SessionExecutionMode;
	readonly lastTurnUsage: TurnUsageData | null;
	readonly modelSupportsImages: boolean;
	readonly scenario: ConversationScenario;
	readonly selectedModel?: string;
}

export interface CachedSessionPresentation {
	readonly sessionPath: string;
	readonly cwd: string;
	readonly items: readonly ChatConversationItem[];
	readonly durableIds: ReadonlySet<string>;
	readonly hydration?: CachedSessionHydrationState;
}

export const DEFAULT_MAX_CACHED_SESSION_PRESENTATIONS = 12;

function normalizeDirectoryPath(path: string): string {
	return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isInsideDirectory(path: string, normalizedDirectory: string): boolean {
	const normalizedPath = normalizeDirectoryPath(path);
	return normalizedPath === normalizedDirectory || normalizedPath.startsWith(`${normalizedDirectory}/`);
}

export interface SessionSwitchCache {
	read(sessionPath: string): CachedSessionPresentation | undefined;
	write(entry: CachedSessionPresentation): void;
	invalidate(sessionPaths: Iterable<string>): void;
	invalidateDirectory(directory: string): void;
	clear(): void;
	size(): number;
}

/**
 * 渲染进程侧最近访问会话的轻量 LRU 展示缓存（补齐 ADR-0146）：
 *
 * 切回热窗口内的会话时，无需先清屏白闪再走 openViewer 全量读盘和映射，
 * 而是同帧直接展示缓存消息与会话头/工具状态（同时让滚动快照缓存首帧命中），
 * 再由后台 session.create + attach 静默对账增量和运行中回合。
 */
export function createSessionSwitchCache(
	maxEntries: number = DEFAULT_MAX_CACHED_SESSION_PRESENTATIONS,
): SessionSwitchCache {
	const entries = new Map<string, CachedSessionPresentation>();

	return {
		read(sessionPath) {
			if (!sessionPath) return undefined;
			const entry = entries.get(sessionPath);
			if (!entry) return undefined;
			entries.delete(sessionPath);
			entries.set(sessionPath, entry);
			return entry;
		},
		write(entry) {
			if (!entry.sessionPath || maxEntries <= 0) return;
			entries.delete(entry.sessionPath);
			entries.set(entry.sessionPath, entry);
			while (entries.size > maxEntries) {
				const oldest = entries.keys().next().value;
				if (oldest === undefined) break;
				entries.delete(oldest);
			}
		},
		invalidate(sessionPaths) {
			for (const path of sessionPaths) entries.delete(path);
		},
		invalidateDirectory(directory) {
			const normalized = normalizeDirectoryPath(directory);
			if (!normalized) return;
			for (const [path, entry] of entries) {
				if (isInsideDirectory(entry.cwd, normalized) || isInsideDirectory(path, normalized)) {
					entries.delete(path);
				}
			}
		},
		clear() {
			entries.clear();
		},
		size() {
			return entries.size;
		},
	};
}

const sharedSessionSwitchCache = createSessionSwitchCache();

export function readCachedSessionPresentation(sessionPath: string): CachedSessionPresentation | undefined {
	return sharedSessionSwitchCache.read(sessionPath);
}

export function writeCachedSessionPresentation(entry: CachedSessionPresentation): void {
	sharedSessionSwitchCache.write(entry);
}

export function invalidateCachedSessions(sessionPaths: Iterable<string>): void {
	sharedSessionSwitchCache.invalidate(sessionPaths);
}

export function invalidateCachedSessionsInDirectory(directory: string): void {
	sharedSessionSwitchCache.invalidateDirectory(directory);
}

export function clearSessionSwitchCache(): void {
	sharedSessionSwitchCache.clear();
}
