import type { RuntimeHost } from "@vetta/runtime-core";
import { BrowserWindow, type WebContents } from "electron";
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
import { createInteractiveSessions } from "../conversations/interactive-sessions.js";
import { sendToRenderer } from "../conversations/renderer-interaction-requests.js";
import { getAppLogger } from "../logger.js";
import { forgetMessageAnnotations } from "../message-annotations/host.js";
import { forgetDeletedSessionAttention } from "../notifications/index.js";
import { PetSessionPresentationController } from "../pet/pet-session-presentation-controller.js";
import { sendPetCommandToWindow } from "../pet-window.js";
import { getSharedRuntime } from "../runtime.js";
import { notifyAutomationSessionsDeleted } from "../scheduler/session-deletion.js";
import { broadcastToAllWindows } from "./session-broadcast.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { registerSessionCommandsIpc } from "./session-commands.js";
import { registerSessionDefaultConversationIpc } from "./session-default-conversation.js";
import { registerSessionEventsIpc } from "./session-events.js";
import { registerSessionExtensionsIpc } from "./session-extensions.js";
import { registerSessionInteractionsIpc } from "./session-interactions.js";
import { registerSessionPluginCallsIpc } from "./session-plugin-calls.js";
import { registerSessionSettingsIpc } from "./session-settings.js";
import { registerSessionSwarmIpc } from "./session-swarm.js";
import { registerSessionViewerIpc } from "./session-viewer.js";

export { ensureConversationSubCwd, resolveSessionDirForCwd } from "../conversations/session-paths.js";

const sessionLog = getAppLogger("session");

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

	const unsubscribeSwarmActivity = registerSessionCommandsIpc({
		getRuntime,
		getConversationService,
		getSessionCommands,
		sessionCwdMap,
		touchInteractiveSession,
		attachNotificationSub,
		disposeInteractiveSession,
		scheduleIdleInteractiveSessionReconcile,
	});

	registerSessionSettingsIpc({ getRuntime });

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
