import { sanitizeExternalSessionTitle } from "../../shared/external-session-title.js";
import type { ConversationListChangedEvent } from "../conversations/conversation-list-events.js";

const MAX_OPTIMISTIC_TITLE_LENGTH = 80;
const DEFAULT_INPUT_PROBE_DELAY_MS = 2_000;

export interface ExternalInvocationStartedNotice {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId: string;
	readonly agentLabel: string;
	readonly prompt: string;
	readonly cwd: string;
	readonly startedAt: string;
	readonly historyResumeTitle?: string;
}

export interface ExternalInvocationInputNotice {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId: string;
	readonly cwd: string;
	readonly startedAt: string;
	readonly data: string;
}

export interface ExternalInvocationExitedNotice {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId: string;
	readonly cwd: string;
	readonly startedAt: string;
	readonly externalSessionId: string | null;
}

export interface ExternalInvocationSessionNamingDeps {
	getSessionPath(sessionId: string): string | undefined;
	getSessionName(sessionId: string): string | undefined;
	hasMessages(sessionId: string): boolean;
	readSessionCwd(sessionPath: string): Promise<string | undefined>;
	resolveListCwd(cwd: string): string;
	generateTitle(sessionId: string, userText: string): Promise<string | null>;
	renameSessionById(sessionId: string, name: string): Promise<void>;
	emitListChanged(event: ConversationListChangedEvent): void;
	locateExternalTitle?(input: {
		readonly agentId: string;
		readonly cwd: string;
		readonly startedAt: number;
		readonly externalSessionId?: string | null;
	}): Promise<string | null>;
	now?: () => number;
	probeDelayMs?: number;
	onWarn?: (message: string, error: unknown) => void;
}

export interface ExternalInvocationSessionNaming {
	onStarted(notice: ExternalInvocationStartedNotice): void;
	onPersisted(sessionId: string, fallbackCwd: string): void;
	onInput(notice: ExternalInvocationInputNotice): void;
	onExited(notice: ExternalInvocationExitedNotice): void;
	forgetSession(sessionId: string): void;
	dispose(): void;
}

/**
 * 为通过外部 Agent 创建或发起的 Vetta 会话维护侧边栏标题与刷新通知：
 * 1. 立即发出列表变更事件（带首条提示/续跑标题/外部 Agent 名称兜底），避免侧栏停在「未命名会话」；
 * 2. 带提示词的首轮外部调用在后台触发自动命名（失败时仍保留首条提示词，不阻塞外部终端启动）；
 * 3. 从外部历史续跑且无新提示词时沿用外部会话原标题；
 * 4. 空提示词直接打开交互式终端时，在用户于终端提交输入或退出后异步读取外部会话标题补齐命名，
 *    且永不覆盖用户已手工设置的会话名。
 */
export function createExternalInvocationSessionNaming(
	deps: ExternalInvocationSessionNamingDeps,
): ExternalInvocationSessionNaming {
	const autoTitleScheduled = new Set<string>();
	const promptedSessions = new Set<string>();
	const resolvedSessionCwd = new Map<string, string>();
	const inputProbeTimers = new Map<string, { sessionId: string; timer: ReturnType<typeof setTimeout> }>();
	const now = deps.now ?? (() => Date.now());
	const probeDelayMs = deps.probeDelayMs ?? DEFAULT_INPUT_PROBE_DELAY_MS;
	let disposed = false;

	function hasExplicitName(sessionId: string): boolean {
		const name = deps.getSessionName(sessionId);
		return typeof name === "string" && sanitizeExternalSessionTitle(name) !== null;
	}

	async function resolveTarget(
		sessionId: string,
		fallbackCwd: string,
	): Promise<{ sessionPath: string; sessionCwd: string; listCwd: string } | null> {
		const sessionPath = deps.getSessionPath(sessionId);
		if (!sessionPath) return null;
		let sessionCwd = resolvedSessionCwd.get(sessionId);
		if (!sessionCwd) {
			sessionCwd = (await deps.readSessionCwd(sessionPath).catch(() => undefined)) ?? fallbackCwd;
			resolvedSessionCwd.set(sessionId, sessionCwd);
		}
		return {
			sessionPath,
			sessionCwd,
			listCwd: deps.resolveListCwd(sessionCwd),
		};
	}

	function clearProbeTimer(invocationId: string): void {
		const pending = inputProbeTimers.get(invocationId);
		if (!pending) return;
		clearTimeout(pending.timer);
		inputProbeTimers.delete(invocationId);
	}

	async function applySessionTitleIfUnnamed(
		sessionId: string,
		fallbackCwd: string,
		rawTitle: string,
	): Promise<boolean> {
		if (disposed) return false;
		const title = normalizeTitle(rawTitle);
		if (!title || hasExplicitName(sessionId)) return false;
		const target = await resolveTarget(sessionId, fallbackCwd);
		if (disposed || !target || hasExplicitName(sessionId)) return false;
		try {
			await deps.renameSessionById(sessionId, title);
		} catch (error) {
			deps.onWarn?.("external invocation session rename failed", error);
			return false;
		}
		if (!disposed) {
			deps.emitListChanged({ cwd: target.listCwd, sessionPath: target.sessionPath });
		}
		return true;
	}

	async function probeExternalTitle(input: {
		readonly sessionId: string;
		readonly agentId: string;
		readonly cwd: string;
		readonly startedAt: string;
		readonly externalSessionId?: string | null;
	}): Promise<void> {
		if (disposed || !deps.locateExternalTitle) return;
		if (
			hasExplicitName(input.sessionId) ||
			deps.hasMessages(input.sessionId) ||
			promptedSessions.has(input.sessionId)
		) {
			return;
		}
		const startedAtMs = Date.parse(input.startedAt);
		if (!Number.isFinite(startedAtMs)) return;
		const title = await deps
			.locateExternalTitle({
				agentId: input.agentId,
				cwd: input.cwd,
				startedAt: startedAtMs,
				externalSessionId: input.externalSessionId,
			})
			.catch((error) => {
				deps.onWarn?.("external invocation title discovery failed", error);
				return null;
			});
		if (!title || disposed) return;
		if (deps.hasMessages(input.sessionId)) return;
		await applySessionTitleIfUnnamed(input.sessionId, input.cwd, title);
	}

	return {
		onStarted(notice) {
			if (disposed) return;
			const prompt = normalizeTitle(notice.prompt);
			const resumeTitle = normalizeTitle(notice.historyResumeTitle ?? "");
			const optimisticLabel = prompt ?? resumeTitle ?? normalizeTitle(notice.agentLabel) ?? notice.agentId;
			if (prompt) promptedSessions.add(notice.sessionId);

			void resolveTarget(notice.sessionId, notice.cwd).then((target) => {
				if (disposed || !target) return;
				deps.emitListChanged({
					cwd: target.listCwd,
					sessionPath: target.sessionPath,
					session: {
						id: notice.sessionId,
						cwd: target.sessionCwd,
						firstMessage: optimisticLabel,
						modifiedAt: now(),
					},
				});
			});

			if (prompt) {
				if (
					!hasExplicitName(notice.sessionId) &&
					!deps.hasMessages(notice.sessionId) &&
					!autoTitleScheduled.has(notice.sessionId)
				) {
					autoTitleScheduled.add(notice.sessionId);
					void deps
						.generateTitle(notice.sessionId, notice.prompt.trim())
						.then(async (generated) => {
							if (!generated) {
								autoTitleScheduled.delete(notice.sessionId);
								return;
							}
							await applySessionTitleIfUnnamed(notice.sessionId, notice.cwd, generated);
						})
						.catch((error) => {
							autoTitleScheduled.delete(notice.sessionId);
							deps.onWarn?.("external invocation auto-title failed", error);
						});
				}
				return;
			}

			if (resumeTitle && !hasExplicitName(notice.sessionId) && !deps.hasMessages(notice.sessionId)) {
				void applySessionTitleIfUnnamed(notice.sessionId, notice.cwd, resumeTitle);
			}
		},

		onPersisted(sessionId, fallbackCwd) {
			if (disposed) return;
			void resolveTarget(sessionId, fallbackCwd).then((target) => {
				if (disposed || !target) return;
				deps.emitListChanged({ cwd: target.listCwd, sessionPath: target.sessionPath });
			});
		},

		onInput(notice) {
			if (disposed || !deps.locateExternalTitle) return;
			if (!notice.data.includes("\r") && !notice.data.includes("\n")) return;
			if (
				hasExplicitName(notice.sessionId) ||
				deps.hasMessages(notice.sessionId) ||
				promptedSessions.has(notice.sessionId)
			) {
				return;
			}
			clearProbeTimer(notice.invocationId);
			const timer = setTimeout(() => {
				inputProbeTimers.delete(notice.invocationId);
				void probeExternalTitle(notice);
			}, probeDelayMs);
			timer.unref?.();
			inputProbeTimers.set(notice.invocationId, { sessionId: notice.sessionId, timer });
		},

		onExited(notice) {
			clearProbeTimer(notice.invocationId);
			if (disposed) return;
			void probeExternalTitle(notice);
		},

		forgetSession(sessionId) {
			autoTitleScheduled.delete(sessionId);
			promptedSessions.delete(sessionId);
			resolvedSessionCwd.delete(sessionId);
			for (const [invocationId, entry] of inputProbeTimers) {
				if (entry.sessionId !== sessionId) continue;
				clearTimeout(entry.timer);
				inputProbeTimers.delete(invocationId);
			}
		},

		dispose() {
			disposed = true;
			for (const entry of inputProbeTimers.values()) clearTimeout(entry.timer);
			inputProbeTimers.clear();
			autoTitleScheduled.clear();
			promptedSessions.clear();
			resolvedSessionCwd.clear();
		},
	};
}

function normalizeTitle(text: string): string | null {
	return sanitizeExternalSessionTitle(text, MAX_OPTIMISTIC_TITLE_LENGTH);
}
