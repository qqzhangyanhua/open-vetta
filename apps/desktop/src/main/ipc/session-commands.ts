import { basename } from "node:path";
import {
	CODING_AGENT_NEXT_PROMPT_SUGGESTIONS,
	CODING_AGENT_SESSION_TITLE_GENERATE,
	CODING_AGENT_TODO_CLEAR,
} from "@vetta/coding-agent/session-extensions";
import type { RuntimeHost } from "@vetta/runtime-core";
import { ipcMain } from "electron";
import { SESSION_SEARCH_CHANNELS } from "../../shared/session-search.js";
import { stopSessionBackgroundWork } from "../agent-runtime/stop-session-work.js";
import type { DesktopConversationService } from "../conversations/desktop-conversation-service.js";
import type { DesktopSessionCommands } from "../conversations/desktop-session-commands.js";
import { desktopSessionSearch } from "../conversations/desktop-session-search.js";
import {
	externalizeHistoryImagesForIpc,
	externalizeMessagesImagesForIpc,
} from "../conversations/externalize-images-for-ipc.js";
import { parsePromptRequest } from "../conversations/prompt-request-schema.js";
import type { DesktopCodingAgentSessionConfig } from "../conversations/resolve-session-config.js";
import { readSessionCwdFromHeader } from "../conversations/session-paths.js";
import { listRuntimeSessionProjects, listSessionHistory } from "../conversations/session-query-service.js";
import { getAppLogger } from "../logger.js";
import { pluginAgentContributionService } from "../plugins/plugin-catalog.js";
import { summarizeAgentPluginRuntimeConfig } from "../plugins/plugin-runtime-config-builder.js";
import { peekSharedRuntime } from "../runtime.js";
import { getDesktopSwarmActivity } from "../swarm/swarm-activity.js";
import { broadcastToAllWindows } from "./session-broadcast.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { assertExecutionMode, assertNonEmptyString, assertSessionKind } from "./session-guards.js";
import { parseSessionTraceContext } from "./session-trace-context.js";

const sessionLog = getAppLogger("session");
const pluginLog = getAppLogger("plugin");

async function deleteExternalInvocationsForSession(sessionPath: string): Promise<void> {
	// Lazy: session ipc is registered before the invocation service is constructed.
	const { externalInvocationService } = await import("./external-invocation.js");
	await externalInvocationService().deleteSession(basename(sessionPath).replace(/\.jsonl$/i, ""));
}

export interface SessionCommandsIpcContext {
	readonly getRuntime: () => RuntimeHost;
	readonly getConversationService: () => DesktopConversationService;
	readonly getSessionCommands: () => DesktopSessionCommands;
	readonly sessionCwdMap: Map<string, string>;
	readonly touchInteractiveSession: (sessionId: string) => void;
	readonly attachNotificationSub: (sessionId: string, cwd: string) => void;
	readonly disposeInteractiveSession: (sessionId: string) => Promise<void>;
	readonly scheduleIdleInteractiveSessionReconcile: () => void;
}

/**
 * 会话命令的 handler：创建、列表与搜索、prompt、继续与中止、输入队列、消息与分支、删除与改名、标题与下一句建议，
 * 以及运行中会话和 swarm 工作中会话的查询。返回摘掉 swarm 工作态广播的 disposer。
 */
export function registerSessionCommandsIpc({
	getRuntime,
	getConversationService,
	getSessionCommands,
	sessionCwdMap,
	touchInteractiveSession,
	attachNotificationSub,
	disposeInteractiveSession,
	scheduleIdleInteractiveSessionReconcile,
}: SessionCommandsIpcContext): () => void {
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

	return unsubscribeSwarmActivity;
}
