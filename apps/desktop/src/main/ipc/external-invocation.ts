import { ipcMain } from "electron";
import { EXTERNAL_INVOCATION_TYPED_CHANNELS } from "../../shared/external-invocation-ipc.js";
import {
	disposeExternalInvocationHost,
	externalAgentDetector,
	externalInvocationService,
	invalidateExternalAgentDetectorCache,
	isExternalAgentRunning,
	resolveExternalSessionsRootForWorkspace,
	retryExternalInvocationLedger,
} from "../external-invocation/host.js";
import { parseExternalInvocationStart } from "../external-invocation/parse-start.js";
import { locateExternalInvocationTranscript } from "../external-invocation/transcript.js";
import {
	discardExternalWorkingCopy,
	landExternalWorkingCopy,
	restoreExternalWorkingCopy,
	reviewExternalWorkingCopy,
} from "../external-invocation/working-copy.js";
import { getDesktopWorkingCopies } from "../working-copies/desktop-working-copies.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export { externalInvocationService, invalidateExternalAgentDetectorCache, isExternalAgentRunning };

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
	watchProgramStatuses: "external-invocation:watch-program-statuses",
	programStatuses: "external-invocation:program-statuses",
} as const;

export interface ExternalInvocationIpcHandle {
	readonly teardown: () => void;
	/** 延后到首屏内容绘制后执行：预热外部 CLI 列表并恢复上次意外中断的调用记录。 */
	readonly warm: () => void;
}

function invocationIdOf(value: unknown): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error("external invocation: invocationId must be a non-empty string");
	}
	return value;
}

export function registerExternalInvocationIpc(): ExternalInvocationIpcHandle {
	const subscriptions = new Map<string, { count: number; unsubscribe: () => void }>();
	const runningWatches = new Map<number, () => void>();
	const programStatusWatches = new Map<number, () => void>();
	const agentDetector = externalAgentDetector();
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
			await retryExternalInvocationLedger(sessionId);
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
		await retryExternalInvocationLedger(sessionId);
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
	ipcMain.handle(EXTERNAL_INVOCATION_CHANNELS.watchProgramStatuses, (event) => {
		const senderId = event.sender.id;
		programStatusWatches.get(senderId)?.();
		const unsubscribe = externalInvocationService().subscribeProgramStatuses((statuses) => {
			if (!event.sender.isDestroyed()) event.sender.send(EXTERNAL_INVOCATION_CHANNELS.programStatuses, statuses);
		});
		const cleanup = (): void => {
			if (programStatusWatches.get(senderId) !== cleanup) return;
			programStatusWatches.delete(senderId);
			unsubscribe();
			event.sender.removeListener("render-process-gone", cleanup);
			event.sender.removeListener("destroyed", cleanup);
		};
		programStatusWatches.set(senderId, cleanup);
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
		externalInvocationService().stop(invocationIdOf(invocationId));
	});
	// 副本 id 由调用 id 推出，渲染端碰不到蜂群、子代理的副本（ADR-0200）；新增通道走 ADR-0198 类型化合同。
	// 找到过的会话文件记下来，再切回对话视图时不用重扫对方的会话目录（ADR-0201）。
	const transcriptPaths = new Map<string, string>();
	const disposeTypedChannels = composeDisposers(
		handleIpc(EXTERNAL_INVOCATION_TYPED_CHANNELS.REVIEW_WORKING_COPY, (_event, invocationId) =>
			reviewExternalWorkingCopy(getDesktopWorkingCopies(), invocationIdOf(invocationId)),
		),
		handleIpc(EXTERNAL_INVOCATION_TYPED_CHANNELS.LAND_WORKING_COPY, (_event, invocationId) =>
			landExternalWorkingCopy(getDesktopWorkingCopies(), invocationIdOf(invocationId)),
		),
		handleIpc(EXTERNAL_INVOCATION_TYPED_CHANNELS.DISCARD_WORKING_COPY, (_event, invocationId) =>
			discardExternalWorkingCopy(
				{ copies: getDesktopWorkingCopies(), stop: (id) => externalInvocationService().stop(id) },
				invocationIdOf(invocationId),
			),
		),
		handleIpc(EXTERNAL_INVOCATION_TYPED_CHANNELS.RESTORE_WORKING_COPY, (_event, invocationId) =>
			restoreExternalWorkingCopy(getDesktopWorkingCopies(), invocationIdOf(invocationId)),
		),
		handleIpc(EXTERNAL_INVOCATION_TYPED_CHANNELS.TRANSCRIPT, async (_event, sessionId, invocationId) => {
			if (typeof sessionId !== "string" || sessionId.length === 0) {
				throw new Error("external invocation: sessionId must be a non-empty string");
			}
			const id = invocationIdOf(invocationId);
			const key = `${sessionId}\0${id}`;
			const known = transcriptPaths.get(key);
			if (known) return { state: "found" as const, path: known };
			const call = externalInvocationService().describe(sessionId, id);
			if (!call) throw new Error(`external invocation: unknown invocation ${id}`);
			const transcript = await locateExternalInvocationTranscript(call, () =>
				resolveExternalSessionsRootForWorkspace(call.agentId, call.cwd),
			);
			if (transcript.state === "found") transcriptPaths.set(key, transcript.path);
			return transcript;
		}),
	);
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
		disposeExternalInvocationHost();
		for (const subscription of subscriptions.values()) subscription.unsubscribe();
		subscriptions.clear();
		for (const unsubscribe of runningWatches.values()) unsubscribe();
		runningWatches.clear();
		for (const unsubscribe of programStatusWatches.values()) unsubscribe();
		programStatusWatches.clear();
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.listAgents);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.start);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.attach);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.detach);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.watchRunning);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.watchProgramStatuses);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.writeInput);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.resize);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.stop);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.readOutput);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.recordedDirectory);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.origins);
		ipcMain.removeHandler(EXTERNAL_INVOCATION_CHANNELS.sessionAgents);
		disposeTypedChannels();
		transcriptPaths.clear();
	};
	return { teardown, warm };
}
