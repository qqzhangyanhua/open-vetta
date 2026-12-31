import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
	CODING_AGENT_BACKGROUND_TASKS_OBSERVATION,
	CODING_AGENT_BACKGROUND_TASKS_READ,
	CODING_AGENT_SESSION_PROFILE_STATE_READ,
	CODING_AGENT_SUBAGENTS_OBSERVATION,
	CODING_AGENT_SUBAGENTS_READ,
} from "@vetta/coding-agent/session-extensions";
import type { RuntimeHost, SessionEvent } from "@vetta/runtime-core";
import { sessionExtensionObservation } from "@vetta/runtime-core/session-extensions";
import { isUnavailableModel } from "@vetta/runtime-desktop";
import { ipcMain, type WebContents } from "electron";
import { createToolCallDeltaCoalescer } from "../conversations/coalesce-tool-call-deltas.js";
import { externalizeHistoryImagesForIpc } from "../conversations/externalize-images-for-ipc.js";
import { slimSessionEventForIpc } from "../conversations/slim-session-event-for-ipc.js";
import { type DebugRequestData, writeDebugRequest } from "../debug-writer.js";
import { getAppLogger } from "../logger.js";
import { readConfigSync } from "./fs.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { assertNonEmptyString } from "./session-guards.js";
import { readSwarmViewReplay } from "./session-swarm.js";

const sessionLog = getAppLogger("session");

export interface SessionEventsIpcContext {
	readonly webContents: WebContents;
	readonly getRuntime: () => RuntimeHost;
	readonly sessionCwdMap: ReadonlyMap<string, string>;
	readonly debugSeqMap: Map<string, number>;
	readonly turnStartMap: Map<string, number>;
}

/** 本窗口对 session 事件流的订阅：SUBSCRIBE / ATTACH 各登记一条，UNSUBSCRIBE 摘掉。 */
export interface SessionEventSubscriptions {
	/** 还挂着的订阅数。 */
	readonly size: number;
	/** 摘掉全部订阅。 */
	readonly closeAll: () => void;
}

export function registerSessionEventsIpc({
	webContents,
	getRuntime,
	sessionCwdMap,
	debugSeqMap,
	turnStartMap,
}: SessionEventsIpcContext): SessionEventSubscriptions {
	const subscriptionMap = new Map<string, () => void>();

	const readSessionStateSnapshot = (sessionId: string) => {
		const runtime = getRuntime();
		const state = runtime.getState(sessionId);
		const productState = runtime.invokeSessionExtensionSync(
			sessionId,
			CODING_AGENT_SESSION_PROFILE_STATE_READ,
			undefined,
		);
		return {
			...state,
			// 没有模型时恢复的旧会话挂的是占位模型:不交给界面,免得模型选择器把它当成一个可选的模型显示。
			model: isUnavailableModel(state.model) ? undefined : state.model,
			scenario: productState.scenario,
			...(productState.agentMode !== undefined ? { agentMode: productState.agentMode } : {}),
		};
	};

	ipcMain.handle(CHANNELS.GET_STATE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return readSessionStateSnapshot(sessionId);
	});

	const forwardSessionEvents = (
		sessionId: string,
		subscriptionId: string,
	): { listener: (runtimeEvent: SessionEvent) => void; dispose: () => void } => {
		const sender = createToolCallDeltaCoalescer(
			(event) => {
				// 渲染进程崩溃后 webContents 短暂处于"frame 已 disposed"状态——
				// runtime 这边 agent 还在跑，每个事件都尝试 send 就会刷屏
				// "Render frame was disposed before WebFrameMain could be accessed"。
				// 此处提前 bail，避免把事件 buffer 灌进死掉的渲染端。
				if (webContents.isDestroyed()) return;
				webContents.send(CHANNELS.EVENT, subscriptionId, event);
			},
			{ textDeltaIntervalMs: 32 },
		);
		const listener = (runtimeEvent: SessionEvent): void => {
			// Debug mode: intercept events for request history recording
			try {
				if (runtimeEvent.type === "session.lifecycle" && runtimeEvent.phase === "turn_start") {
					turnStartMap.set(sessionId, Date.now());
				}
				const assistantMessage =
					runtimeEvent.channel === "assistant" && runtimeEvent.type === "done"
						? runtimeEvent.message
						: runtimeEvent.channel === "assistant" && runtimeEvent.type === "error"
							? runtimeEvent.error
							: undefined;
				if (assistantMessage && readConfigSync().debugMode) {
					const cwd = sessionCwdMap.get(sessionId);
					if (cwd) {
						const projectName = basename(cwd);
						const seq = (debugSeqMap.get(sessionId) ?? 0) + 1;
						debugSeqMap.set(sessionId, seq);
						const msg = assistantMessage as unknown as Record<string, unknown>;
						const usage = (msg.usage ?? {}) as DebugRequestData["usage"];
						const turnStart = turnStartMap.get(sessionId) ?? Date.now();
						const now = Date.now();
						const data: DebugRequestData = {
							timestamp: now,
							sessionId,
							model: (msg.model as string) ?? "unknown",
							provider: (msg.provider as string) ?? "unknown",
							api: (msg.api as string) ?? "unknown",
							usage,
							stopReason: (msg.stopReason as string) ?? "unknown",
							durationMs: now - turnStart,
							message: msg,
						};
						void writeDebugRequest(projectName, sessionId, data, seq);
					}
				}
			} catch {
				// Debug recording should never break the event pipeline
			}
			if (webContents.isDestroyed()) return;
			sender.push(slimSessionEventForIpc(runtimeEvent));
		};
		return { listener, dispose: sender.dispose };
	};

	/** Session-wide state that is pushed only on change; a new subscriber needs it replayed once. */
	const replaySessionRegistries = async (sessionId: string, subscriptionId: string): Promise<void> => {
		const runtime = getRuntime();
		// 回放激活工具集：renderer 的 state 快照取于 subscribe 之前，插件若恰好在这两步
		// 之间才 activate，那次 active_tools_update 就没人接。补一次当前快照堵住这个窗口。
		if (!webContents.isDestroyed()) {
			try {
				webContents.send(CHANNELS.EVENT, subscriptionId, {
					schemaVersion: 1,
					channel: "runtime",
					sessionId,
					eventId: randomUUID(),
					timestamp: Date.now(),
					source: "runtime-core",
					type: "active_tools_update",
					activeToolNames: runtime.getState(sessionId).activeToolNames,
				});
			} catch {
				// session 可能已被销毁，回放失败不影响订阅本身。
			}
		}

		// 三组扩展快照彼此独立，并行读取以压缩切会话时的 IPC 尾延迟。
		const [backgroundTasks, subagents, swarmView] = await Promise.all([
			runtime.invokeSessionExtension(sessionId, CODING_AGENT_BACKGROUND_TASKS_READ, undefined),
			runtime.invokeSessionExtension(sessionId, CODING_AGENT_SUBAGENTS_READ, undefined),
			readSwarmViewReplay(runtime, sessionId),
		]);
		if (webContents.isDestroyed()) return;

		// 回放后台任务快照：注册表在主进程内存中跨 renderer 重载存活，但
		// 后台任务扩展观察只在状态变化时推送——renderer 刷新后 atom
		// 清空，若不回放，无输出的运行中任务（如 sleep）要等到结束才再现。
		if (backgroundTasks.length > 0) {
			webContents.send(CHANNELS.EVENT, subscriptionId, {
				schemaVersion: 1,
				channel: "runtime",
				sessionId,
				eventId: randomUUID(),
				timestamp: Date.now(),
				source: "extension",
				...sessionExtensionObservation(CODING_AGENT_BACKGROUND_TASKS_OBSERVATION, backgroundTasks),
			});
		}

		if (subagents.length > 0) {
			webContents.send(CHANNELS.EVENT, subscriptionId, {
				schemaVersion: 1,
				channel: "runtime",
				sessionId,
				eventId: randomUUID(),
				timestamp: Date.now(),
				source: "extension",
				...sessionExtensionObservation(CODING_AGENT_SUBAGENTS_OBSERVATION, subagents),
			});
		}

		if (swarmView) {
			webContents.send(CHANNELS.EVENT, subscriptionId, {
				schemaVersion: 1,
				channel: "runtime",
				sessionId,
				eventId: randomUUID(),
				timestamp: Date.now(),
				source: "extension",
				...swarmView,
			});
		}
	};

	ipcMain.handle(CHANNELS.SUBSCRIBE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		const subscriptionId = `${sessionId}:${randomUUID()}`;
		const forwarder = forwardSessionEvents(sessionId, subscriptionId);
		const unsubscribe = getRuntime().subscribe(sessionId, forwarder.listener);
		subscriptionMap.set(subscriptionId, () => {
			unsubscribe();
			forwarder.dispose();
		});
		await replaySessionRegistries(sessionId, subscriptionId);
		return { subscriptionId };
	});

	// Subscribe and read history as one snapshot (ADR-0146): the running Turn is replayed
	// from its start before this reply, and the preload holds those events until the
	// renderer has applied the snapshot.
	ipcMain.handle(CHANNELS.ATTACH, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		const subscriptionId = `${sessionId}:${randomUUID()}`;
		const forwarder = forwardSessionEvents(sessionId, subscriptionId);
		const attachment = getRuntime().attach(sessionId, forwarder.listener);
		subscriptionMap.set(subscriptionId, () => {
			attachment.unsubscribe();
			forwarder.dispose();
		});
		const state = readSessionStateSnapshot(sessionId);
		const [history] = await Promise.all([
			externalizeHistoryImagesForIpc(attachment.history),
			replaySessionRegistries(sessionId, subscriptionId),
		]);
		const snapshot = {
			history,
			state,
			...(attachment.runningTurnId ? { runningTurnId: attachment.runningTurnId } : {}),
		};
		return { subscriptionId, snapshot };
	});

	ipcMain.handle(CHANNELS.UNSUBSCRIBE, async (_event, subscriptionId: unknown) => {
		assertNonEmptyString(subscriptionId, "subscriptionId");
		sessionLog.debug(`unsubscribe subscription=${subscriptionId}`);
		const unsubscribe = subscriptionMap.get(subscriptionId);
		if (unsubscribe) {
			unsubscribe();
			subscriptionMap.delete(subscriptionId);
		}
	});

	return {
		get size() {
			return subscriptionMap.size;
		},
		closeAll: () => {
			for (const unsubscribe of subscriptionMap.values()) {
				unsubscribe();
			}
			subscriptionMap.clear();
		},
	};
}
