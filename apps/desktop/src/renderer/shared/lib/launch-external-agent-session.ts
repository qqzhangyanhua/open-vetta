import { i18n } from "@shared/i18n";
import { ipcErrorReason } from "@shared/lib/ipc-error";
import {
	activeSessionAtom,
	bottomPanelStateAtomFamily,
	conversationBucketCwd,
	defaultConversationCwdAtom,
	dispatchBottomPanelAtomFamily,
	estimateExternalTerminalSize,
	findBottomPanelTab,
	formatExternalProjectLabel,
	openSessionFnRef,
	pendingSessionOpenAtom,
	recordOptimisticSessionExternalAgent,
	selectedSpaceAtom,
	sessionsMapAtom,
	showToast,
	upsertLocalSession,
} from "@shared/store/atoms";
import { rememberExternalRecipient } from "@shared/store/external-recipient";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { getDefaultStore } from "jotai";
import {
	type ExternalWorkingCopyUnavailableReason,
	readExternalWorkingCopyUnavailable,
} from "../../../shared/external-working-copy";

type JotaiStore = ReturnType<typeof getDefaultStore>;

const workingCopyUnavailableKey = {
	"no-cheap-clone": "chat:externalInvocation.workingCopy.unavailable.noCheapClone",
	"git-unavailable": "chat:externalInvocation.workingCopy.unavailable.gitUnavailable",
	"unborn-repository": "chat:externalInvocation.workingCopy.unavailable.unbornRepository",
	"copies-inside-directory": "chat:externalInvocation.workingCopy.unavailable.copiesInsideDirectory",
} as const satisfies Record<ExternalWorkingCopyUnavailableReason, string>;

export interface ExternalAgentSessionStarter {
	start(request: {
		sessionId: string;
		cwd: string;
		prompt: string;
		agentId: string;
		referencedPaths?: readonly string[];
		externalSessionId?: string | null;
		newSession?: boolean;
		historyResume?: { readonly externalSessionId: string; readonly cwd: string; readonly title?: string };
		isolated?: boolean;
		cols?: number;
		rows?: number;
	}): Promise<{ invocationId: string }>;
}

export interface LaunchExternalAgentInNewSessionInput {
	readonly sourceCwd: string;
	readonly agentId: string;
	readonly agentLabel: string;
	readonly prompt?: string;
	readonly referencedPaths?: readonly string[];
	readonly historyResume?: {
		readonly externalSessionId: string;
		readonly cwd: string;
		readonly title?: string;
	};
	readonly isolated?: boolean;
	readonly onRestorePrompt?: (prompt: string) => void;
	readonly client?: ExternalAgentSessionStarter | null;
	readonly store?: JotaiStore;
}

let launching = false;

/**
 * 为外部 Agent 新建一条独立的 Vetta 会话并全屏打开其终端（不复用或污染原会话的标签栏）。
 * 先提交新会话路由与乐观侧栏项（含 Agent 归属图标），待会话就绪后再启动外部 CLI 进程。
 */
export async function launchExternalAgentInNewSession(input: LaunchExternalAgentInNewSessionInput): Promise<boolean> {
	if (launching) return false;
	const text = (input.prompt ?? "").trim();
	const restore = (): void => {
		if (text.length > 0) input.onRestorePrompt?.(text);
	};
	if (!input.sourceCwd || isSshProjectUri(input.sourceCwd)) {
		restore();
		return false;
	}
	const open = openSessionFnRef.current;
	const client = input.client ?? window.vetta?.externalInvocations ?? null;
	if (!open || !client) {
		restore();
		showToast({
			variant: "error",
			message: i18n.t("chat:externalInvocation.startFailed", { agent: input.agentLabel }),
		});
		return false;
	}

	const store = input.store ?? getDefaultStore();
	const defaultCwd = store.get(defaultConversationCwdAtom);
	const targetCwd = conversationBucketCwd(input.sourceCwd, defaultCwd);
	const spaceId = defaultCwd && targetCwd === defaultCwd ? store.get(selectedSpaceAtom) : undefined;
	launching = true;

	let promptReadyPromise: Promise<boolean> | null = null;
	try {
		await open(targetCwd, undefined, undefined, {
			navigateBeforeCreate: true,
			...(spaceId ? { newConversationSpace: spaceId } : {}),
			onPromptReady: (sessionId) => {
				promptReadyPromise = startExternalInvocationInSession({
					sessionId,
					fallbackCwd: targetCwd,
					defaultCwd,
					text,
					input,
					client,
					store,
				});
				return promptReadyPromise;
			},
		});
		if (!promptReadyPromise) {
			restore();
			return false;
		}
		return await promptReadyPromise;
	} catch {
		restore();
		showToast({
			variant: "error",
			message: i18n.t("chat:externalInvocation.startFailed", { agent: input.agentLabel }),
		});
		return false;
	} finally {
		launching = false;
	}
}

async function startExternalInvocationInSession({
	sessionId,
	fallbackCwd,
	defaultCwd,
	text,
	input,
	client,
	store,
}: {
	readonly sessionId: string;
	readonly fallbackCwd: string;
	readonly defaultCwd: string;
	readonly text: string;
	readonly input: LaunchExternalAgentInNewSessionInput;
	readonly client: ExternalAgentSessionStarter;
	readonly store: JotaiStore;
}): Promise<boolean> {
	try {
		const active = store.get(activeSessionAtom);
		const pending = store.get(pendingSessionOpenAtom);
		const sessionPath = active?.runtimeId === sessionId ? active.sessionPath : (pending?.sessionPath ?? "");
		const sessionCwd = active?.runtimeId === sessionId ? active.cwd : pending?.cwd || fallbackCwd;
		const resumeTitle = input.historyResume?.title?.replace(/\s+/g, " ").trim() ?? "";
		const optimisticLabel =
			text.replace(/\s+/g, " ").trim().slice(0, 80) || resumeTitle.slice(0, 80) || input.agentLabel;

		if (sessionPath) {
			rememberExternalRecipient(sessionPath, input.agentId);
		}
		recordOptimisticSessionExternalAgent(
			sessionId,
			input.agentId,
			input.historyResume?.externalSessionId ?? null,
			store,
		);
		if (sessionPath && optimisticLabel) {
			const bucketCwd = conversationBucketCwd(sessionCwd, defaultCwd);
			store.set(sessionsMapAtom, (prev) =>
				upsertLocalSession(prev, bucketCwd, {
					id: sessionId,
					path: sessionPath,
					cwd: sessionCwd,
					firstMessage: optimisticLabel,
					modifiedAt: Date.now(),
				}),
			);
		}

		const size = estimateExternalTerminalSize();
		const bound = input.historyResume ?? null;
		const started = await client.start({
			sessionId,
			cwd: bound?.cwd ?? sessionCwd,
			prompt: text,
			agentId: input.agentId,
			...(input.referencedPaths && input.referencedPaths.length > 0
				? { referencedPaths: input.referencedPaths }
				: {}),
			externalSessionId: bound?.externalSessionId ?? null,
			newSession: !bound,
			...(bound
				? {
						historyResume: {
							externalSessionId: bound.externalSessionId,
							cwd: bound.cwd,
							...(text.length === 0 && resumeTitle ? { title: resumeTitle } : {}),
						},
					}
				: {}),
			...(input.isolated ? { isolated: true } : {}),
			...(size ? { cols: size.cols, rows: size.rows } : {}),
		});

		const latestActive = store.get(activeSessionAtom);
		const scopeKey = sessionPath || (latestActive?.runtimeId === sessionId ? latestActive.sessionPath : "");
		if (scopeKey) {
			const alreadyOpen = findBottomPanelTab(
				store.get(bottomPanelStateAtomFamily(scopeKey)).root,
				started.invocationId,
			);
			store.set(dispatchBottomPanelAtomFamily(scopeKey), {
				type: "open-external-invocation",
				tabId: started.invocationId,
				newLeafId: `leaf-${started.invocationId}`,
				payload: {
					invocationId: started.invocationId,
					status: "running",
					agentId: input.agentId,
					agentLabel: input.agentLabel,
					projectLabel: formatExternalProjectLabel(bound?.cwd ?? sessionCwd, defaultCwd),
					sessionId,
					externalSessionId: bound?.externalSessionId ?? null,
				},
				createIfMissing: true,
			});
			if (!alreadyOpen) {
				store.set(dispatchBottomPanelAtomFamily(scopeKey), { type: "set-filled", filled: true });
			}
		}
		return true;
	} catch (error) {
		if (text.length > 0) input.onRestorePrompt?.(text);
		const reason = input.isolated ? readExternalWorkingCopyUnavailable(error) : null;
		showToast({
			variant: "error",
			message: input.isolated
				? reason
					? i18n.t(workingCopyUnavailableKey[reason])
					: i18n.t("chat:externalInvocation.workingCopy.openFailed", { message: ipcErrorReason(error) })
				: i18n.t("chat:externalInvocation.startFailed", { agent: input.agentLabel }),
		});
		return false;
	}
}
