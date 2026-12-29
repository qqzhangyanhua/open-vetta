import { perfSendBegin, perfSendMark } from "@shared/lib/perf-send";
import type { OpenSessionOptions, SendMessageOptions, SessionExecutionMode } from "@shared/store/atoms";
import { activeSessionAtom, pendingSessionSendAtom, selectedModelAtom } from "@shared/store/atoms";
import { getDefaultStore } from "jotai";
import { useCallback, useRef } from "react";
import { dispatchConversationFeed } from "../../services/conversation-feed-store";
import type { StartNewSessionGoal } from "../../services/goal-mode-entry";
import { restoreStagedNewSessionSend, stageNewSessionSend } from "../../services/staged-new-session-send";
import type { SendInteractionContext } from "../input-bar/types";

interface NewSessionSendOptions {
	readonly cwd: string;
	readonly defaultConversationCwd?: string;
	readonly spaceId?: string;
	readonly draftKey?: string;
	readonly executionMode: SessionExecutionMode;
	/**
	 * 发送前必须先跑完的一步，返回真正的目标 cwd（新会话页用它把待创建的项目落盘）。
	 * 返回 null 表示放弃本次发送——重复发送闸门会随之释放，输入内容留在原地。
	 * 不传则直接用 {@link NewSessionSendOptions.cwd}。
	 */
	readonly prepareCwd?: () => Promise<string | null>;
	/**
	 * 建会话前的 worktree 准备（ADR-0172）：交给 openSession 在导航并首帧绘制后执行，
	 * 避免 git worktree add 与 setup 命令阻塞新会话页跳转。
	 * undefined 表示照旧在项目目录运行，null 表示放弃本次发送。
	 */
	readonly prepareWorktree?: (
		cwd: string,
		onProgress?: (label: string | null) => void,
	) => Promise<string | null | undefined>;
	/** 建出的会话不带蜂群：模型也不能自己开。 */
	readonly withoutSwarm?: boolean;
	readonly openSession: (
		cwd: string,
		sessionPath?: string,
		executionMode?: SessionExecutionMode,
		options?: OpenSessionOptions,
	) => Promise<void>;
	readonly sendMessage: (overrideText?: string, options?: SendMessageOptions) => Promise<unknown>;
}

export function useNewSessionSend(options: NewSessionSendOptions): {
	readonly send: (overrideText?: string, context?: SendInteractionContext) => Promise<void>;
	readonly ensureSession: () => Promise<{ sessionId: string; cwd: string } | null>;
	readonly startGoal: StartNewSessionGoal;
} {
	const sendingRef = useRef(false);
	const {
		cwd,
		defaultConversationCwd,
		spaceId,
		draftKey,
		executionMode,
		prepareCwd,
		prepareWorktree,
		withoutSwarm,
		openSession,
		sendMessage,
	} = options;

	const send = useCallback(
		async (overrideText?: string, context?: SendInteractionContext): Promise<void> => {
			if (sendingRef.current) return;
			sendingRef.current = true;
			const interactionId = context?.interactionId ?? perfSendBegin("new-session-programmatic");
			perfSendMark("new-session-submit", interactionId);
			try {
				// 准备阶段也在闸门内：连点两下发送不会创建出两个项目。
				const targetCwd = prepareCwd ? await prepareCwd() : cwd;
				if (!targetCwd) return;
				const stagedInput = stageNewSessionSend(overrideText, interactionId);
				if (!stagedInput) return;
				const messageId = stagedInput.optimisticMessage.id;
				// pendingSessionSendAtom 是全局忙碌态（所有会话的输入栏与「正在回复」都读它），
				// 由这里设置也由这里负责收尾：无论打开被切走取代、建会话失败还是发送提前返回，
				// 都必须释放，否则别的会话会一直显示忙碌、暂停按钮也无从中止。
				const releasePending = (): void => {
					const store = getDefaultStore();
					if (store.get(pendingSessionSendAtom)?.messageId === messageId) store.set(pendingSessionSendAtom, null);
				};
				let settled = false;
				getDefaultStore().set(pendingSessionSendAtom, { messageId, interactionId });
				// 发送意图确认后立即建立 assistant 草稿，头像/名称与暂停按钮同帧出现；
				// 后续 worktree 准备、session.create、订阅和 prompt 只负责让该草稿进入正式流式生命周期。
				dispatchConversationFeed({ type: "turn.pending", startedAt: Date.now() });
				try {
					await openSession(targetCwd, undefined, executionMode, {
						interactionId,
						...(prepareWorktree
							? { prepareWorktree: (onProgress) => prepareWorktree(targetCwd, onProgress) }
							: {}),
						...(withoutSwarm ? { withoutSwarm } : {}),
						newSessionDraftKey: draftKey,
						newConversationSpace: targetCwd === defaultConversationCwd ? spaceId : undefined,
						navigateBeforeCreate: true,
						preserveMessagesBeforeCreate: true,
						onCreateError: () => {
							settled = true;
							releasePending();
							restoreStagedNewSessionSend(stagedInput);
						},
						onPromptReady: async () => {
							settled = true;
							await sendMessage(undefined, {
								interactionId,
								stagedInput,
								stagedInputOrigin: "new-session",
							})
								.catch((error: unknown) => {
									console.error("[useNewSessionSend] prompt-ready send failed", error);
								})
								.finally(releasePending);
						},
					});
				} finally {
					// 打开被后来的切换取代（或水合失败）时 openSession 静默返回，首条消息从未派发：
					// 释放忙碌态，并把消息退回新会话草稿（已离开则留作可恢复项）。
					if (!settled) {
						releasePending();
						restoreStagedNewSessionSend(stagedInput);
					}
				}
			} finally {
				sendingRef.current = false;
			}
		},
		[
			cwd,
			defaultConversationCwd,
			draftKey,
			spaceId,
			executionMode,
			prepareCwd,
			prepareWorktree,
			withoutSwarm,
			openSession,
			sendMessage,
		],
	);

	const ensureSession = useCallback(async (): Promise<{ sessionId: string; cwd: string } | null> => {
		if (sendingRef.current) return null;
		sendingRef.current = true;
		try {
			const targetCwd = prepareCwd ? await prepareCwd() : cwd;
			if (!targetCwd) return null;
			// 不等待 openSession 尾部的 getState / getQueueState / loadSessions：
			// 一旦 onPromptReady 就绪立刻返回给外部 Agent 发车，消除数百毫秒的串行启动延迟。
			return await new Promise<{ sessionId: string; cwd: string } | null>((resolve) => {
				let settled = false;
				const finish = (value: { sessionId: string; cwd: string } | null): void => {
					if (settled) return;
					settled = true;
					resolve(value);
				};
				void openSession(targetCwd, undefined, executionMode, {
					navigateBeforeCreate: true,
					...(draftKey ? { newSessionDraftKey: draftKey } : {}),
					...(targetCwd === defaultConversationCwd && spaceId ? { newConversationSpace: spaceId } : {}),
					onPromptReady: (sessionId) => {
						const active = getDefaultStore().get(activeSessionAtom);
						finish(active ? { sessionId: active.runtimeId, cwd: active.cwd } : { sessionId, cwd: targetCwd });
					},
				}).then(
					() => finish(null),
					() => finish(null),
				);
			});
		} finally {
			sendingRef.current = false;
		}
	}, [cwd, defaultConversationCwd, draftKey, executionMode, openSession, prepareCwd, spaceId]);

	const startGoal = useCallback<StartNewSessionGoal>(
		async (objective) => {
			if (sendingRef.current) return null;
			sendingRef.current = true;
			const modelKey = getDefaultStore().get(selectedModelAtom);
			const interactionId = perfSendBegin("new-session-goal");
			perfSendMark("new-session-goal-submit", interactionId);
			try {
				const targetCwd = prepareCwd ? await prepareCwd() : cwd;
				if (!targetCwd) return null;
				let startPromise: ReturnType<StartNewSessionGoal> | undefined;
				await openSession(targetCwd, undefined, executionMode, {
					interactionId,
					...(modelKey ? { initialGoalModelKey: modelKey } : {}),
					...(prepareWorktree ? { prepareWorktree: (onProgress) => prepareWorktree(targetCwd, onProgress) } : {}),
					...(withoutSwarm ? { withoutSwarm } : {}),
					newSessionDraftKey: draftKey,
					newConversationSpace: targetCwd === defaultConversationCwd ? spaceId : undefined,
					navigateBeforeCreate: true,
					onPromptReady: (sessionId) => {
						startPromise = (async () => {
							if (modelKey) await window.vetta.session.updateSettings(sessionId, { modelKey });
							const state = await window.vetta.session.startGoal(sessionId, objective);
							return { sessionId, state };
						})();
						return startPromise;
					},
				});
				return startPromise ? await startPromise : null;
			} finally {
				sendingRef.current = false;
			}
		},
		[
			cwd,
			defaultConversationCwd,
			draftKey,
			spaceId,
			executionMode,
			openSession,
			prepareCwd,
			prepareWorktree,
			withoutSwarm,
		],
	);

	return { send, ensureSession, startGoal };
}
