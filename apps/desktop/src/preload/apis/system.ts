import type { IpcRenderer, WebUtils } from "electron";
import { APP_SHELL_CHANNELS } from "../../shared/app-shell-ipc.js";
import { CLIPBOARD_CHANNELS } from "../../shared/clipboard-ipc.js";
import { DEBUG_CHANNELS } from "../../shared/debug-ipc.js";
import { DIAGNOSTICS_CHANNELS } from "../../shared/diagnostics-ipc.js";
import { DIALOG_CHANNELS } from "../../shared/dialog-ipc.js";
import { HOST_BROWSER_OPEN_CHANNEL, type HostBrowserOpenPayload } from "../../shared/host-browser-ipc.js";
import { MEDIA_CHANNELS } from "../../shared/media-ipc.js";
import { PERMISSIONS_CHANNELS } from "../../shared/permissions-ipc.js";
import { PROJECTS_CHANNELS } from "../../shared/projects-ipc.js";
import { SETTINGS_CHANNELS } from "../../shared/settings-ipc.js";
import { SKILLS_CHANNELS } from "../../shared/skills-ipc.js";
import { UPDATER_CHANNELS } from "../../shared/updater-ipc.js";
import type { DesktopApi } from "../api.js";
import {
	FS_NEEDS_PREVIEW_CONSENT_CHANNEL,
	FS_READ_TEXT_PREVIEW_CHANNEL,
	FS_REQUEST_PREVIEW_CONSENT_CHANNEL,
} from "../fs-types.js";
import { invokeIpc, onIpc, onIpcEvent, onIpcVoidEvent } from "./helper.js";

export function createSystemApi(
	ipc: IpcRenderer,
	webUtils: WebUtils,
): Pick<
	DesktopApi,
	| "dialog"
	| "theme"
	| "fs"
	| "skills"
	| "config"
	| "knowledge"
	| "models"
	| "mcp"
	| "media"
	| "runtimes"
	| "settings"
	| "shell"
	| "clipboard"
	| "window"
	| "updater"
	| "debug"
	| "diagnostics"
	| "permissions"
> {
	return {
		dialog: {
			selectFolder: () => invokeIpc(ipc, DIALOG_CHANNELS.SELECT_FOLDER),
			selectFolders: () => invokeIpc(ipc, DIALOG_CHANNELS.SELECT_FOLDERS),
			selectImages: () => invokeIpc(ipc, DIALOG_CHANNELS.SELECT_IMAGES),
			selectFiles: (defaultPath) => invokeIpc(ipc, DIALOG_CHANNELS.SELECT_FILES, defaultPath),
			selectFile: (options) => invokeIpc(ipc, DIALOG_CHANNELS.SELECT_FILE, options),
			openFileContents: (options) => invokeIpc(ipc, DIALOG_CHANNELS.OPEN_FILE_CONTENTS, options),
			saveHtml: (defaultFileName, content) => invokeIpc(ipc, DIALOG_CHANNELS.SAVE_HTML, defaultFileName, content),
			saveData: (defaultFileName, content, encoding, options) =>
				invokeIpc(ipc, DIALOG_CHANNELS.SAVE_DATA, defaultFileName, content, encoding, options),
			saveCopy: (sourcePath, options) => invokeIpc(ipc, DIALOG_CHANNELS.SAVE_COPY, sourcePath, options),
			persistImages: (sessionId, images) => invokeIpc(ipc, DIALOG_CHANNELS.PERSIST_IMAGES, sessionId, images),
			persistImageFiles: async (sessionId, files) => {
				const images = await Promise.all(
					files.map(async (file) => {
						const path = webUtils.getPathForFile(file);
						return {
							id: crypto.randomUUID(),
							mimeType: file.type || "image/png",
							source: path
								? ({ kind: "file-path", path } as const)
								: ({ kind: "bytes", data: await file.arrayBuffer() } as const),
						};
					}),
				);
				return invokeIpc(ipc, DIALOG_CHANNELS.PERSIST_IMAGE_FILES, sessionId, images);
			},
			persistPastedText: (sessionId, id, text) =>
				invokeIpc(ipc, DIALOG_CHANNELS.PERSIST_PASTED_TEXT, sessionId, id, text),
			stageLocalAttachments: (sessionId, paths) =>
				invokeIpc(ipc, DIALOG_CHANNELS.STAGE_LOCAL_ATTACHMENTS, sessionId, [...paths]),
		},
		theme: {
			set: (mode) => invokeIpc(ipc, APP_SHELL_CHANNELS.THEME_SET, mode),
			getNative: () => invokeIpc(ipc, APP_SHELL_CHANNELS.THEME_GET_NATIVE),
			onNativeChanged: (handler) => onIpc(ipc, APP_SHELL_CHANNELS.THEME_NATIVE_CHANGED, handler),
		},
		fs: {
			readDir: (dirPath) => ipc.invoke("vetta:fs:read-dir", dirPath),
			readFile: (filePath) => ipc.invoke("vetta:fs:read-file", filePath),
			readTextPreviewFile: (filePath) => ipc.invoke(FS_READ_TEXT_PREVIEW_CHANNEL, filePath),
			needsPreviewConsent: (filePath) => ipc.invoke(FS_NEEDS_PREVIEW_CONSENT_CHANNEL, filePath),
			requestPreviewConsent: (filePath) => ipc.invoke(FS_REQUEST_PREVIEW_CONSENT_CHANNEL, filePath),
			readEditableTextFile: (filePath) => ipc.invoke("vetta:fs:read-editable-text", filePath),
			saveEditableTextFile: (filePath, content, options) =>
				ipc.invoke("vetta:fs:save-editable-text", filePath, content, options),
			writeFile: (filePath, content, encoding) =>
				ipc.invoke("vetta:fs:write-file", filePath, content, encoding ?? "utf8"),
			stat: (filePath) => ipc.invoke("vetta:fs:stat", filePath),
			rename: (oldPath, newPath) => ipc.invoke("vetta:fs:rename", oldPath, newPath),
			delete: (targetPath) => ipc.invoke("vetta:fs:delete", targetPath),
			move: (sourcePath, destDir) => ipc.invoke("vetta:fs:move", sourcePath, destDir),
			prepareDrop: (files, destinationDirectory) => {
				const sourcePaths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean);
				return ipc.invoke("vetta:file-transfer:prepare-drop", sourcePaths, destinationDirectory);
			},
			prepareTransfer: (sourcePaths, destinationDirectory) =>
				ipc.invoke("vetta:file-transfer:prepare-drop", [...sourcePaths], destinationDirectory),
			commitDrop: (planId, action, conflictPolicy) =>
				ipc.invoke("vetta:file-transfer:commit-drop", planId, action, conflictPolicy),
			cancelDrop: (planId) => ipc.invoke("vetta:file-transfer:cancel-drop", planId),
			startDrag: (paths) => ipc.send("vetta:file-transfer:start-drag", [...paths]),
			cacheDragIcon: (path, pngDataUrl) => ipc.send("vetta:file-transfer:cache-drag-icon", path, pngDataUrl),
			createEntry: (parentDirectory, name, kind) => ipc.invoke("vetta:fs:create-entry", parentDirectory, name, kind),
			createDirectory: (dirPath) => ipc.invoke("vetta:fs:create-directory", dirPath),
			listSubDirs: (dirPath) => ipc.invoke("vetta:fs:list-sub-dirs", dirPath),
			listFilesRecursive: (rootPath, options) =>
				ipc.invoke(
					"vetta:fs:list-files-recursive",
					rootPath,
					options?.includeDirectories ? { includeDirectories: true } : undefined,
				),
			watchDir: (dirPath) => ipc.invoke("vetta:fs:watch-dir", dirPath),
			unwatchDir: (dirPath) => ipc.invoke("vetta:fs:unwatch-dir", dirPath),
			onDirChanged: (handler) => onIpcEvent(ipc, "vetta:fs:dir-changed", handler),
			pathForFile: (file) => webUtils.getPathForFile(file),
		},
		skills: {
			list: (cwd) => invokeIpc(ipc, SKILLS_CHANNELS.LIST, cwd),
			installFromMarketSlug: (type, slug) => invokeIpc(ipc, SKILLS_CHANNELS.INSTALL_FROM_MARKET_SLUG, type, slug),
			importCustom: (archiveBuffer) => invokeIpc(ipc, SKILLS_CHANNELS.IMPORT_CUSTOM, archiveBuffer),
			uninstall: (name, type) => invokeIpc(ipc, SKILLS_CHANNELS.UNINSTALL, name, type),
			toggle: async (name) => {
				await invokeIpc(ipc, SKILLS_CHANNELS.TOGGLE, name);
			},
			getMarketManifest: () => invokeIpc(ipc, SKILLS_CHANNELS.GET_MARKET_MANIFEST),
			getSkillMdPath: (name, type) => invokeIpc(ipc, SKILLS_CHANNELS.GET_SKILL_MD_PATH, name, type),
			readSwarm: (name) => invokeIpc(ipc, SKILLS_CHANNELS.SWARM_READ, name),
			previewSwarmWrite: (request) => invokeIpc(ipc, SKILLS_CHANNELS.SWARM_PREVIEW, request),
			createSwarm: (input) => invokeIpc(ipc, SKILLS_CHANNELS.SWARM_CREATE, input),
			updateSwarm: (input) => invokeIpc(ipc, SKILLS_CHANNELS.SWARM_UPDATE, input),
			convertSwarmToRegular: (name) => invokeIpc(ipc, SKILLS_CHANNELS.SWARM_CONVERT_TO_REGULAR, name),
			convertRegularToSwarm: (name) => invokeIpc(ipc, SKILLS_CHANNELS.SWARM_CONVERT_FROM_REGULAR, name),
			onChanged: (handler) => onIpc(ipc, SKILLS_CHANNELS.CHANGED, handler),
		},
		config: {
			get: () => ipc.invoke("vetta:config:get"),
			set: (config) => ipc.invoke("vetta:config:set", config),
			checkSandboxDirectory: (path) => ipc.invoke("vetta:config:check-sandbox-directory", path),
			recheckSandbox: () => ipc.invoke("vetta:config:recheck-sandbox"),
			onShortcutsChanged: (handler) => onIpcEvent(ipc, "vetta:shortcuts:changed", handler),
			onProjectsChanged: (handler) => onIpcVoidEvent(ipc, PROJECTS_CHANNELS.CHANGED, handler),
		},
		knowledge: {
			scanNow: () => ipc.invoke("vetta:kb:scan-now"),
			retryFailed: () => ipc.invoke("vetta:kb:retry-failed"),
			reload: () => ipc.invoke("vetta:kb:reload"),
			list: () => ipc.invoke("vetta:kb:list"),
			listDir: (kbId, relPath) => ipc.invoke("vetta:kb:list-dir", kbId, relPath),
			fileStatuses: () => ipc.invoke("vetta:kb:statuses"),
			addFiles: (kbId, sourcePaths, move) => ipc.invoke("vetta:kb:add-files", kbId, sourcePaths, move),
			deleteEntry: (kbId, relPath) => ipc.invoke("vetta:kb:delete-entry", kbId, relPath),
			renameEntry: (kbId, relPath, newName) => ipc.invoke("vetta:kb:rename-entry", kbId, relPath, newName),
			create: (name) => ipc.invoke("vetta:kb:create", name),
			delete: (name) => ipc.invoke("vetta:kb:delete", name),
			rename: (oldName, newName) => ipc.invoke("vetta:kb:rename", oldName, newName),
			clearWiki: () => ipc.invoke("vetta:kb:clear-wiki"),
			clearRecords: () => ipc.invoke("vetta:kb:clear-records"),
			deleteWiki: (kbId, relPaths) => ipc.invoke("vetta:kb:delete-wiki", kbId, relPaths),
			isProcessing: () => ipc.invoke("vetta:kb:is-processing"),
			onProcessingChanged: (handler) => onIpcEvent(ipc, "vetta:kb:processing-changed", handler),
			onStatusesChanged: (handler) => onIpcEvent(ipc, "vetta:kb:statuses-changed", handler),
		},
		models: {
			get: () => ipc.invoke("vetta:models:get"),
			set: (config) => ipc.invoke("vetta:models:set", config),
			getDiagnostics: () => ipc.invoke("vetta:models:get-diagnostics"),
			copyApiKey: (providerId) => ipc.invoke("vetta:models:copy-api-key", providerId),
			listPresets: () => invokeIpc(ipc, SETTINGS_CHANNELS.LIST_PRESETS),
			takeMagpieHandoverNotice: () => invokeIpc(ipc, SETTINGS_CHANNELS.TAKE_MAGPIE_HANDOVER_NOTICE),
			refreshPresetModels: (providerId, apiKey, baseUrl) =>
				invokeIpc(ipc, SETTINGS_CHANNELS.REFRESH_PRESET_MODELS, providerId, apiKey, baseUrl),
			refreshPresetCatalog: () => invokeIpc(ipc, SETTINGS_CHANNELS.REFRESH_PRESET_CATALOG),
			onPresetsUpdated: (handler) => onIpcVoidEvent(ipc, "vetta:models:presets-updated", handler),
			probe: (ref) => ipc.invoke("vetta:models:probe", ref),
			fetchProviderModels: (providerName) => ipc.invoke("vetta:models:fetch-provider-models", providerName),
			lookupModelMetadata: (modelId) => ipc.invoke("vetta:models:lookup-model-metadata", modelId),
			loginOAuth: (providerId) => ipc.invoke("vetta:models:oauth-login", providerId),
			logoutOAuth: (providerId) => ipc.invoke("vetta:models:oauth-logout", providerId),
			oauthStatus: () => ipc.invoke("vetta:models:oauth-status"),
			cancelOAuth: () => ipc.invoke("vetta:models:oauth-cancel"),
			onOAuthDevice: (handler) => onIpcEvent(ipc, "vetta:models:oauth-device", handler),
			onChanged: (handler) => onIpcEvent(ipc, "vetta:models:changed", handler),
		},
		mcp: {
			listTools: (serverName, cwd) => ipc.invoke("vetta:mcp:list-tools", serverName, cwd),
			listReferenceable: (cwd) => ipc.invoke("vetta:mcp:list-referenceable", cwd),
			get: () => ipc.invoke("vetta:mcp:get"),
			set: (config) => ipc.invoke("vetta:mcp:set", config),
			login: (serverName, options) => ipc.invoke("vetta:mcp:login", serverName, options),
			logout: (serverName) => ipc.invoke("vetta:mcp:logout", serverName),
			hasAuth: (serverName) => ipc.invoke("vetta:mcp:has-auth", serverName),
			authStatus: (serverNames) => ipc.invoke("vetta:mcp:auth-status", serverNames),
			getSetupLoginStatus: (serverName) => ipc.invoke("vetta:mcp:get-setup-login-status", serverName),
			startSetupLogin: (serverName, requestId) => ipc.invoke("vetta:mcp:start-setup-login", serverName, requestId),
			cancelSetupLogin: (requestId) => ipc.invoke("vetta:mcp:cancel-setup-login", requestId),
			clearSetupLogin: (serverName) => ipc.invoke("vetta:mcp:clear-setup-login", serverName),
		},
		media: {
			listProviders: () => invokeIpc(ipc, MEDIA_CHANNELS.LIST_PROVIDERS),
			customImageProviders: {
				list: () => invokeIpc(ipc, MEDIA_CHANNELS.CUSTOM_PROVIDERS_LIST),
				save: (input) => invokeIpc(ipc, MEDIA_CHANNELS.CUSTOM_PROVIDERS_SAVE, input),
				remove: (id) => invokeIpc(ipc, MEDIA_CHANNELS.CUSTOM_PROVIDERS_REMOVE, id),
				fetchModels: (request) => invokeIpc(ipc, MEDIA_CHANNELS.CUSTOM_PROVIDERS_FETCH_MODELS, request),
			},
			getAudioMetadata: (filePath) => invokeIpc(ipc, MEDIA_CHANNELS.AUDIO_METADATA, filePath),
		},
		runtimes: {
			getStatus: () => ipc.invoke("vetta:runtimes:get-status"),
			reinstall: (type) => ipc.invoke("vetta:runtimes:reinstall", type),
			redetect: () => ipc.invoke("vetta:runtimes:redetect"),
			installGit: () => ipc.invoke("vetta:runtimes:install-git"),
			listShellCandidates: () => ipc.invoke("vetta:runtimes:list-shell-candidates"),
			probeShellVersions: (paths) => ipc.invoke("vetta:runtimes:probe-shell-versions", paths),
			getShellPath: () => ipc.invoke("vetta:runtimes:get-shell-path"),
			setShellPath: (path) => ipc.invoke("vetta:runtimes:set-shell-path", path),
		},
		settings: {
			getModelTransport: () => invokeIpc(ipc, SETTINGS_CHANNELS.GET_MODEL_TRANSPORT),
			setModelTransport: (transport) => invokeIpc(ipc, SETTINGS_CHANNELS.SET_MODEL_TRANSPORT, transport),
		},
		shell: {
			showInFolder: (fullPath) => invokeIpc(ipc, APP_SHELL_CHANNELS.SHELL_SHOW_IN_FOLDER, fullPath),
			showItemInFolder: (fullPath) => invokeIpc(ipc, APP_SHELL_CHANNELS.SHELL_SHOW_ITEM_IN_FOLDER, fullPath),
			openExternal: (url) => invokeIpc(ipc, APP_SHELL_CHANNELS.SHELL_OPEN_EXTERNAL, url),
			onOpenWorkspaceBrowserUrl: (handler) =>
				onIpcEvent<HostBrowserOpenPayload>(ipc, HOST_BROWSER_OPEN_CHANNEL, handler),
		},
		clipboard: {
			writeImage: (dataUrl) => invokeIpc(ipc, CLIPBOARD_CHANNELS.WRITE_IMAGE, dataUrl),
			writeUserMessage: (request) => invokeIpc(ipc, CLIPBOARD_CHANNELS.WRITE_USER_MESSAGE, request),
			pasteUserMessage: (sessionId) => invokeIpc(ipc, CLIPBOARD_CHANNELS.PASTE_USER_MESSAGE, sessionId),
		},
		window: {
			minimize: () => invokeIpc(ipc, APP_SHELL_CHANNELS.WINDOW_MINIMIZE),
			maximize: () => invokeIpc(ipc, APP_SHELL_CHANNELS.WINDOW_MAXIMIZE),
			close: () => invokeIpc(ipc, APP_SHELL_CHANNELS.WINDOW_CLOSE),
			isMaximized: () => invokeIpc(ipc, APP_SHELL_CHANNELS.WINDOW_IS_MAXIMIZED),
			onMaximizedChanged: (handler) => onIpc(ipc, APP_SHELL_CHANNELS.WINDOW_MAXIMIZED_CHANGED, handler),
			toggleAlwaysOnTop: () => invokeIpc(ipc, APP_SHELL_CHANNELS.WINDOW_TOGGLE_ALWAYS_ON_TOP),
			isAlwaysOnTop: () => invokeIpc(ipc, APP_SHELL_CHANNELS.WINDOW_IS_ALWAYS_ON_TOP),
			captureRegion: (rect, defaultFileName) =>
				invokeIpc(ipc, APP_SHELL_CHANNELS.WINDOW_CAPTURE_REGION, rect, defaultFileName),
		},
		updater: {
			check: () => invokeIpc(ipc, UPDATER_CHANNELS.CHECK),
			sync: () => invokeIpc(ipc, UPDATER_CHANNELS.SYNC),
			getState: () => invokeIpc(ipc, UPDATER_CHANNELS.GET_STATE),
			getCurrentVersion: () => invokeIpc(ipc, UPDATER_CHANNELS.GET_CURRENT_VERSION),
			getCurrentReleaseNote: () => invokeIpc(ipc, UPDATER_CHANNELS.GET_CURRENT_RELEASE_NOTE),
			download: () => invokeIpc(ipc, UPDATER_CHANNELS.DOWNLOAD),
			install: () => invokeIpc(ipc, UPDATER_CHANNELS.INSTALL),
			dismiss: () => invokeIpc(ipc, UPDATER_CHANNELS.DISMISS),
			cancel: () => invokeIpc(ipc, UPDATER_CHANNELS.CANCEL),
			onStateChanged: (handler) => onIpc(ipc, UPDATER_CHANNELS.STATE_CHANGED, handler),
		},
		debug: {
			parseToolCalls: (sessionPath) => invokeIpc(ipc, DEBUG_CHANNELS.PARSE_TOOL_CALLS, sessionPath),
			listRequestFiles: (projectName, sessionId) =>
				invokeIpc(ipc, DEBUG_CHANNELS.LIST_REQUEST_FILES, projectName, sessionId),
			clearDebugDir: () => invokeIpc(ipc, DEBUG_CHANNELS.CLEAR_DEBUG_DIR),
		},
		diagnostics: {
			exportDiagnosticsPackage: (options) => invokeIpc(ipc, DIAGNOSTICS_CHANNELS.EXPORT, options),
			getLogDir: () => invokeIpc(ipc, DIAGNOSTICS_CHANNELS.GET_LOG_DIR),
		},
		permissions: {
			checkAll: () => invokeIpc(ipc, PERMISSIONS_CHANNELS.CHECK_ALL),
			openPane: (kind) => invokeIpc(ipc, PERMISSIONS_CHANNELS.OPEN_PANE, kind),
		},
	};
}
