import { BrowserWindow, dialog, ipcMain, type WebContents } from "electron";
import {
	type DetectedExternalTerminalConfig,
	type ExternalTerminalConfigKind,
	type ExternalTerminalImportResult,
	normalizeTerminalAppearance,
	type TerminalAppearanceSettings,
} from "../../shared/terminal-appearance.js";
import {
	clampTerminalSize,
	type OpenTerminalRequest,
	type OpenTerminalResult,
	TERMINAL_CHANNELS,
	type TerminalCapabilities,
	type TerminalDaemonStatus,
} from "../../shared/terminal-ipc.js";
import type {
	TerminalQuickCommand,
	TerminalQuickCommandInput,
	TerminalQuickCommandsSnapshot,
} from "../../shared/terminal-quick-commands.js";
import {
	disposeAllTerminals,
	getDesktopTerminalAppearanceService,
	getDesktopTerminalDaemonStatus,
	getDesktopTerminalQuickCommandsService,
	getDesktopTerminalService,
	hasActiveTerminals,
	setTerminalAppearanceChangeListener,
	setTerminalServiceForTests,
	shutdownDesktopTerminalDaemon,
} from "../terminal/host.js";
import { TerminalSnapshotStore } from "../terminal/snapshot-store.js";

export { disposeAllTerminals, hasActiveTerminals, setTerminalServiceForTests };

let snapshots: TerminalSnapshotStore | undefined;

function snapshotStore(): TerminalSnapshotStore {
	if (!snapshots) snapshots = new TerminalSnapshotStore();
	return snapshots;
}

function terminalService() {
	return getDesktopTerminalService();
}

function requireString(value: unknown, field: string): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`terminal: ${field} must be a non-empty string`);
	}
	return value;
}

function parseOpenRequest(value: unknown): OpenTerminalRequest {
	if (typeof value !== "object" || value === null) throw new Error("terminal: open request must be an object");
	const input = value as Record<string, unknown>;
	const cwd = requireString(input.cwd, "cwd");
	const size = clampTerminalSize(Number(input.cols), Number(input.rows));
	const sessionKey =
		typeof input.sessionKey === "string" && input.sessionKey.trim().length > 0
			? input.sessionKey.trim().slice(0, 160)
			: undefined;
	return { cwd, cols: size.cols, rows: size.rows, ...(sessionKey ? { sessionKey } : {}) };
}

function parseQuickCommandInput(value: unknown): TerminalQuickCommandInput {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("terminal: quick command input must be an object");
	}
	const input = value as Record<string, unknown>;
	const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : undefined;
	const label = requireString(input.label, "label");
	const command = requireString(input.command, "command");
	const scope = input.scope === "project" ? "project" : input.scope === "global" ? "global" : null;
	if (!scope) throw new Error("terminal: quick command scope must be 'global' or 'project'");
	const projectCwd =
		typeof input.projectCwd === "string" && input.projectCwd.trim() ? input.projectCwd.trim() : undefined;
	return {
		...(id ? { id } : {}),
		label,
		command,
		scope,
		...(projectCwd ? { projectCwd } : {}),
		appendEnter: input.appendEnter !== false,
	};
}

function parseExternalTerminalConfigKind(value: unknown): ExternalTerminalConfigKind {
	if (value === "ghostty" || value === "kitty" || value === "warp") return value;
	throw new Error("terminal: external config kind must be 'ghostty', 'kitty', or 'warp'");
}

/** 单次 write 的上限：正常输入远小于此，超大载荷只可能是坏调用。 */
const MAX_WRITE_LENGTH = 1024 * 1024;

/** 快照上报的上限；主进程还会再按字节截断一次。 */
const MAX_SNAPSHOT_LENGTH = 4 * 1024 * 1024;

const TERMINAL_DATA_COALESCE_MS = 12;
const TERMINAL_DATA_COALESCE_MAX_BYTES = 32 * 1024;

function attachSubscription(sender: WebContents, terminalId: string): void {
	const session = terminalService().get(terminalId);
	if (!session) return;
	// Leading-edge + burst coalescing: the first chunk sends immediately (0ms typing latency),
	// while high-throughput bursts (build/test logs) are joined into ~12ms / 32KB frames.
	let pendingChunks: string[] = [];
	let pendingLength = 0;
	let flushTimer: ReturnType<typeof setTimeout> | undefined;

	const flushPending = (): void => {
		if (flushTimer !== undefined) {
			clearTimeout(flushTimer);
			flushTimer = undefined;
		}
		if (pendingChunks.length === 0) return;
		const data = pendingChunks.length === 1 ? pendingChunks[0]! : pendingChunks.join("");
		pendingChunks = [];
		pendingLength = 0;
		if (!sender.isDestroyed()) {
			sender.send(TERMINAL_CHANNELS.EVENT, { terminalId, event: { kind: "data", data } });
		}
	};

	const unsubscribe = session.subscribe((event) => {
		if (sender.isDestroyed()) return;
		if (event.kind === "data") {
			if (flushTimer === undefined && pendingChunks.length === 0) {
				sender.send(TERMINAL_CHANNELS.EVENT, { terminalId, event });
				flushTimer = setTimeout(flushPending, TERMINAL_DATA_COALESCE_MS);
				flushTimer.unref?.();
				return;
			}
			pendingChunks.push(event.data);
			pendingLength += event.data.length;
			if (pendingLength >= TERMINAL_DATA_COALESCE_MAX_BYTES) {
				flushPending();
			} else if (flushTimer === undefined) {
				flushTimer = setTimeout(flushPending, TERMINAL_DATA_COALESCE_MS);
				flushTimer.unref?.();
			}
			return;
		}
		flushPending();
		if (!sender.isDestroyed()) {
			sender.send(TERMINAL_CHANNELS.EVENT, { terminalId, event });
		}
	});
	const cleanup = (): void => {
		if (flushTimer !== undefined) {
			clearTimeout(flushTimer);
			flushTimer = undefined;
		}
		pendingChunks = [];
		pendingLength = 0;
		unsubscribe();
	};
	// 会话随 owner 一起回收；这里只解绑事件转发，避免往已销毁的帧里灌数据。
	sender.once("destroyed", cleanup);
	sender.once("did-navigate", cleanup);
	sender.once("render-process-gone", cleanup);
}

export function registerTerminalIpc(): () => void {
	const ownedWebContents = new Set<WebContents>();

	const trackOwner = (sender: WebContents): void => {
		if (ownedWebContents.has(sender)) return;
		ownedWebContents.add(sender);
		const release = (): void => {
			ownedWebContents.delete(sender);
			terminalService().disposeOwnedBy(sender.id);
		};
		sender.once("destroyed", release);
		sender.once("did-navigate", release);
		// 渲染进程崩溃时 WebContents 还活着，既不 destroyed 也不 navigate；不接这一条的话
		// 那一批 PTY 要挂到用户手动刷新为止。
		sender.once("render-process-gone", release);
	};

	ipcMain.handle(TERMINAL_CHANNELS.CAPABILITIES, (): TerminalCapabilities => terminalService().capabilities());

	ipcMain.handle(TERMINAL_CHANNELS.OPEN, async (event, request: unknown): Promise<OpenTerminalResult> => {
		const parsed = parseOpenRequest(request);
		trackOwner(event.sender);
		const result = await terminalService().open(event.sender.id, parsed);
		attachSubscription(event.sender, result.terminalId);
		return result;
	});

	ipcMain.handle(TERMINAL_CHANNELS.WRITE, (_event, terminalId: unknown, data: unknown) => {
		const id = requireString(terminalId, "terminalId");
		if (typeof data !== "string") throw new Error("terminal: data must be a string");
		if (data.length > MAX_WRITE_LENGTH) throw new Error("terminal: data too large");
		terminalService().get(id)?.write(data);
	});

	ipcMain.handle(TERMINAL_CHANNELS.RESIZE, (_event, terminalId: unknown, cols: unknown, rows: unknown) => {
		const id = requireString(terminalId, "terminalId");
		const size = clampTerminalSize(Number(cols), Number(rows));
		terminalService().get(id)?.resize(size.cols, size.rows);
	});

	ipcMain.handle(TERMINAL_CHANNELS.FOREGROUND, (_event, terminalId: unknown): string | null => {
		const id = requireString(terminalId, "terminalId");
		return terminalService().get(id)?.foregroundProcess() ?? null;
	});

	ipcMain.handle(TERMINAL_CHANNELS.DETACH, (_event, terminalId: unknown) => {
		terminalService().detach(requireString(terminalId, "terminalId"));
	});

	ipcMain.handle(TERMINAL_CHANNELS.CLOSE, (_event, terminalId: unknown) => {
		terminalService().dispose(requireString(terminalId, "terminalId"));
	});

	ipcMain.handle(TERMINAL_CHANNELS.CLOSE_BY_KEY, async (_event, sessionKey: unknown) => {
		await terminalService().disposeBySessionKey(requireString(sessionKey, "sessionKey"));
	});

	ipcMain.handle(TERMINAL_CHANNELS.DAEMON_STATUS, async (): Promise<TerminalDaemonStatus> => {
		return await getDesktopTerminalDaemonStatus();
	});

	ipcMain.handle(TERMINAL_CHANNELS.DAEMON_SHUTDOWN, async (): Promise<boolean> => {
		return await shutdownDesktopTerminalDaemon();
	});

	ipcMain.handle(TERMINAL_CHANNELS.SNAPSHOT_SAVE, async (_event, tabId: unknown, text: unknown) => {
		const id = requireString(tabId, "tabId");
		if (typeof text !== "string") throw new Error("terminal: snapshot text must be a string");
		// 上报过大就截断而不是报错：快照是尽力而为的东西，丢一部分好过丢整份。
		await snapshotStore().save(id, text.slice(-MAX_SNAPSHOT_LENGTH));
	});

	ipcMain.handle(TERMINAL_CHANNELS.SNAPSHOT_LOAD, async (_event, tabId: unknown): Promise<string | null> => {
		const id = requireString(tabId, "tabId");
		return (await snapshotStore().load(id)) ?? null;
	});

	ipcMain.handle(
		TERMINAL_CHANNELS.QUICK_COMMANDS_LIST,
		async (_event, cwd?: unknown): Promise<TerminalQuickCommandsSnapshot> => {
			const cleanCwd = typeof cwd === "string" && cwd.trim() ? cwd.trim() : undefined;
			return await getDesktopTerminalQuickCommandsService().list(cleanCwd);
		},
	);

	ipcMain.handle(
		TERMINAL_CHANNELS.QUICK_COMMANDS_SAVE,
		async (_event, input: unknown): Promise<TerminalQuickCommand> => {
			return await getDesktopTerminalQuickCommandsService().save(parseQuickCommandInput(input));
		},
	);

	ipcMain.handle(TERMINAL_CHANNELS.QUICK_COMMANDS_DELETE, async (_event, id: unknown): Promise<boolean> => {
		return await getDesktopTerminalQuickCommandsService().delete(requireString(id, "id"));
	});

	setTerminalAppearanceChangeListener((settings) => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (!win.isDestroyed()) {
				win.webContents.send(TERMINAL_CHANNELS.APPEARANCE_CHANGED, settings);
			}
		}
	});

	ipcMain.handle(TERMINAL_CHANNELS.APPEARANCE_GET, async (): Promise<TerminalAppearanceSettings> => {
		return await getDesktopTerminalAppearanceService().get();
	});

	ipcMain.handle(
		TERMINAL_CHANNELS.APPEARANCE_SET,
		async (_event, settings: unknown): Promise<TerminalAppearanceSettings> => {
			return await getDesktopTerminalAppearanceService().set(normalizeTerminalAppearance(settings));
		},
	);

	ipcMain.handle(
		TERMINAL_CHANNELS.APPEARANCE_DETECT_CONFIGS,
		async (): Promise<readonly DetectedExternalTerminalConfig[]> => {
			return await getDesktopTerminalAppearanceService().detectExternalConfigs();
		},
	);

	ipcMain.handle(
		TERMINAL_CHANNELS.APPEARANCE_IMPORT_CONFIG,
		async (_event, kind: unknown, configPath: unknown): Promise<ExternalTerminalImportResult> => {
			return await getDesktopTerminalAppearanceService().importFromFile(
				parseExternalTerminalConfigKind(kind),
				requireString(configPath, "configPath"),
			);
		},
	);

	ipcMain.handle(
		TERMINAL_CHANNELS.APPEARANCE_CHOOSE_IMPORT,
		async (event, kind: unknown): Promise<ExternalTerminalImportResult> => {
			const parsedKind = parseExternalTerminalConfigKind(kind);
			const ownerWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined;
			const filters =
				parsedKind === "warp"
					? [{ name: "Warp Theme YAML", extensions: ["yaml", "yml"] }]
					: parsedKind === "kitty"
						? [{ name: "Kitty Config", extensions: ["conf", "txt"] }]
						: undefined;
			const dialogOptions = {
				properties: ["openFile" as const, "showHiddenFiles" as const],
				...(filters ? { filters } : {}),
			};
			const picked = ownerWindow
				? await dialog.showOpenDialog(ownerWindow, dialogOptions)
				: await dialog.showOpenDialog(dialogOptions);
			if (picked.canceled || picked.filePaths.length === 0) {
				return { ok: false, canceled: true };
			}
			return await getDesktopTerminalAppearanceService().importFromFile(parsedKind, picked.filePaths[0]!);
		},
	);

	return () => {
		setTerminalAppearanceChangeListener(undefined);
		for (const channel of Object.values(TERMINAL_CHANNELS)) {
			if (channel === TERMINAL_CHANNELS.EVENT || channel === TERMINAL_CHANNELS.APPEARANCE_CHANGED) continue;
			ipcMain.removeHandler(channel);
		}
		ownedWebContents.clear();
		terminalService().disposeAll();
	};
}
