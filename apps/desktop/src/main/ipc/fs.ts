import type { FSWatcher } from "node:fs";
import { watch } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { resolveNodeConfigurationValue } from "@vetta/runtime-node/host";
import { checkSandboxUserDirectory } from "@vetta/runtime-node/sandbox";
import { isSshProjectUri } from "@vetta/ssh-transport";
import { BrowserWindow, clipboard } from "electron";
import type {
	McpConfigData,
	McpHttpServerConfigData,
	McpServerCommonConfigData,
	McpServerConfigData,
	McpStdioServerConfigData,
} from "../../preload/api-types/mcp.js";
import type { FsEntry, FsSaveEditableTextOptions } from "../../preload/fs-types.js";
import { CONFIG_CHANNELS } from "../../shared/config-ipc.js";
import { FS_CHANNELS } from "../../shared/fs-ipc.js";
import { sendIpc } from "../../shared/ipc-contract.js";
import { MCP_CHANNELS } from "../../shared/mcp-ipc.js";
import { isRemoteMcpServer } from "../../shared/mcp-server-kind.js";
import { MODELS_CHANNELS } from "../../shared/models-ipc.js";
import { normalizeNotificationPreferences } from "../../shared/notification-preferences.js";
import { normalizeSandboxDirectories } from "../../shared/sandbox-directories.js";
import { normalizeSwarmSettings } from "../../shared/swarm-settings.js";
import { normalizeWorktreeCleanup } from "../../shared/worktrees-ipc.js";
import {
	type AppshotConfig,
	type AppshotGesture,
	DEFAULT_CONVERSATION_CWD,
	DEFAULT_CONVERSATION_SESSION_DIR,
	DEFAULT_IM_CONVERSATION_CWD,
	DEFAULT_IM_CONVERSATION_SESSION_DIR,
	type DesktopConfig,
	type DesktopConfigUpdater,
	type ExperimentalConfig,
	expandTildePath,
	KB_PROCESSING_CWD,
	KB_PROCESSING_SESSION_DIR,
	type KnowledgeBaseConfig,
	normalizeAgentMode,
	normalizeAppshot,
	normalizeExecutionMode,
	normalizeExperimental,
	normalizeImageGeneration,
	normalizeKnowledgeBase,
	normalizeLinkOpenTarget,
	normalizeSessionImport,
	normalizeShortcuts,
	type ProjectEntry,
	persistVettaCliPaths,
	readConfigSync,
	readDesktopConfig,
	type SessionImportConfig,
	updateDesktopConfig,
	withUserExecutionMode,
} from "../config/desktop-config-store.js";
import { mergeSessionAssistancePreferences } from "../config/session-assistance-preferences.js";
import { detectExternalSessionDirectory } from "../external-sessions/detect-external-session-directories.js";
import {
	detectGrokSessionsDirectory,
	resolveDefaultExternalSessionDirectory,
} from "../external-sessions/grok-session-locator.js";
import { SESSION_IMPORT_TOOLS } from "../external-sessions/session-import-tools.js";
import {
	allowProjectRoot,
	createFilesystemDirectory,
	createFilesystemEntry,
	deleteFilesystemPath,
	listFilesystemFilesRecursive,
	moveFilesystemPath,
	readEditableTextFile,
	readFilesystemDirectory,
	readFilesystemFile,
	readTextPreviewFile,
	renameFilesystemPath,
	saveEditableTextFile,
	statFilesystemPath,
	writeFilesystemFile,
} from "../filesystem/filesystem-service.js";
import { needsPreviewConsent, requestPreviewConsent } from "../filesystem/preview-consent.js";
import { confirmPreviewConsent } from "../filesystem/preview-consent-dialog.js";
import { watchRemoteDirectory } from "../filesystem/remote-directory-watch.js";
import { getDesktopMcpOAuthService } from "../mcp/mcp-oauth-service.js";
import { getDesktopMcpSettingsService, readMcpConfig, writeMcpConfig } from "../mcp/mcp-settings-service.js";
import { getDesktopMcpSetupLoginService } from "../mcp/mcp-setup-login-service.js";
import { getDesktopMcpToolsService, listDesktopReferenceableMcpServers } from "../mcp/mcp-tools-service.js";
import { fetchProviderModels } from "../models/fetch-models.js";
import { lookupModelMetadata } from "../models/lookup-model-metadata.js";
import { getDesktopModelsDiagnostics } from "../models/model-diagnostics.js";
import { getDesktopModelSettingsService, onDesktopModelSettingsChanged } from "../models/model-settings-host.js";
import type { ModelsConfig } from "../models/model-settings-service.js";
import { probeModelProvider } from "../models/probe.js";
import { getDesktopProviderOAuthService } from "../models/provider-oauth-host.js";
import { refreshDesktopProxy } from "../proxy/proxy-host.js";
import { type DesktopProxyConfigSnapshot, mergeProxyConfigPatch, redactProxyConfig } from "../proxy/proxy-settings.js";
import {
	getLinuxSandboxCapability,
	getSandboxCapability,
	recheckSandboxCapability,
	type SandboxCapability,
} from "../sandbox/capability.js";
import { getDesktopShortcutService } from "../shortcuts/shortcut-service.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export interface LinuxSandboxConfigState {
	status: "unknown" | "available" | "unavailable";
	backend: "bundled-bwrap" | "system-bwrap" | null;
	reason?: string;
	details?: string;
	checkedAt?: number;
}

export interface DesktopConfigSnapshot extends Omit<DesktopConfig, "proxy"> {
	/** 代理口令不进快照，只留「存过没有」。 */
	proxy: DesktopProxyConfigSnapshot;
	sandbox: SandboxCapability;
	linuxSandbox: LinuxSandboxConfigState;
	/** 默认「对话」项目的绝对路径（~/.vetta/conversation），主进程已确保目录存在。 */
	defaultConversationCwd: string;
	/** im-gateway 自己的 cwd（~/.vetta/im-gateway/conversation）。Claw tab 据此判定一条 session 是否来自 IM。 */
	defaultImConversationCwd: string;
	/** 知识库加工特殊项目的绝对路径（~/.vetta/knowledges/processing_records）。 */
	knowledgeProcessingCwd: string;
	/** 自动探测到的 Grok 会话目录；探测失败时缺省。不写入 desktop-config。 */
	grokSessionsDirectory?: string;
	/** 自动探测到的外部工具会话目录，按工具 id 索引。不写入 desktop-config。 */
	externalSessionDirectories?: Partial<Record<string, string>>;
	/** 各工具默认会话目录（按用户 home 解析，目录不一定存在）。不写入 desktop-config。 */
	externalSessionDefaultDirectories?: Partial<Record<string, string>>;
}

export {
	type AppshotConfig,
	type AppshotGesture,
	DEFAULT_CONVERSATION_CWD,
	DEFAULT_CONVERSATION_SESSION_DIR,
	DEFAULT_IM_CONVERSATION_CWD,
	DEFAULT_IM_CONVERSATION_SESSION_DIR,
	type DesktopConfig,
	type DesktopConfigUpdater,
	type ExperimentalConfig,
	KB_PROCESSING_CWD,
	KB_PROCESSING_SESSION_DIR,
	type KnowledgeBaseConfig,
	persistVettaCliPaths,
	type ProjectEntry,
	type SessionImportConfig,
	readConfigSync,
	readDesktopConfig,
	updateDesktopConfig,
};
export { readMcpConfig, writeMcpConfig };

// ─── MCP config ───

export type McpServerCommonConfig = McpServerCommonConfigData;
export type McpStdioServerConfig = McpStdioServerConfigData;
export type McpHttpServerConfig = McpHttpServerConfigData;
export type McpServerConfig = McpServerConfigData;
export type McpConfig = McpConfigData;

/** 可选的会话目录；非字符串或空白一律视为没有。 */
function optionalCwd(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function assertNonEmptyString(value: unknown, fieldName: string): asserts value is string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`Invalid ${fieldName}`);
	}
}

function readIncludeDirectories(options: unknown): boolean {
	if (options === undefined || options === null) return false;
	if (typeof options !== "object" || Array.isArray(options)) throw new Error("Invalid options");
	const includeDirectories = (options as { includeDirectories?: unknown }).includeDirectories;
	if (includeDirectories === undefined) return false;
	if (typeof includeDirectories !== "boolean") throw new Error("Invalid includeDirectories");
	return includeDirectories;
}

export { allowProjectRoot, assertPathReadableForPreview } from "../filesystem/filesystem-service.js";

function collectExternalSessionDirectories(): Partial<Record<string, string>> {
	const directories: Partial<Record<string, string>> = {};
	for (const tool of SESSION_IMPORT_TOOLS) {
		const path = tool.id === "grok" ? detectGrokSessionsDirectory().path : detectExternalSessionDirectory(tool.id);
		if (path) directories[tool.id] = path;
	}
	return directories;
}

function collectExternalSessionDefaultDirectories(): Partial<Record<string, string>> {
	const directories: Partial<Record<string, string>> = {};
	for (const tool of SESSION_IMPORT_TOOLS) {
		directories[tool.id] = resolveDefaultExternalSessionDirectory(tool.id);
	}
	return directories;
}

/**
 * 进程级远端目录监听表。
 *
 * 与 `disposeAllTerminals()` 同理：`before-quit` 经 `preventDefault() → 清理 → app.exit(0)`
 * 退出，不会触发窗口 `closed` 与 `teardownFs`，必须在退出清理里显式停掉所有远端轮询与订阅，
 * 避免清理期间继续对已关闭的 SSH 连接发起探测。
 */
const activeRemoteWatchers = new Map<string, { stop: () => void; count: number }>();

export function disposeAllRemoteDirectoryWatchers(): void {
	for (const entry of activeRemoteWatchers.values()) entry.stop();
	activeRemoteWatchers.clear();
}

export function registerFsIpc(): () => void {
	const mcp = getDesktopMcpSettingsService();
	const mcpOAuth = getDesktopMcpOAuthService();
	const models = getDesktopModelSettingsService();
	const disposeModelChanged = onDesktopModelSettingsChanged((providerIds) => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (!win.isDestroyed()) sendIpc(win.webContents, MODELS_CHANNELS.CHANGED, { providerIds: [...providerIds] });
		}
	});
	const shortcuts = getDesktopShortcutService();
	let apiKeyClipboardClearTimer: ReturnType<typeof setTimeout> | undefined;
	let copiedApiKey: string | undefined;
	const clearCopiedApiKey = (): void => {
		if (copiedApiKey && clipboard.readText() === copiedApiKey) clipboard.clear();
		copiedApiKey = undefined;
		apiKeyClipboardClearTimer = undefined;
	};

	// ─── Directory watchers ───

	const DEBOUNCE_MS = 300;
	// Ref-counted: multiple consumers (file tree, plugin previews) may watch the
	// same directory. Only close the underlying watcher when the last releases it.
	const watchers = new Map<string, { watcher: FSWatcher; count: number }>();
	const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const remoteWatchers = activeRemoteWatchers;
	const senderWatchCounts = new Map<
		number,
		{ readonly local: Map<string, number>; readonly remote: Map<string, number> }
	>();

	function releaseLocalWatch(resolved: string, times = 1): void {
		const entry = watchers.get(resolved);
		if (!entry) return;
		entry.count -= times;
		if (entry.count <= 0) {
			entry.watcher.close();
			watchers.delete(resolved);
			const timer = debounceTimers.get(resolved);
			if (timer) {
				clearTimeout(timer);
				debounceTimers.delete(resolved);
			}
		}
	}

	function releaseRemoteWatch(dirPath: string, times = 1): void {
		const remote = remoteWatchers.get(dirPath);
		if (!remote) return;
		remote.count -= times;
		if (remote.count <= 0) {
			remote.stop();
			remoteWatchers.delete(dirPath);
		}
	}

	function trackSenderWatch(sender: Electron.WebContents, kind: "local" | "remote", key: string): void {
		const senderId = sender.id;
		let tracked = senderWatchCounts.get(senderId);
		if (!tracked) {
			tracked = { local: new Map(), remote: new Map() };
			senderWatchCounts.set(senderId, tracked);
			const releaseAll = (): void => {
				const current = senderWatchCounts.get(senderId);
				if (!current) return;
				senderWatchCounts.delete(senderId);
				for (const [path, count] of current.local) releaseLocalWatch(path, count);
				for (const [uri, count] of current.remote) releaseRemoteWatch(uri, count);
			};
			// Reclaim watchers when renderer hibernates (`forcefullyCrashRenderer` -> `render-process-gone`) or closes.
			sender.on("render-process-gone", releaseAll);
			sender.once("destroyed", releaseAll);
		}
		const bucket = tracked[kind];
		bucket.set(key, (bucket.get(key) ?? 0) + 1);
	}

	function untrackSenderWatch(senderId: number, kind: "local" | "remote", key: string): void {
		const tracked = senderWatchCounts.get(senderId);
		if (!tracked) return;
		const bucket = tracked[kind];
		const count = bucket.get(key) ?? 0;
		if (count <= 1) bucket.delete(key);
		else bucket.set(key, count - 1);
	}

	function broadcastDirChanged(dirPath: string): void {
		for (const win of BrowserWindow.getAllWindows()) {
			sendIpc(win.webContents, FS_CHANNELS.DIR_CHANGED, dirPath);
		}
	}

	const disposeChannels = composeDisposers(
		handleIpc(FS_CHANNELS.READ_DIR, async (_event, dirPath) => {
			assertNonEmptyString(dirPath, "dirPath");
			return readFilesystemDirectory(dirPath);
		}),

		handleIpc(FS_CHANNELS.READ_FILE, async (_event, filePath) => {
			assertNonEmptyString(filePath, "filePath");
			return readFilesystemFile(filePath);
		}),

		handleIpc(FS_CHANNELS.READ_TEXT_PREVIEW, async (_event, filePath) => {
			assertNonEmptyString(filePath, "filePath");
			return readTextPreviewFile(filePath);
		}),

		handleIpc(FS_CHANNELS.NEEDS_PREVIEW_CONSENT, (_event, filePath) => {
			assertNonEmptyString(filePath, "filePath");
			return needsPreviewConsent(filePath);
		}),

		handleIpc(FS_CHANNELS.REQUEST_PREVIEW_CONSENT, async (event, filePath) => {
			assertNonEmptyString(filePath, "filePath");
			return requestPreviewConsent(filePath, (scope) =>
				confirmPreviewConsent(scope, BrowserWindow.fromWebContents(event.sender)),
			);
		}),

		handleIpc(FS_CHANNELS.READ_EDITABLE_TEXT, async (_event, filePath) => {
			assertNonEmptyString(filePath, "filePath");
			return readEditableTextFile(filePath);
		}),

		handleIpc(FS_CHANNELS.SAVE_EDITABLE_TEXT, async (_event, filePath, content, options) => {
			assertNonEmptyString(filePath, "filePath");
			if (typeof content !== "string") throw new Error("Invalid content");
			if (typeof options !== "object" || options === null) throw new Error("Invalid options");
			const saveOptions = options as Partial<FsSaveEditableTextOptions>;
			assertNonEmptyString(saveOptions.expectedRevision, "expectedRevision");
			if (saveOptions.force !== undefined && typeof saveOptions.force !== "boolean") {
				throw new Error("Invalid force");
			}
			if (saveOptions.hasBom !== undefined && typeof saveOptions.hasBom !== "boolean") {
				throw new Error("Invalid hasBom");
			}
			return saveEditableTextFile(filePath, content, {
				expectedRevision: saveOptions.expectedRevision,
				force: saveOptions.force,
				hasBom: saveOptions.hasBom,
			});
		}),

		handleIpc(FS_CHANNELS.WRITE_FILE, async (_event, filePath, content, encoding) => {
			assertNonEmptyString(filePath, "filePath");
			if (typeof content !== "string") throw new Error("Invalid content");
			await writeFilesystemFile(filePath, content, encoding === "base64" ? "base64" : "utf8");
		}),

		handleIpc(FS_CHANNELS.STAT, async (_event, filePath) => {
			assertNonEmptyString(filePath, "filePath");
			return statFilesystemPath(filePath);
		}),

		handleIpc(FS_CHANNELS.RENAME, async (_event, oldPath, newPath) => {
			assertNonEmptyString(oldPath, "oldPath");
			assertNonEmptyString(newPath, "newPath");
			await renameFilesystemPath(oldPath, newPath);
		}),

		handleIpc(FS_CHANNELS.DELETE, async (_event, targetPath) => {
			assertNonEmptyString(targetPath, "targetPath");
			await deleteFilesystemPath(targetPath);
		}),

		handleIpc(FS_CHANNELS.MOVE, async (_event, sourcePath, destDir) => {
			assertNonEmptyString(sourcePath, "sourcePath");
			assertNonEmptyString(destDir, "destDir");
			await moveFilesystemPath(sourcePath, destDir);
		}),

		handleIpc(FS_CHANNELS.CREATE_ENTRY, async (_event, parentDirectory, name, kind) => {
			assertNonEmptyString(parentDirectory, "parentDirectory");
			assertNonEmptyString(name, "name");
			if (kind !== "file" && kind !== "directory") throw new Error("Invalid kind");
			return createFilesystemEntry(parentDirectory, name, kind);
		}),

		handleIpc(FS_CHANNELS.CREATE_DIRECTORY, async (_event, dirPath) => {
			assertNonEmptyString(dirPath, "dirPath");
			await createFilesystemDirectory(dirPath);
		}),

		handleIpc(FS_CHANNELS.LIST_FILES_RECURSIVE, async (_event, rootPath, options) => {
			assertNonEmptyString(rootPath, "rootPath");
			return listFilesystemFilesRecursive(rootPath, { includeDirectories: readIncludeDirectories(options) });
		}),

		handleIpc(FS_CHANNELS.LIST_SUB_DIRS, async (_event, dirPath) => {
			assertNonEmptyString(dirPath, "dirPath");
			const resolved = resolve(expandTildePath(dirPath));
			allowProjectRoot(resolved);
			try {
				const entries = await readdir(resolved, { withFileTypes: true });
				const results: FsEntry[] = [];
				for (const entry of entries) {
					if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
					const fullPath = join(resolved, entry.name);
					allowProjectRoot(fullPath);
					try {
						const stats = await stat(fullPath);
						results.push({
							name: entry.name,
							path: fullPath,
							isDirectory: true,
							size: stats.size,
							modifiedAt: stats.mtimeMs,
						});
					} catch {
						// Skip entries we can't stat
					}
				}
				results.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
				return results;
			} catch {
				return [];
			}
		}),

		handleIpc(FS_CHANNELS.WATCH_DIR, async (event, dirPath) => {
			assertNonEmptyString(dirPath, "dirPath");
			if (isSshProjectUri(dirPath)) {
				const existingRemote = remoteWatchers.get(dirPath);
				if (existingRemote) {
					existingRemote.count++;
					trackSenderWatch(event.sender, "remote", dirPath);
					return;
				}
				try {
					const stop = watchRemoteDirectory(dirPath, () => broadcastDirChanged(dirPath));
					remoteWatchers.set(dirPath, { stop, count: 1 });
					trackSenderWatch(event.sender, "remote", dirPath);
				} catch {
					// 与本机分支一致：监听不上不算错误，文件树仍可手动刷新。
				}
				return;
			}
			const resolved = resolve(dirPath);
			const existing = watchers.get(resolved);
			if (existing) {
				existing.count++;
				trackSenderWatch(event.sender, "local", resolved);
				return;
			}
			try {
				const watcher = watch(resolved, (_eventType) => {
					// Debounce to avoid flooding on rapid changes
					const timer = debounceTimers.get(resolved);
					if (timer) clearTimeout(timer);
					debounceTimers.set(
						resolved,
						setTimeout(() => {
							debounceTimers.delete(resolved);
							broadcastDirChanged(resolved);
						}, DEBOUNCE_MS),
					);
				});
				watcher.on("error", () => {
					// Directory deleted or became inaccessible — clean up
					watchers.delete(resolved);
					watcher.close();
				});
				watchers.set(resolved, { watcher, count: 1 });
				trackSenderWatch(event.sender, "local", resolved);
			} catch {
				// Ignore errors (directory may not exist or no permission)
			}
		}),

		handleIpc(FS_CHANNELS.UNWATCH_DIR, async (event, dirPath) => {
			assertNonEmptyString(dirPath, "dirPath");
			if (isSshProjectUri(dirPath)) {
				untrackSenderWatch(event.sender.id, "remote", dirPath);
				releaseRemoteWatch(dirPath);
				return;
			}
			const resolved = resolve(dirPath);
			untrackSenderWatch(event.sender.id, "local", resolved);
			releaseLocalWatch(resolved);
		}),

		handleIpc(CONFIG_CHANNELS.GET, async (): Promise<DesktopConfigSnapshot> => {
			const config = await readDesktopConfig();
			// Ensure all known paths are authorized for file operations
			for (const p of config.projects) allowProjectRoot(p.path);
			for (const p of config.archivedProjects) allowProjectRoot(p.path);
			if (config.workspacePath) allowProjectRoot(config.workspacePath);
			allowProjectRoot(DEFAULT_CONVERSATION_CWD);
			allowProjectRoot(DEFAULT_IM_CONVERSATION_CWD);
			allowProjectRoot(KB_PROCESSING_CWD);
			return {
				...config,
				// 代理口令与 API Key 同级，绝不下发渲染层。
				proxy: redactProxyConfig(config.proxy),
				sandbox: getSandboxCapability(),
				linuxSandbox: getLinuxSandboxCapability(),
				defaultConversationCwd: DEFAULT_CONVERSATION_CWD,
				defaultImConversationCwd: DEFAULT_IM_CONVERSATION_CWD,
				knowledgeProcessingCwd: KB_PROCESSING_CWD,
				grokSessionsDirectory: detectGrokSessionsDirectory().path,
				externalSessionDirectories: collectExternalSessionDirectories(),
				externalSessionDefaultDirectories: collectExternalSessionDefaultDirectories(),
			};
		}),

		handleIpc(CONFIG_CHANNELS.SET, async (_event, config) => {
			if (typeof config !== "object" || config === null) throw new Error("Invalid config");
			const patch = config as Partial<Omit<DesktopConfig, "proxy" | "sessionAssistance">> & {
				proxy?: unknown;
				sessionAssistance?: unknown;
			};
			const next = await updateDesktopConfig((current): DesktopConfig => {
				const withExecutionMode =
					patch.defaultExecutionMode !== undefined
						? withUserExecutionMode(current, normalizeExecutionMode(patch.defaultExecutionMode))
						: current;
				return {
					// updater 在中央队列里拿到最新快照；这张白名单只决定哪些字段允许被补丁改写。
					...current,
					projects: patch.projects ?? current.projects,
					archivedProjects: patch.archivedProjects ?? current.archivedProjects,
					workspacePath: patch.workspacePath ?? current.workspacePath,
					defaultExecutionMode: withExecutionMode.defaultExecutionMode,
					executionModeDefaultSource: withExecutionMode.executionModeDefaultSource,
					fullAccessForSessionsBefore: withExecutionMode.fullAccessForSessionsBefore,
					defaultAgentMode:
						patch.defaultAgentMode !== undefined
							? normalizeAgentMode(patch.defaultAgentMode)
							: current.defaultAgentMode,
					debugMode: patch.debugMode ?? current.debugMode,
					vettaAppPath: patch.vettaAppPath ?? current.vettaAppPath,
					vettaCliAppPath: patch.vettaCliAppPath ?? current.vettaCliAppPath,
					notificationsEnabled: patch.notificationsEnabled ?? current.notificationsEnabled,
					notificationPreferences:
						patch.notificationPreferences !== undefined
							? normalizeNotificationPreferences({
									...current.notificationPreferences,
									...patch.notificationPreferences,
									events: {
										...current.notificationPreferences.events,
										...patch.notificationPreferences.events,
									},
								})
							: current.notificationPreferences,
					linkOpenTarget:
						patch.linkOpenTarget !== undefined
							? normalizeLinkOpenTarget(patch.linkOpenTarget)
							: current.linkOpenTarget,
					language: patch.language ?? current.language,
					inputMcpReferences:
						typeof patch.inputMcpReferences === "boolean" ? patch.inputMcpReferences : current.inputMcpReferences,
					experimental:
						patch.experimental !== undefined
							? normalizeExperimental({ ...current.experimental, ...patch.experimental })
							: current.experimental,
					imageGeneration:
						patch.imageGeneration !== undefined
							? normalizeImageGeneration({ ...current.imageGeneration, ...patch.imageGeneration })
							: current.imageGeneration,
					sessionImport:
						patch.sessionImport !== undefined
							? normalizeSessionImport({ ...current.sessionImport, ...patch.sessionImport })
							: current.sessionImport,
					sessionAssistance: mergeSessionAssistancePreferences(current.sessionAssistance, patch.sessionAssistance),
					knowledgeBase:
						patch.knowledgeBase !== undefined
							? normalizeKnowledgeBase({ ...current.knowledgeBase, ...patch.knowledgeBase })
							: current.knowledgeBase,
					// bindings 整表替换（支持 reset 删键）；GUI/Action 均传完整 map。
					shortcuts: patch.shortcuts !== undefined ? normalizeShortcuts(patch.shortcuts) : current.shortcuts,
					appshot:
						patch.appshot !== undefined
							? normalizeAppshot({ ...current.appshot, ...patch.appshot })
							: current.appshot,
					// 补丁省略 password 即沿用已存口令，渲染层不必回传明文。
					proxy: patch.proxy !== undefined ? mergeProxyConfigPatch(current.proxy, patch.proxy) : current.proxy,
					worktreeCleanup:
						patch.worktreeCleanup !== undefined
							? normalizeWorktreeCleanup({ ...current.worktreeCleanup, ...patch.worktreeCleanup })
							: current.worktreeCleanup,
					swarm:
						patch.swarm !== undefined
							? normalizeSwarmSettings({ ...current.swarm, ...patch.swarm })
							: current.swarm,
					sandboxDirectories:
						patch.sandboxDirectories !== undefined
							? normalizeSandboxDirectories({ ...current.sandboxDirectories, ...patch.sandboxDirectories })
							: current.sandboxDirectories,
				};
			});
			// Allow all known roots for file operations
			for (const p of next.projects) allowProjectRoot(p.path);
			for (const p of next.archivedProjects) allowProjectRoot(p.path);
			if (next.workspacePath) allowProjectRoot(next.workspacePath);
			if (patch.shortcuts !== undefined) {
				const bindings = next.shortcuts?.bindings ?? {};
				shortcuts.notifyBindingsChanged(bindings as Record<string, string>);
			}
			// 代理改动必须立刻生效：用户改完地址不该还得重启应用。
			if (patch.proxy !== undefined) await refreshDesktopProxy();
		}),

		handleIpc(CONFIG_CHANNELS.CHECK_SANDBOX_DIRECTORY, async (_event, path) => {
			assertNonEmptyString(path, "path");
			return (await checkSandboxUserDirectory(path)) ?? null;
		}),

		handleIpc(CONFIG_CHANNELS.RECHECK_SANDBOX, () => recheckSandboxCapability()),

		handleIpc(MODELS_CHANNELS.GET, async () => models.getRendererConfig()),

		handleIpc(MODELS_CHANNELS.SET, async (_event, config) => {
			if (typeof config !== "object" || config === null) throw new Error("Invalid models config");
			await models.replaceConfig(config as ModelsConfig);
		}),

		handleIpc(MODELS_CHANNELS.GET_DIAGNOSTICS, () => getDesktopModelsDiagnostics()),

		handleIpc(MODELS_CHANNELS.COPY_API_KEY, async (_event, providerId) => {
			assertNonEmptyString(providerId, "providerId");
			const keyConfig = await models.getProviderApiKey(providerId.trim());
			const apiKey = keyConfig ? resolveNodeConfigurationValue(keyConfig) : undefined;
			if (!apiKey) return false;

			clipboard.writeText(apiKey);
			if (apiKeyClipboardClearTimer) clearTimeout(apiKeyClipboardClearTimer);
			copiedApiKey = apiKey;
			apiKeyClipboardClearTimer = setTimeout(clearCopiedApiKey, 30_000);
			return true;
		}),

		handleIpc(MODELS_CHANNELS.PROBE, async (_event, ref) => {
			if (typeof ref !== "object" || ref === null) throw new Error("Invalid model probe ref");
			const candidate = ref as { provider?: unknown; model?: unknown };
			assertNonEmptyString(candidate.provider, "provider");
			assertNonEmptyString(candidate.model, "model");
			return probeModelProvider({ provider: candidate.provider, model: candidate.model });
		}),

		handleIpc(MODELS_CHANNELS.OAUTH_LOGIN, async (event, providerId) => {
			assertNonEmptyString(providerId, "providerId");
			return getDesktopProviderOAuthService().login(providerId.trim(), {
				onDeviceCode: (info) => {
					if (!event.sender.isDestroyed()) sendIpc(event.sender, MODELS_CHANNELS.OAUTH_DEVICE, info);
				},
			});
		}),

		handleIpc(MODELS_CHANNELS.OAUTH_LOGOUT, async (_event, providerId) => {
			assertNonEmptyString(providerId, "providerId");
			await getDesktopProviderOAuthService().logout(providerId.trim());
		}),

		handleIpc(MODELS_CHANNELS.OAUTH_STATUS, async () => getDesktopProviderOAuthService().status()),

		handleIpc(MODELS_CHANNELS.OAUTH_CANCEL, async () => {
			getDesktopProviderOAuthService().cancel();
		}),

		handleIpc(MODELS_CHANNELS.FETCH_PROVIDER_MODELS, async (_event, providerName) => {
			if (typeof providerName !== "string" || !providerName.trim()) throw new Error("Invalid provider name");
			return fetchProviderModels(providerName.trim());
		}),

		handleIpc(MODELS_CHANNELS.LOOKUP_MODEL_METADATA, async (_event, modelId) => {
			if (typeof modelId !== "string" || !modelId.trim()) throw new Error("Invalid model id");
			return lookupModelMetadata(modelId.trim());
		}),

		handleIpc(MCP_CHANNELS.LIST_TOOLS, async (_event, serverName, cwd) => {
			if (typeof serverName !== "string" || !serverName.trim()) throw new Error("Invalid server name");
			return getDesktopMcpToolsService().list(serverName.trim(), optionalCwd(cwd));
		}),

		handleIpc(MCP_CHANNELS.LIST_REFERENCEABLE, async (_event, cwd) =>
			listDesktopReferenceableMcpServers(optionalCwd(cwd)),
		),

		handleIpc(MCP_CHANNELS.GET, async () => mcp.getConfig()),

		handleIpc(MCP_CHANNELS.SET, async (_event, config) => {
			await mcp.replaceConfig(config);
			// 不再在保存时 fan-out 重建所有 session。改为每个 session 在用户发
			// prompt 时按需 diff-reload（见 AgentSession._maybeReloadMcpForPrompt）。
			// 这样未使用的 session 不付出代价，且批量任务也能自然感知到变化。
		}),

		handleIpc(MCP_CHANNELS.LOGIN, async (_event, serverName, options) => {
			if (typeof serverName !== "string" || !serverName.trim()) {
				throw new Error("Invalid server name");
			}
			const name = serverName.trim();
			const opts = typeof options === "object" && options !== null ? (options as Record<string, unknown>) : {};
			const optionUrl = typeof opts.url === "string" ? opts.url.trim() : "";
			let oauthClientId = typeof opts.oauthClientId === "string" ? opts.oauthClientId.trim() : "";
			let deviceFlow = opts.oauthDeviceFlow === true;
			let scopes = typeof opts.oauthScopes === "string" ? opts.oauthScopes : "";

			let serverUrl = optionUrl;
			// Read mcp.json for anything not passed by the renderer (re-authorize path).
			if (!serverUrl || !oauthClientId || !deviceFlow || !scopes) {
				const config = await mcp.getConfig();
				const server = config.mcpServers[name];
				if (!serverUrl) {
					if (!server) throw new Error(`MCP server '${name}' not found`);
					if (!isRemoteMcpServer(server) || typeof server.url !== "string" || !server.url.trim()) {
						throw new Error(`MCP server '${name}' is not a remote HTTP server`);
					}
					serverUrl = server.url.trim();
				}
				if (server && isRemoteMcpServer(server)) {
					if (!oauthClientId && typeof server.oauthClientId === "string") {
						oauthClientId = server.oauthClientId.trim();
					}
					if (!deviceFlow && server.oauthDeviceFlow === true) deviceFlow = true;
					if (!scopes && typeof server.oauthScopes === "string") scopes = server.oauthScopes;
				}
			}

			if (deviceFlow) {
				if (!oauthClientId) throw new Error(`MCP server '${name}' is missing oauthClientId for the device flow`);
				await mcpOAuth.loginDevice({
					serverName: name,
					serverUrl,
					clientId: oauthClientId,
					scopes: scopes || undefined,
				});
				return;
			}

			// 旧 SSE 服务器要用 SSE 传输走完授权，换成 Streamable HTTP 拿到的 token 对不上它的端点。
			const configured = (await mcp.getConfig()).mcpServers[name];
			await mcpOAuth.loginBrowser({
				serverName: name,
				serverUrl,
				oauthClientId: oauthClientId || undefined,
				transport: configured?.type === "sse" ? "sse" : "streamable-http",
			});
		}),

		handleIpc(MCP_CHANNELS.LOGOUT, async (_event, serverName) => {
			if (typeof serverName !== "string" || !serverName.trim()) {
				throw new Error("Invalid server name");
			}
			mcpOAuth.logout(serverName.trim());
		}),

		handleIpc(MCP_CHANNELS.HAS_AUTH, async (_event, serverName) => {
			if (typeof serverName !== "string" || !serverName.trim()) return false;
			return mcpOAuth.hasAuth(serverName.trim());
		}),

		handleIpc(MCP_CHANNELS.AUTH_STATUS, async (_event, serverNames) => {
			if (!Array.isArray(serverNames)) return {};
			const result: Record<string, boolean> = {};
			for (const name of serverNames) {
				if (typeof name === "string" && name.trim()) {
					result[name.trim()] = mcpOAuth.hasAuth(name.trim());
				}
			}
			return result;
		}),

		handleIpc(MCP_CHANNELS.GET_SETUP_LOGIN_STATUS, async (_event, serverName) => {
			assertNonEmptyString(serverName, "serverName");
			return getDesktopMcpSetupLoginService().getStatus(serverName.trim());
		}),

		handleIpc(MCP_CHANNELS.START_SETUP_LOGIN, async (_event, serverName, requestId) => {
			assertNonEmptyString(serverName, "serverName");
			assertNonEmptyString(requestId, "requestId");
			return getDesktopMcpSetupLoginService().start(serverName.trim(), requestId.trim());
		}),

		handleIpc(MCP_CHANNELS.CANCEL_SETUP_LOGIN, (_event, requestId) => {
			assertNonEmptyString(requestId, "requestId");
			return getDesktopMcpSetupLoginService().cancel(requestId.trim());
		}),

		handleIpc(MCP_CHANNELS.CLEAR_SETUP_LOGIN, async (_event, serverName) => {
			assertNonEmptyString(serverName, "serverName");
			return getDesktopMcpSetupLoginService().clear(serverName.trim());
		}),
	);

	return () => {
		void getDesktopMcpSetupLoginService().cancelAll();
		// Close all directory watchers
		for (const entry of watchers.values()) entry.watcher.close();
		watchers.clear();
		disposeAllRemoteDirectoryWatchers();
		for (const timer of debounceTimers.values()) clearTimeout(timer);
		debounceTimers.clear();
		if (apiKeyClipboardClearTimer) clearTimeout(apiKeyClipboardClearTimer);
		clearCopiedApiKey();
		disposeChannels();
		disposeModelChanged();
	};
}
