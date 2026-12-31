import type { RuntimeHost, SessionEvent } from "@vetta/runtime-core";
import { stopMonitoringRuntimeSession } from "../app-monitor/app-monitor-service.js";
import { getAppLogger } from "../logger.js";
import { notify } from "../notifications/index.js";
import { SessionTurnNotificationController } from "../notifications/session-turn-notification-controller.js";
import type { PetSessionPresentationController } from "../pet/pet-session-presentation-controller.js";
import { getBusySessionPaths } from "../swarm/swarm-activity.js";
import {
	collectRunningInteractiveSessionIds,
	InteractiveSessionResidencyTracker,
	reconcileIdleInteractiveSessions,
} from "./idle-session-residency.js";
import { forgetInteractiveSessionOwned, markInteractiveSessionOwned } from "./session-activity.js";

const sessionLog = getAppLogger("session");

export interface InteractiveSessionsContext {
	readonly getRuntime: () => RuntimeHost;
	readonly petPresentationController: Pick<PetSessionPresentationController, "handleSessionEvent" | "forgetSession">;
}

/** 一个窗口里交互式 session 的每会话状态：cwd、调试记录、常驻记账与常驻通知订阅。 */
export interface InteractiveSessions {
	readonly sessionCwdMap: Map<string, string>;
	readonly debugSeqMap: Map<string, number>;
	readonly turnStartMap: Map<string, number>;
	readonly interactiveResidency: Pick<InteractiveSessionResidencyTracker, "has">;
	readonly touchInteractiveSession: (sessionId: string) => void;
	readonly attachNotificationSub: (sessionId: string, cwd: string) => void;
	readonly disposeInteractiveSession: (sessionId: string) => Promise<void>;
	readonly scheduleIdleInteractiveSessionReconcile: () => void;
	/** 释放全部常驻通知订阅。 */
	readonly releaseNotificationSubs: () => void;
}

export function createInteractiveSessions({
	getRuntime,
	petPresentationController,
}: InteractiveSessionsContext): InteractiveSessions {
	/** Track session cwd for debug file writing */
	const sessionCwdMap = new Map<string, string>();
	/** Track debug request sequence per session */
	const debugSeqMap = new Map<string, number>();
	/** Track turn start time per session for duration calculation */
	const turnStartMap = new Map<string, number>();
	const interactiveResidency = new InteractiveSessionResidencyTracker();
	const touchInteractiveSession = (sessionId: string): void => {
		interactiveResidency.touch(sessionId);
		markInteractiveSessionOwned(sessionId);
	};
	/**
	 * ADR-0002: 交互式 session 的常驻通知订阅（独立于渲染端视图订阅，不随
	 * 切换 session 销毁）。只有经本 IPC CHANNELS.CREATE 创建的 session 才会挂，
	 * 故天然只覆盖交互式 session（批量/定时任务直接调 runtime.createSession）。
	 */
	const notificationSubs = new Map<string, () => void>();

	/** 给某交互式 session 挂常驻通知订阅；已挂则跳过。 */
	const attachNotificationSub = (sessionId: string, cwd: string): void => {
		if (notificationSubs.has(sessionId)) return;
		const notificationController = new SessionTurnNotificationController();
		const runtime = getRuntime();
		const unsubscribe = runtime.subscribe(sessionId, (ev: SessionEvent) => {
			petPresentationController.handleSessionEvent(ev);
			const outcome = notificationController.handle(ev);
			const sessionPath = outcome ? runtime.getSessionPath(sessionId) : undefined;
			if (outcome && sessionPath) {
				void notify({
					type: "agent-turn-complete",
					sessionPath,
					cwd,
					outcome: outcome === "failed" ? "error" : "completed",
				});
			}
		});
		notificationSubs.set(sessionId, unsubscribe);
	};

	/** 释放某 session 的常驻通知订阅。 */
	const detachNotificationSub = (sessionId: string): void => {
		const unsubscribe = notificationSubs.get(sessionId);
		if (unsubscribe) {
			unsubscribe();
			notificationSubs.delete(sessionId);
		}
	};

	const forgetInteractiveSession = (sessionId: string): void => {
		interactiveResidency.forget(sessionId);
		forgetInteractiveSessionOwned(sessionId);
		sessionCwdMap.delete(sessionId);
		debugSeqMap.delete(sessionId);
		turnStartMap.delete(sessionId);
		detachNotificationSub(sessionId);
		petPresentationController.forgetSession(sessionId);
		stopMonitoringRuntimeSession(sessionId);
	};

	const disposeInteractiveSession = async (sessionId: string): Promise<void> => {
		await getRuntime().disposeSession(sessionId);
		forgetInteractiveSession(sessionId);
	};

	const scheduleIdleInteractiveSessionReconcile = (): void => {
		const runtime = getRuntime();
		const runningIds = collectRunningInteractiveSessionIds(
			interactiveResidency.trackedIds(),
			(sessionId) => runtime.getSessionPath(sessionId),
			getBusySessionPaths(runtime),
		);
		void reconcileIdleInteractiveSessions({
			tracker: interactiveResidency,
			runningIds,
			dispose: disposeInteractiveSession,
			onDisposeError: (sessionId, error) => {
				sessionLog.warn("idle interactive session dispose failed", sessionId, error);
			},
		});
	};

	const releaseNotificationSubs = (): void => {
		for (const unsubscribe of notificationSubs.values()) {
			unsubscribe();
		}
		notificationSubs.clear();
	};

	return {
		sessionCwdMap,
		debugSeqMap,
		turnStartMap,
		interactiveResidency,
		touchInteractiveSession,
		attachNotificationSub,
		disposeInteractiveSession,
		scheduleIdleInteractiveSessionReconcile,
		releaseNotificationSubs,
	};
}
