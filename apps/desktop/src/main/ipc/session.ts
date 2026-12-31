import { basename } from "node:path";
import {
	CODING_AGENT_NEXT_PROMPT_SUGGESTIONS,
	CODING_AGENT_SESSION_TITLE_GENERATE,
	CODING_AGENT_TODO_CLEAR,
} from "@vetta/coding-agent/session-extensions";
import type { RuntimeHost } from "@vetta/runtime-core";
import { BrowserWindow, ipcMain, type WebContents } from "electron";
import { SESSION_SEARCH_CHANNELS } from "../../shared/session-search.js";
import { stopSessionBackgroundWork } from "../agent-runtime/stop-session-work.js";
import { onConversationListChanged } from "../conversations/conversation-list-events.js";
import {
	type DesktopConversationService,
	getDesktopConversationService,
} from "../conversations/desktop-conversation-service.js";
import { DesktopGoalController } from "../conversations/desktop-goal-controller.js";
import {
	createDesktopSessionCommands,
	type DesktopSessionCommands,
} from "../conversations/desktop-session-commands.js";
import { desktopSessionSearch } from "../conversations/desktop-session-search.js";
import {
	externalizeHistoryImagesForIpc,
	externalizeMessagesImagesForIpc,
} from "../conversations/externalize-images-for-ipc.js";
import { createInteractiveSessions } from "../conversations/interactive-sessions.js";
import { parsePromptRequest } from "../conversations/prompt-request-schema.js";
import { sendToRenderer } from "../conversations/renderer-interaction-requests.js";
import type { DesktopCodingAgentSessionConfig } from "../conversations/resolve-session-config.js";
import { readSessionCwdFromHeader } from "../conversations/session-paths.js";
import { listRuntimeSessionProjects, listSessionHistory } from "../conversations/session-query-service.js";
import { getAppLogger } from "../logger.js";
import { forgetMessageAnnotations } from "../message-annotations/host.js";
import { forgetDeletedSessionAttention } from "../notifications/index.js";
import { PetSessionPresentationController } from "../pet/pet-session-presentation-controller.js";
import { sendPetCommandToWindow } from "../pet-window.js";
import { pluginAgentContributionService } from "../plugins/plugin-catalog.js";
import { summarizeAgentPluginRuntimeConfig } from "../plugins/plugin-runtime-config-builder.js";
import { getSharedRuntime, peekSharedRuntime } from "../runtime.js";
import { notifyAutomationSessionsDeleted } from "../scheduler/session-deletion.js";
import { getDesktopSwarmActivity } from "../swarm/swarm-activity.js";
import { broadcastToAllWindows } from "./session-broadcast.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { registerSessionDefaultConversationIpc } from "./session-default-conversation.js";
import { registerSessionEventsIpc } from "./session-events.js";
import { registerSessionExtensionsIpc } from "./session-extensions.js";
import { assertExecutionMode, assertNonEmptyString, assertSessionKind } from "./session-guards.js";
import { registerSessionInteractionsIpc } from "./session-interactions.js";
import { registerSessionPluginCallsIpc } from "./session-plugin-calls.js";
import { registerSessionSettingsIpc } from "./session-settings.js";
import { registerSessionSwarmIpc } from "./session-swarm.js";
import { parseSessionTraceContext } from "./session-trace-context.js";
import { registerSessionViewerIpc } from "./session-viewer.js";

export { ensureConversationSubCwd, resolveSessionDirForCwd } from "../conversations/session-paths.js";

const sessionLog = getAppLogger("session");
const pluginLog = getAppLogger("plugin");

async function deleteExternalInvocationsForSession(sessionPath: string): Promise<void> {
	// Lazy: session ipc is registered before the invocation service is constructed.
	const { externalInvocationService } = await import("./external-invocation.js");
	await externalInvocationService().deleteSession(basename(sessionPath).replace(/\.jsonl$/i, ""));
}

export interface SessionIpcHandle {
	teardown(): void;
	/** 在首屏内容绘制完成后懒预热共享 runtime 并挂接运行态广播，避免阻塞 markReady()。 */
	warmRuntime(): void;
}

export function registerSessionIpc(webContents: WebContents): SessionIpcHandle {
	const handleSessionsDeleted = (isDeleted: (sessionPath: string) => boolean): void => {
		notifyAutomationSessionsDeleted(isDeleted);
		forgetDeletedSessionAttention(isDeleted);
	};
	let disposed = false;
	let runtimeInstance: RuntimeHost | undefined;
	let unsubscribeRunning: (() => void) | undefined;
	let goalControllerInstance: DesktopGoalController | undefined;
	let sessionCommandsInstance: DesktopSessionCommands | undefined;
	let conversationServiceInstance: DesktopConversationService | undefined;

	const broadcastRunningChanged = (payload: {
		sessionPath: string;
		running: boolean;
		sessionId?: string;
		reason?: "agent_end" | "aborted" | "error";
		cwd?: string;
	}) => {
		// 主窗口（订阅方）原样投递，保持既有行为。
		sendToRenderer(webContents, CHANNELS.RUNNING_CHANGED, payload);
		// 并行广播给其它窗口，让它们也能跟随运行态。
		for (const win of BrowserWindow.getAllWindows()) {
			if (win.isDestroyed()) continue;
			const wc = win.webContents;
			if (wc === webContents) continue;
			sendToRenderer(wc, CHANNELS.RUNNING_CHANGED, payload);
		}
	};

	const getRuntime = (): RuntimeHost => {
		if (!runtimeInstance) {
			runtimeInstance = getSharedRuntime();
			if (!disposed) {
				unsubscribeRunning = runtimeInstance.onRunningChanged((sessionPath, running, sessionId, reason) => {
					const cwd = sessionId ? sessionCwdMap.get(sessionId) : undefined;
					broadcastRunningChanged({ sessionPath, running, sessionId, reason, ...(cwd ? { cwd } : {}) });
					if (!sessionId || !interactiveResidency.has(sessionId)) return;
					touchInteractiveSession(sessionId);
					if (!running) scheduleIdleInteractiveSessionReconcile();
				});
			}
		}
		return runtimeInstance;
	};

	const getGoalController = (): DesktopGoalController => {
		goalControllerInstance ??= new DesktopGoalController(getRuntime());
		return goalControllerInstance;
	};

	const getSessionCommands = (): DesktopSessionCommands => {
		sessionCommandsInstance ??= createDesktopSessionCommands({
			runtime: getRuntime(),
			onSessionsDeleted: handleSessionsDeleted,
			forgetAnnotations: forgetMessageAnnotations,
		});
		return sessionCommandsInstance;
	};

	const getConversationService = (): DesktopConversationService => {
		getRuntime();
		conversationServiceInstance ??= getDesktopConversationService();
		return conversationServiceInstance;
	};

	const petPresentationController = new PetSessionPresentationController({ send: sendPetCommandToWindow });
	const unsubscribeConversationListChanged = onConversationListChanged((event) => {
		broadcastToAllWindows(CHANNELS.SESSIONS_CHANGED, event);
	});
	const {
		sessionCwdMap,
		debugSeqMap,
		turnStartMap,
		interactiveResidency,
		touchInteractiveSession,
		attachNotificationSub,
		disposeInteractiveSession,
		scheduleIdleInteractiveSessionReconcile,
		releaseNotificationSubs,
	} = createInteractiveSessions({ getRuntime, petPresentationController });

	const interactions = registerSessionInteractionsIpc({
		webContents,
		getRuntime,
		sessionCwdMap,
		petPresentationController,
	});
	const unregisterMcpTasksChanged = registerSessionExtensionsIpc({ webContents, getRuntime, getGoalController });

	const pluginCalls = registerSessionPluginCallsIpc({ webContents });

	ipcMain.handle(
		CHANNELS.CREATE,
		async (_event, config: DesktopCodingAgentSessionConfig | undefined, kind: unknown, rawTraceContext: unknown) => {
			assertSessionKind(kind);
			assertExecutionMode(config?.executionMode);
			const traceContext = parseSessionTraceContext(rawTraceContext);
			const result = await getConversationService().createSession(config, kind, "interactive", traceContext);
			const effectiveCwd = result.cwd;
			touchInteractiveSession(result.sessionId);
			if (effectiveCwd) {
				sessionCwdMap.set(result.sessionId, effectiveCwd);
			}
			// ADR-0002: 经本通道创建的即交互式 session，挂常驻通知订阅。
			attachNotificationSub(result.sessionId, effectiveCwd);
			scheduleIdleInteractiveSessionReconcile();
			// ADR-0007: 把实际 cwd（可能是「对话」per-session 子目录）返回给渲染端，
			// 否则 activeSession.cwd 仍是用户传入的项目根，ActivityPanel 文件树会
			// 落到项目根、看到其他 session 的子目录。
			return {
				sessionId: result.sessionId,
				sessionPath: result.sessionPath,
				cwd: effectiveCwd,
			};
		},
	);

	ipcMain.handle(CHANNELS.LIST_PROJECTS, async () => {
		getRuntime();
		return listRuntimeSessionProjects();
	});

	ipcMain.handle(CHANNELS.LIST_SESSIONS, async (_event, cwd: unknown) => {
		assertNonEmptyString(cwd, "cwd");
		getRuntime();
		return listSessionHistory(cwd);
	});

	ipcMain.handle(SESSION_SEARCH_CHANNELS.start, (event, requestId: unknown, request: unknown) => {
		desktopSessionSearch.start(event.sender, requestId, request);
	});
	ipcMain.handle(SESSION_SEARCH_CHANNELS.cancel, (event, requestId: unknown) => {
		desktopSessionSearch.cancel(event.sender, requestId);
	});

	ipcMain.handle(CHANNELS.PROMPT, async (_event, sessionId: unknown, request: unknown, rawTraceContext: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		touchInteractiveSession(sessionId);
		const traceContext = parseSessionTraceContext(rawTraceContext);
		const req = parsePromptRequest(request);
		sessionLog.info(
			`prompt session=${sessionId} textLength=${req.text.length} images=${req.images?.length ?? 0} streamingBehavior=${req.streamingBehavior ?? "default"}`,
			traceContext ? { interactionId: traceContext.interactionId } : undefined,
		);
		pluginLog.debug("session prompt plugin snapshot", {
			sessionId,
			...summarizeAgentPluginRuntimeConfig(pluginAgentContributionService.buildRuntimeConfig()),
		});
		return getConversationService().promptInteractiveSession(sessionId, req, sessionCwdMap.get(sessionId));
	});

	ipcMain.handle(CHANNELS.CONTINUE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		await getRuntime().continue(sessionId);
	});

	ipcMain.handle(CHANNELS.ABORT, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		const runtime = getRuntime();
		// Stopping is unconditional: the turn comes down together with the work it
		// spawned. Subagents and background commands outlive the turn by design, so
		// cancelling the turn alone would leave workflows running behind the button.
		await Promise.allSettled([runtime.abort(sessionId), stopSessionBackgroundWork(runtime, sessionId)]);
	});

	// 输入队列管理（ADR-0060）：薄桥接，能力全部在 RuntimeHost。
	ipcMain.handle(CHANNELS.QUEUE_STATE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().getQueueState(sessionId);
	});
	ipcMain.handle(CHANNELS.QUEUE_CONTEXT_COMPACTION, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().queueSessionContextCompaction(sessionId);
	});
	ipcMain.handle(CHANNELS.QUEUE_REMOVE, async (_event, sessionId: unknown, itemId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(itemId, "itemId");
		return getRuntime().removeQueuedMessage(sessionId, itemId);
	});
	ipcMain.handle(CHANNELS.QUEUE_RECALL, async (_event, sessionId: unknown, itemId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(itemId, "itemId");
		return getRuntime().recallQueuedMessage(sessionId, itemId);
	});
	ipcMain.handle(CHANNELS.QUEUE_REORDER, async (_event, sessionId: unknown, itemIds: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		if (!Array.isArray(itemIds) || itemIds.some((id) => typeof id !== "string" || id.length === 0)) {
			throw new Error("itemIds must be a non-empty-string array");
		}
		getRuntime().reorderQueuedMessages(sessionId, itemIds as string[]);
	});
	ipcMain.handle(CHANNELS.QUEUE_SEND_NOW, async (_event, sessionId: unknown, itemId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(itemId, "itemId");
		return getRuntime().sendQueuedMessageNow(sessionId, itemId);
	});
	ipcMain.handle(CHANNELS.QUEUE_RESUME, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		await getRuntime().resumeQueue(sessionId);
	});
	ipcMain.handle(CHANNELS.QUEUE_CLEAR, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		getRuntime().clearQueue(sessionId);
	});

	ipcMain.handle(CHANNELS.CLEAR_TODOS, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().invokeSessionExtension(sessionId, CODING_AGENT_TODO_CLEAR, undefined);
	});

	registerSessionSettingsIpc({ getRuntime });

	ipcMain.handle(CHANNELS.GET_MESSAGES, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return externalizeMessagesImagesForIpc(getRuntime().getMessages(sessionId));
	});

	ipcMain.handle(CHANNELS.GET_FULL_HISTORY, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return externalizeHistoryImagesForIpc(getRuntime().getFullHistory(sessionId));
	});

	ipcMain.handle(CHANNELS.NAVIGATE_FOR_EDIT, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return getRuntime().navigateForEdit(sessionId, entryId);
	});

	ipcMain.handle(CHANNELS.SWITCH_BRANCH, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return getRuntime().switchBranch(sessionId, entryId);
	});

	ipcMain.handle(CHANNELS.DELETE_MESSAGE, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return getRuntime().deleteMessage(sessionId, entryId);
	});

	ipcMain.handle(CHANNELS.REPLACE_LAST_USER_MESSAGE, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return getRuntime().replaceLastUserMessage(sessionId, entryId);
	});

	ipcMain.handle(CHANNELS.FORK_SESSION, async (_event, sessionId: unknown, entryId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(entryId, "entryId");
		return getConversationService().forkSession(sessionId, entryId, sessionCwdMap.get(sessionId));
	});

	ipcMain.handle(CHANNELS.DELETE, async (_event, sessionPath: unknown) => {
		assertNonEmptyString(sessionPath, "sessionPath");
		await deleteExternalInvocationsForSession(sessionPath);
		await getSessionCommands().delete(sessionPath);
	});

	ipcMain.handle(CHANNELS.RENAME, async (_event, sessionPath: unknown, name: unknown) => {
		assertNonEmptyString(sessionPath, "sessionPath");
		assertNonEmptyString(name, "name");
		await getSessionCommands().rename(sessionPath, name);
	});

	ipcMain.handle(
		CHANNELS.AUTO_TITLE,
		async (_event, sessionId: unknown, userText: unknown, assistantText: unknown): Promise<string | null> => {
			assertNonEmptyString(sessionId, "sessionId");
			if (typeof userText !== "string" || typeof assistantText !== "string") {
				throw new Error("Invalid auto-title payload");
			}
			if (userText.trim().length === 0 && assistantText.trim().length === 0) return null;
			const runtime = getRuntime();
			const title = await runtime.invokeSessionExtension(sessionId, CODING_AGENT_SESSION_TITLE_GENERATE, {
				userText,
				assistantText,
			});
			if (title) await runtime.renameSessionById(sessionId, title);
			return title;
		},
	);

	ipcMain.handle(
		CHANNELS.NEXT_PROMPT_SUGGESTIONS,
		async (_event, sessionId: unknown, conversation: unknown): Promise<string[]> => {
			assertNonEmptyString(sessionId, "sessionId");
			if (typeof conversation !== "string" || conversation.trim().length === 0) return [];
			return [
				...(await getRuntime().invokeSessionExtension(sessionId, CODING_AGENT_NEXT_PROMPT_SUGGESTIONS, {
					conversation,
				})),
			];
		},
	);

	ipcMain.handle(CHANNELS.DISPOSE, async (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		await disposeInteractiveSession(sessionId);
	});

	ipcMain.handle(CHANNELS.GET_SESSION_PATH, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().getSessionPath(sessionId);
	});

	const swarmActivity = getDesktopSwarmActivity();
	const swarmWorkingPaths = (): string[] => {
		const runtime = peekSharedRuntime();
		return runtime ? swarmActivity.workingPaths(runtime) : [];
	};
	ipcMain.handle(CHANNELS.LIST_SWARM_WORKING, swarmWorkingPaths);
	const unsubscribeSwarmActivity = swarmActivity.onChanged(() => {
		broadcastToAllWindows(CHANNELS.SWARM_WORKING_CHANGED, swarmWorkingPaths());
		scheduleIdleInteractiveSessionReconcile();
	});

	ipcMain.handle(CHANNELS.LIST_RUNNING, () => [...(peekSharedRuntime()?.getRunningSessionPaths() ?? [])]);

	/**
	 * 当前有会话在跑的项目 cwd（去重）。
	 *
	 * 为什么不让调用方拿 LIST_RUNNING 的路径自己反推：会话文件默认落在
	 * `<agentDir>/sessions/--编码后的 cwd--/` 下，而那个编码把 `/`、`\`、`:` 全压成 `-`
	 * 且不可逆，`my-project` 与 `my/project` 会撞进同一个分片；`<cwd>/.vetta/sessions`
	 * 等别的布局也同时存在。唯一可靠的来源是会话头里的 cwd。
	 * 运行中的会话通常只有个位数，逐个读头的代价可以忽略。
	 */
	ipcMain.handle(CHANNELS.LIST_RUNNING_CWDS, async () => {
		const paths = peekSharedRuntime()?.getRunningSessionPaths() ?? [];
		const cwds = await Promise.all(paths.map((path) => readSessionCwdFromHeader(path).catch(() => undefined)));
		return [...new Set(cwds.filter((cwd): cwd is string => typeof cwd === "string" && cwd.length > 0))];
	});

	registerSessionDefaultConversationIpc({
		getSessionCommands,
		sessionCwdMap,
		disposeInteractiveSession,
		handleSessionsDeleted,
	});

	const teardownSwarmIpc = registerSessionSwarmIpc(getRuntime);

	const eventSubscriptions = registerSessionEventsIpc({
		webContents,
		getRuntime,
		sessionCwdMap,
		debugSeqMap,
		turnStartMap,
	});

	// 渲染进程崩溃 / 重新加载时，旧 subscription 永远不会等到 UNSUBSCRIBE IPC
	// 调用——它们的回调还挂在 runtime 上、继续接收 agent 事件、继续往 dead
	// frame 上 send（哪怕有 isDestroyed 守卫，事件流仍在 runtime 端继续）。
	// 这里集中清理一次：渲染端恢复后会重新 SUBSCRIBE，生成新的 subscriptionId。
	webContents.on("did-start-navigation", pluginCalls.onDidStartNavigation);

	const historyViewers = registerSessionViewerIpc({ webContents, getRuntime });

	const onRenderGone = (): void => {
		sessionLog.warn(
			`render-process-gone; clearing ${eventSubscriptions.size} subscription(s) and ${historyViewers.size} viewer(s)`,
		);
		pluginCalls.markHostUnavailable();
		eventSubscriptions.closeAll();
		historyViewers.closeAll();
		interactions.cancelAll();
		// 进行中的工具调用已随上面 markUnavailable 作废租约而结算。
		pluginCalls.settleCallsOnRenderGone();
	};
	webContents.on("render-process-gone", onRenderGone);

	return {
		warmRuntime: () => {
			if (disposed || webContents.isDestroyed()) return;
			getRuntime();
		},
		teardown: () => {
			disposed = true;
			teardownSwarmIpc();
			unsubscribeConversationListChanged();
			webContents.removeListener("did-start-navigation", pluginCalls.onDidStartNavigation);
			webContents.removeListener("render-process-gone", onRenderGone);
			pluginCalls.disposeHost();
			historyViewers.closeAll();
			unsubscribeRunning?.();
			unsubscribeSwarmActivity();
			unsubscribeRunning = undefined;
			releaseNotificationSubs();
			petPresentationController.dispose();
			eventSubscriptions.closeAll();
			interactions.cancelAll();
			// 进行中的工具调用已随上面 dispose 作废租约而结算。
			pluginCalls.settleCallsOnTeardown();
			interactions.unregister();
			unregisterMcpTasksChanged();
			pluginCalls.clearInvokers();
			// 不在此处 disposeAllSessions：共享 runtime 的 session 可能正被
			// scheduler/batch-tasks 在后台使用。全进程 session 释放由 main.ts
			// 的 before-quit 负责（见 disposeSharedRuntime）。
		},
	};
}
