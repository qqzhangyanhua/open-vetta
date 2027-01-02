import type { IpcRenderer, WebUtils } from "electron";
import { APP_SHELL_CHANNELS } from "../../shared/app-shell-ipc.js";
import { CLIPBOARD_CHANNELS } from "../../shared/clipboard-ipc.js";
import { CONFIG_CHANNELS } from "../../shared/config-ipc.js";
import { DEBUG_CHANNELS } from "../../shared/debug-ipc.js";
import { DIAGNOSTICS_CHANNELS } from "../../shared/diagnostics-ipc.js";
import { DIALOG_CHANNELS } from "../../shared/dialog-ipc.js";
import { FILE_TRANSFER_CHANNELS } from "../../shared/file-transfer-ipc.js";
import { FS_CHANNELS } from "../../shared/fs-ipc.js";
import { HOST_BROWSER_OPEN_CHANNEL, type HostBrowserOpenPayload } from "../../shared/host-browser-ipc.js";
import { MCP_CHANNELS } from "../../shared/mcp-ipc.js";
import { MEDIA_CHANNELS } from "../../shared/media-ipc.js";
import { MODELS_CHANNELS } from "../../shared/models-ipc.js";
import { PERMISSIONS_CHANNELS } from "../../shared/permissions-ipc.js";
import { PROJECTS_CHANNELS } from "../../shared/projects-ipc.js";
import { RUNTIMES_CHANNELS } from "../../shared/runtimes-ipc.js";
import { SETTINGS_CHANNELS } from "../../shared/settings-ipc.js";
import { SKILLS_CHANNELS } from "../../shared/skills-ipc.js";
import { UPDATER_CHANNELS } from "../../shared/updater-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc, onIpcEvent } from "./helper.js";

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
			readDir: (dirPath) => invokeIpc(ipc, FS_CHANNELS.READ_DIR, dirPath),
			readFile: (filePath) => invokeIpc(ipc, FS_CHANNELS.READ_FILE, filePath),
			readTextPreviewFile: (filePath) => invokeIpc(ipc, FS_CHANNELS.READ_TEXT_PREVIEW, filePath),
			needsPreviewConsent: (filePath) => invokeIpc(ipc, FS_CHANNELS.NEEDS_PREVIEW_CONSENT, filePath),
			requestPreviewConsent: (filePath) => invokeIpc(ipc, FS_CHANNELS.REQUEST_PREVIEW_CONSENT, filePath),
			readEditableTextFile: (filePath) => invokeIpc(ipc, FS_CHANNELS.READ_EDITABLE_TEXT, filePath),
			saveEditableTextFile: (filePath, content, options) =>
				invokeIpc(ipc, FS_CHANNELS.SAVE_EDITABLE_TEXT, filePath, content, options),
			writeFile: (filePath, content, encoding) =>
				invokeIpc(ipc, FS_CHANNELS.WRITE_FILE, filePath, content, encoding ?? "utf8"),
			stat: (filePath) => invokeIpc(ipc, FS_CHANNELS.STAT, filePath),
			rename: (oldPath, newPath) => invokeIpc(ipc, FS_CHANNELS.RENAME, oldPath, newPath),
			delete: (targetPath) => invokeIpc(ipc, FS_CHANNELS.DELETE, targetPath),
			move: (sourcePath, destDir) => invokeIpc(ipc, FS_CHANNELS.MOVE, sourcePath, destDir),
			prepareDrop: (files, destinationDirectory) => {
				const sourcePaths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean);
				return invokeIpc(ipc, FILE_TRANSFER_CHANNELS.PREPARE_DROP, sourcePaths, destinationDirectory);
			},
			prepareTransfer: (sourcePaths, destinationDirectory) =>
				invokeIpc(ipc, FILE_TRANSFER_CHANNELS.PREPARE_DROP, [...sourcePaths], destinationDirectory),
			commitDrop: (planId, action, conflictPolicy) =>
				invokeIpc(ipc, FILE_TRANSFER_CHANNELS.COMMIT_DROP, planId, action, conflictPolicy),
			cancelDrop: (planId) => invokeIpc(ipc, FILE_TRANSFER_CHANNELS.CANCEL_DROP, planId),
			startDrag: (paths) => ipc.send(FILE_TRANSFER_CHANNELS.START_DRAG, [...paths]),
			cacheDragIcon: (path, pngDataUrl) => ipc.send(FILE_TRANSFER_CHANNELS.CACHE_DRAG_ICON, path, pngDataUrl),
			createEntry: (parentDirectory, name, kind) =>
				invokeIpc(ipc, FS_CHANNELS.CREATE_ENTRY, parentDirectory, name, kind),
			createDirectory: (dirPath) => invokeIpc(ipc, FS_CHANNELS.CREATE_DIRECTORY, dirPath),
			listSubDirs: (dirPath) => invokeIpc(ipc, FS_CHANNELS.LIST_SUB_DIRS, dirPath),
			listFilesRecursive: (rootPath, options) =>
				invokeIpc(
					ipc,
					FS_CHANNELS.LIST_FILES_RECURSIVE,
					rootPath,
					options?.includeDirectories ? { includeDirectories: true } : undefined,
				),
			watchDir: (dirPath) => invokeIpc(ipc, FS_CHANNELS.WATCH_DIR, dirPath),
			unwatchDir: (dirPath) => invokeIpc(ipc, FS_CHANNELS.UNWATCH_DIR, dirPath),
			onDirChanged: (handler) => onIpc(ipc, FS_CHANNELS.DIR_CHANGED, handler),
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
			get: () => invokeIpc(ipc, CONFIG_CHANNELS.GET),
			set: (config) => invokeIpc(ipc, CONFIG_CHANNELS.SET, config),
			checkSandboxDirectory: (path) => invokeIpc(ipc, CONFIG_CHANNELS.CHECK_SANDBOX_DIRECTORY, path),
			recheckSandbox: () => invokeIpc(ipc, CONFIG_CHANNELS.RECHECK_SANDBOX),
			onShortcutsChanged: (handler) => onIpcEvent(ipc, "vetta:shortcuts:changed", handler),
			onProjectsChanged: (handler) => onIpc(ipc, PROJECTS_CHANNELS.CHANGED, handler),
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
			get: () => invokeIpc(ipc, MODELS_CHANNELS.GET),
			set: (config) => invokeIpc(ipc, MODELS_CHANNELS.SET, config),
			getDiagnostics: () => invokeIpc(ipc, MODELS_CHANNELS.GET_DIAGNOSTICS),
			copyApiKey: (providerId) => invokeIpc(ipc, MODELS_CHANNELS.COPY_API_KEY, providerId),
			listPresets: () => invokeIpc(ipc, SETTINGS_CHANNELS.LIST_PRESETS),
			takeMagpieHandoverNotice: () => invokeIpc(ipc, SETTINGS_CHANNELS.TAKE_MAGPIE_HANDOVER_NOTICE),
			refreshPresetModels: (providerId, apiKey, baseUrl) =>
				invokeIpc(ipc, SETTINGS_CHANNELS.REFRESH_PRESET_MODELS, providerId, apiKey, baseUrl),
			refreshPresetCatalog: () => invokeIpc(ipc, SETTINGS_CHANNELS.REFRESH_PRESET_CATALOG),
			onPresetsUpdated: (handler) => onIpc(ipc, MODELS_CHANNELS.PRESETS_UPDATED, handler),
			probe: (ref) => invokeIpc(ipc, MODELS_CHANNELS.PROBE, ref),
			fetchProviderModels: (providerName) => invokeIpc(ipc, MODELS_CHANNELS.FETCH_PROVIDER_MODELS, providerName),
			lookupModelMetadata: (modelId) => invokeIpc(ipc, MODELS_CHANNELS.LOOKUP_MODEL_METADATA, modelId),
			loginOAuth: (providerId) => invokeIpc(ipc, MODELS_CHANNELS.OAUTH_LOGIN, providerId),
			logoutOAuth: (providerId) => invokeIpc(ipc, MODELS_CHANNELS.OAUTH_LOGOUT, providerId),
			oauthStatus: () => invokeIpc(ipc, MODELS_CHANNELS.OAUTH_STATUS),
			cancelOAuth: () => invokeIpc(ipc, MODELS_CHANNELS.OAUTH_CANCEL),
			onOAuthDevice: (handler) => onIpc(ipc, MODELS_CHANNELS.OAUTH_DEVICE, handler),
			onChanged: (handler) => onIpc(ipc, MODELS_CHANNELS.CHANGED, handler),
		},
		mcp: {
			listTools: (serverName, cwd) => invokeIpc(ipc, MCP_CHANNELS.LIST_TOOLS, serverName, cwd),
			listReferenceable: (cwd) => invokeIpc(ipc, MCP_CHANNELS.LIST_REFERENCEABLE, cwd),
			get: () => invokeIpc(ipc, MCP_CHANNELS.GET),
			set: (config) => invokeIpc(ipc, MCP_CHANNELS.SET, config),
			login: (serverName, options) => invokeIpc(ipc, MCP_CHANNELS.LOGIN, serverName, options),
			logout: (serverName) => invokeIpc(ipc, MCP_CHANNELS.LOGOUT, serverName),
			hasAuth: (serverName) => invokeIpc(ipc, MCP_CHANNELS.HAS_AUTH, serverName),
			authStatus: (serverNames) => invokeIpc(ipc, MCP_CHANNELS.AUTH_STATUS, serverNames),
			getSetupLoginStatus: (serverName) => invokeIpc(ipc, MCP_CHANNELS.GET_SETUP_LOGIN_STATUS, serverName),
			startSetupLogin: (serverName, requestId) =>
				invokeIpc(ipc, MCP_CHANNELS.START_SETUP_LOGIN, serverName, requestId),
			cancelSetupLogin: (requestId) => invokeIpc(ipc, MCP_CHANNELS.CANCEL_SETUP_LOGIN, requestId),
			clearSetupLogin: (serverName) => invokeIpc(ipc, MCP_CHANNELS.CLEAR_SETUP_LOGIN, serverName),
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
			getStatus: () => invokeIpc(ipc, RUNTIMES_CHANNELS.GET_STATUS),
			reinstall: (type) => invokeIpc(ipc, RUNTIMES_CHANNELS.REINSTALL, type),
			redetect: () => invokeIpc(ipc, RUNTIMES_CHANNELS.REDETECT),
			installGit: () => invokeIpc(ipc, RUNTIMES_CHANNELS.INSTALL_GIT),
			listShellCandidates: () => invokeIpc(ipc, RUNTIMES_CHANNELS.LIST_SHELL_CANDIDATES),
			probeShellVersions: (paths) => invokeIpc(ipc, RUNTIMES_CHANNELS.PROBE_SHELL_VERSIONS, paths),
			getShellPath: () => invokeIpc(ipc, RUNTIMES_CHANNELS.GET_SHELL_PATH),
			setShellPath: (path) => invokeIpc(ipc, RUNTIMES_CHANNELS.SET_SHELL_PATH, path),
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
