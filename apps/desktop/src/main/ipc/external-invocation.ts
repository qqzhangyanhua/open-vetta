import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@vetta/coding-agent/config";
import { CODING_AGENT_SESSION_TITLE_GENERATE } from "@vetta/coding-agent/session-extensions";
import { EXTERNAL_INVOCATION_CUSTOM_TYPE } from "@vetta/runtime-core/conversation";
import { ipcMain } from "electron";
import { emitConversationListChanged } from "../conversations/conversation-list-events.js";
import { readSessionCwdFromHeader, resolveSessionListCwd } from "../conversations/session-paths.js";
import {
	createCachedExternalAgentDetector,
	detectExternalAgentsOnPathAsync,
} from "../external-invocation/detect-agents.js";
import { createExternalInvocationEntryLedger } from "../external-invocation/entry-ledger.js";
import { findExternalAgentAdapter } from "../external-invocation/grok-adapter.js";
import { parseExternalInvocationStart } from "../external-invocation/parse-start.js";
import { createExternalInvocationService, type ExternalInvocationService } from "../external-invocation/service.js";
import {
	createExternalInvocationSessionNaming,
	type ExternalInvocationSessionNaming,
} from "../external-invocation/session-naming.js";
import { locateExternalSessionTitleAsync } from "../external-sessions/external-agent-session-title.js";
import { detectExternalSessionDirectory } from "../external-sessions/grok-session-locator.js";
import { resolveLoginShellPathAsync } from "../fix-path.js";
import { getAppLogger } from "../logger.js";
import { getSharedRuntime } from "../runtime.js";
import { createLocalPtyBackendFactory } from "../terminal/local-pty-backend.js";

const log = getAppLogger("external-invocation");

export const EXTERNAL_INVOCATION_CHANNELS = {
	listAgents: "external-invocation:list-agents",
	start: "external-invocation:start",
	event: "external-invocation:event",
	writeInput: "external-invocation:write-input",
	resize: "external-invocation:resize",
	stop: "external-invocation:stop",
	readOutput: "external-invocation:read-output",
	recordedDirectory: "external-invocation:recorded-directory",
	origins: "external-invocation:origins",
	sessionAgents: "external-invocation:session-agents",
	attach: "external-invocation:attach",
	detach: "external-invocation:detach",
	watchRunning: "external-invocation:watch-running",
	running: "external-invocation:running",
} as const;

let service: ExternalInvocationService | undefined;
let ledger: ReturnType<typeof createExternalInvocationEntryLedger> | undefined;
let sessionNaming: ExternalInvocationSessionNaming | undefined;

function resolveExternalSessionsDirectory(agentId: string): string | null {
	const adapter = findExternalAgentAdapter(agentId);
	if (
		adapter?.id !== "grok" &&
		adapter?.id !== "omp" &&
		adapter?.id !== "cursor-agent" &&
		adapter?.id !== "claude-code" &&
		adapter?.id !== "codex"
	) {
		return null;
	}
	return detectExternalSessionDirectory(adapter.id) ?? null;
}

export function externalInvocationService(): ExternalInvocationService {
	if (!service) {
		const processes = createLocalPtyBackendFactory();
		const naming = createExternalInvocationSessionNaming({
			getSessionPath: (sessionId) => getSharedRuntime().getSessionPath(sessionId),
			getSessionName: (sessionId) => getSharedRuntime().getSessionName(sessionId),
			hasMessages: (sessionId) => {
				try {
					return getSharedRuntime().getMessages(sessionId).length > 0;
				} catch {
					return false;
				}
			},
			readSessionCwd: readSessionCwdFromHeader,
			resolveListCwd: resolveSessionListCwd,
			generateTitle: (sessionId, userText) =>
				getSharedRuntime().invokeSessionExtension(sessionId, CODING_AGENT_SESSION_TITLE_GENERATE, {
					userText,
					assistantText: "",
				}),
			renameSessionById: (sessionId, name) => getSharedRuntime().renameSessionById(sessionId, name),
			emitListChanged: emitConversationListChanged,
			locateExternalTitle: async (input) => {
				const sessionsRoot = resolveExternalSessionsDirectory(input.agentId);
				if (!sessionsRoot) return null;
				return locateExternalSessionTitleAsync({ ...input, sessionsRoot });
			},
			onWarn: (message, error) => log.warn(message, error),
		});
		sessionNaming = naming;
		ledger = createExternalInvocationEntryLedger(
			join(getAgentDir(), "external-invocations", "ledger.jsonl"),
			async (entry) => {
				await getSharedRuntime().appendSessionMetadataEntry(
					entry.sessionId,
					EXTERNAL_INVOCATION_CUSTOM_TYPE,
					entry.data,
				);
				naming.onPersisted(entry.sessionId, entry.data.cwd);
			},
		);
		service = createExternalInvocationService({
			processes: {
				async start(options) {
					const backend = await processes.openCommand({
						file: options.file,
						args: options.args,
						cwd: options.cwd,
						cols: options.cols ?? 80,
						rows: options.rows ?? 24,
						env: options.env,
					});
					return {
						onData: (listener) => backend.onData(listener),
						onExit: (listener) => backend.onExit((event) => listener({ exitCode: event.exitCode })),
						write: (data) => backend.write(data),
						resize: (cols, rows) => backend.resize(cols, rows),
						kill: () => backend.kill(),
					};
				},
			},
			entries: ledger,
			artifactDirectory: (sessionId) => join(getAgentDir(), "external-invocations", sessionId),
			clock: { now: () => Date.now() },
			ids: { next: () => crypto.randomUUID() },
			sessionsDirectory: resolveExternalSessionsDirectory,
			onStarted: (notice) => naming.onStarted(notice),
			onInput: (notice) => naming.onInput(notice),
			onExited: (notice) => naming.onExited(notice),
			onSessionDeleted: (sessionId) => naming.forgetSession(sessionId),
		});
	}
	return service;
}

export interface ExternalInvocationIpcHandle {
	readonly teardown: () => void;
	/** 延后到首屏内容绘制后执行：预热外部 CLI 列表并恢复上次意外中断的调用记录。 */
	readonly warm: () => void;
}

export function registerExternalInvocationIpc(): ExternalInvocationIpcHandle {
	const subscriptions = new Map<string, { count: number; unsubscribe: () => void }>();
	const runningWatches = new Map<number, () => void>();
	const agentDetector = createCachedExternalAgentDetector({
		detect: async () => {
			// 复用启动早期 fixPathAsync() 的单飞登录 shell PATH，不再重复拉起第二个 `$SHELL -ilc`。
			const pathValue = await resolveLoginShellPathAsync();
			return detectExternalAgentsOnPathAsync(pathValue, async (candidate) => {
				try {
					await access(candidate, constants.X_OK);
					return true;
				} catch {
					return false;
				}
			});
		},
	});
	let warmed = false;
	const warm = (): void => {
		if (warmed) return;
		warmed = true;
		void agentDetector.list().catch(() => {});
		void externalInvocationService()
			.recover()
			.catch(() => {});
	};
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.listAgents, () => agentDetector.list());
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.start, async (_event, request: unknown) => {
		return externalInvocationService().start(parseExternalInvocationStart(request));
	});
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.attach, async (event, sessionId: unknown) => {
		if (typeof sessionId !== "string" || sessionId.length === 0) {
			throw new Error("external invocation: sessionId must be a non-empty string");
		}
		const key = `${event.sender.id}:${sessionId}`;
		const existing = subscriptions.get(key);
		if (existing) {
			existing.count += 1;
			await ledger?.retry(sessionId);
			return;
		}
		const invocation = externalInvocationService();
		// 渲染端终端按 invocationId 经 readOutput 精准拉取历史输出；attach 不再全量重放整条会话的
		// 历史 PTY chunk，避免切会话 IPC 冗余传输及首次挂终端时与 readOutput 重叠双写。
		const unsubscribe = invocation.subscribe(
			sessionId,
			(update) => {
				if (!event.sender.isDestroyed()) event.sender.send(EXTERNAL_INVOCATION_CHANNELS.event, update);
			},
			{ replayOutput: false },
		);
		const cleanup = (): void => {
			if (subscriptions.get(key)?.unsubscribe !== cleanup) return;
			subscriptions.delete(key);
			unsubscribe();
			event.sender.removeListener("render-process-gone", cleanup);
			event.sender.removeListener("destroyed", cleanup);
		};
		subscriptions.set(key, { count: 1, unsubscribe: cleanup });
		event.sender.once("render-process-gone", cleanup);
		event.sender.once("destroyed", cleanup);
		await ledger?.retry(sessionId);
	});
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.detach, (event, sessionId: unknown) => {
		if (typeof sessionId !== "string" || sessionId.length === 0) return;
		const key = `${event.sender.id}:${sessionId}`;
		const existing = subscriptions.get(key);
		if (!existing) return;
		existing.count -= 1;
		if (existing.count > 0) return;
		existing.unsubscribe();
		subscriptions.delete(key);
	});
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.watchRunning, (event) => {
		const senderId = event.sender.id;
		runningWatches.get(senderId)?.();
		const unsubscribe = externalInvocationService().subscribeRunning((sessionIds) => {
			if (!event.sender.isDestroyed()) event.sender.send(EXTERNAL_INVOCATION_CHANNELS.running, sessionIds);
		});
		const cleanup = (): void => {
			if (runningWatches.get(senderId) !== cleanup) return;
			runningWatches.delete(senderId);
			unsubscribe();
			event.sender.removeListener("render-process-gone", cleanup);
			event.sender.removeListener("destroyed", cleanup);
		};
		runningWatches.set(senderId, cleanup);
		event.sender.once("render-process-gone", cleanup);
		event.sender.once("destroyed", cleanup);
	});
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.writeInput, (_event, invocationId: unknown, data: unknown) => {
		if (typeof invocationId !== "string" || invocationId.length === 0) {
			throw new Error("external invocation: invocationId must be a non-empty string");
		}
		if (typeof data !== "string") throw new Error("external invocation: data must be a string");
		externalInvocationService().writeInput(invocationId, data);
	});
	ipcMain.handle(
		EXTERNAL_INVOCATION_CHANNELS.resize,
		(_event, invocationId: unknown, cols: unknown, rows: unknown) => {
			if (typeof invocationId !== "string" || invocationId.length === 0) {
				throw new Error("external invocation: invocationId must be a non-empty string");
			}
			if (typeof cols !== "number" || typeof rows !== "number") {
				throw new Error("external invocation: cols and rows must be numbers");
			}
			externalInvocationService().resize(invocationId, cols, rows);
		},
	);
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.stop, (_event, invocationId: unknown) => {
		if (typeof invocationId !== "string" || invocationId.length === 0) {
			throw new Error("external invocation: invocationId must be a non-empty string");
		}
		externalInvocationService().stop(invocationId);
	});
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.recordedDirectory, (_event, cwd: unknown) => {
		if (typeof cwd !== "string" || cwd.length === 0) return false;
		return externalInvocationService().recordedDirectoryExists(cwd);
	});
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.origins, () => externalInvocationService().origins());
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.sessionAgents, () => externalInvocationService().sessionAgents());
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.readOutput, (_event, sessionId: unknown, invocationId: unknown) => {
		if (typeof sessionId !== "string" || sessionId.length === 0) {
			throw new Error("external invocation: sessionId must be a non-empty string");
		}
		if (typeof invocationId !== "string" || invocationId.length === 0) {
			throw new Error("external invocation: invocationId must be a non-empty string");
		}
		return externalInvocationService().readOutput(sessionId, invocationId);
	});
	const teardown = (): void => {
		sessionNaming?.dispose();
		for (const subscription of subscriptions.values()) subscription.unsubscribe();
		subscriptions.clear();
		for (const unsubscribe of runningWatches.values()) unsubscribe();
		runningWatches.clear();
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.listAgents);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.start);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.attach);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.detach);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.watchRunning);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.writeInput);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.resize);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.stop);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.readOutput);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.recordedDirectory);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.origins);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.sessionAgents);
	};
	return { teardown, warm };
}
