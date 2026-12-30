import type { IpcRenderer, IpcRendererEvent } from "electron";
import type { TerminalAppearanceSettings } from "../../shared/terminal-appearance.js";
import { TERMINAL_CHANNELS, type TerminalEventEnvelope } from "../../shared/terminal-ipc.js";
import type { DesktopApi } from "../api.js";

export function createTerminalApi(ipc: IpcRenderer): Pick<DesktopApi, "terminal"> {
	return {
		terminal: {
			capabilities: () => ipc.invoke(TERMINAL_CHANNELS.CAPABILITIES),
			open: (request) => ipc.invoke(TERMINAL_CHANNELS.OPEN, request),
			write: (terminalId, data) => ipc.invoke(TERMINAL_CHANNELS.WRITE, terminalId, data),
			resize: (terminalId, cols, rows) => ipc.invoke(TERMINAL_CHANNELS.RESIZE, terminalId, cols, rows),
			foregroundProcess: (terminalId) => ipc.invoke(TERMINAL_CHANNELS.FOREGROUND, terminalId),
			detach: (terminalId) => ipc.invoke(TERMINAL_CHANNELS.DETACH, terminalId),
			close: (terminalId) => ipc.invoke(TERMINAL_CHANNELS.CLOSE, terminalId),
			closeBySessionKey: (sessionKey) => ipc.invoke(TERMINAL_CHANNELS.CLOSE_BY_KEY, sessionKey),
			daemonStatus: () => ipc.invoke(TERMINAL_CHANNELS.DAEMON_STATUS),
			shutdownDaemon: () => ipc.invoke(TERMINAL_CHANNELS.DAEMON_SHUTDOWN),
			saveSnapshot: (tabId, text) => ipc.invoke(TERMINAL_CHANNELS.SNAPSHOT_SAVE, tabId, text),
			loadSnapshot: (tabId) => ipc.invoke(TERMINAL_CHANNELS.SNAPSHOT_LOAD, tabId),
			listQuickCommands: (cwd) => ipc.invoke(TERMINAL_CHANNELS.QUICK_COMMANDS_LIST, cwd),
			saveQuickCommand: (input) => ipc.invoke(TERMINAL_CHANNELS.QUICK_COMMANDS_SAVE, input),
			deleteQuickCommand: (id) => ipc.invoke(TERMINAL_CHANNELS.QUICK_COMMANDS_DELETE, id),
			getAppearance: () => ipc.invoke(TERMINAL_CHANNELS.APPEARANCE_GET),
			setAppearance: (settings) => ipc.invoke(TERMINAL_CHANNELS.APPEARANCE_SET, settings),
			detectExternalConfigs: () => ipc.invoke(TERMINAL_CHANNELS.APPEARANCE_DETECT_CONFIGS),
			importExternalConfig: (kind, configPath) =>
				ipc.invoke(TERMINAL_CHANNELS.APPEARANCE_IMPORT_CONFIG, kind, configPath),
			chooseAndImportExternalConfig: (kind) => ipc.invoke(TERMINAL_CHANNELS.APPEARANCE_CHOOSE_IMPORT, kind),
			onAppearanceChanged: (listener) => {
				const handler = (_event: IpcRendererEvent, settings: TerminalAppearanceSettings): void =>
					listener(settings);
				ipc.on(TERMINAL_CHANNELS.APPEARANCE_CHANGED, handler);
				return () => ipc.removeListener(TERMINAL_CHANNELS.APPEARANCE_CHANGED, handler);
			},
			onEvent: (listener) => {
				const handler = (_event: IpcRendererEvent, envelope: TerminalEventEnvelope): void => listener(envelope);
				ipc.on(TERMINAL_CHANNELS.EVENT, handler);
				return () => ipc.removeListener(TERMINAL_CHANNELS.EVENT, handler);
			},
		},
	};
}
