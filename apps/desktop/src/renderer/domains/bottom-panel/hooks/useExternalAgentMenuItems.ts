import {
	activeSessionAtom,
	conversationBucketCwd,
	defaultConversationCwdAtom,
	dispatchBottomPanelAtomFamily,
	estimateExternalTerminalSize,
	formatExternalProjectLabel,
	getCachedExternalAgents,
	readCachedExternalAgents,
	sessionsMapAtom,
	showToast,
	upsertLocalSession,
} from "@shared/store/atoms";
import { rememberExternalRecipient } from "@shared/store/external-recipient";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { getDefaultStore, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useBottomPanelScopeKey } from "../registry/instance-context";

const AGENT_LABEL_KEY = {
	grok: "externalInvocation.agent.grok",
	omp: "externalInvocation.agent.omp",
	"cursor-agent": "externalInvocation.agent.cursorAgent",
	"claude-code": "externalInvocation.agent.claudeCode",
	agy: "externalInvocation.agent.agy",
	codex: "externalInvocation.agent.codex",
	pi: "externalInvocation.agent.pi",
	droid: "externalInvocation.agent.droid",
	opencode: "externalInvocation.agent.opencode",
} as const;

function agentMenuLabel(
	id: string,
	fallback: string,
	t: (key: (typeof AGENT_LABEL_KEY)[keyof typeof AGENT_LABEL_KEY]) => string,
): string {
	if (Object.hasOwn(AGENT_LABEL_KEY, id)) return t(AGENT_LABEL_KEY[id as keyof typeof AGENT_LABEL_KEY]) || fallback;
	return fallback;
}

export interface ExternalAgentMenuItem {
	readonly id: string;
	readonly agentId: string;
	readonly label: string;
	readonly disabled: boolean;
	readonly disabledReason?: string;
	pick(): void;
}

export function useExternalAgentMenuItems(explicitScopeKey?: string, enabled = true): readonly ExternalAgentMenuItem[] {
	const { t } = useTranslation("chat");
	const session = useAtomValue(activeSessionAtom);
	const defaultConversationCwd = useAtomValue(defaultConversationCwdAtom);
	const panelScopeKey = useBottomPanelScopeKey();
	const scopeKey =
		explicitScopeKey ??
		(panelScopeKey === "bottom-panel:unbound" ? (session?.sessionPath ?? panelScopeKey) : panelScopeKey);
	const dispatch = useSetAtom(dispatchBottomPanelAtomFamily(scopeKey));
	const api = window.vetta?.externalInvocations;
	const [agents, setAgents] = useState<readonly { id: string; label: string }[]>(() =>
		enabled ? (getCachedExternalAgents(api) ?? []) : [],
	);
	const startingAgentsRef = useRef<Set<string>>(new Set());

	useEffect(() => {
		if (!enabled || !api) return;
		const cached = getCachedExternalAgents(api);
		if (cached) {
			setAgents(cached);
			return;
		}
		let cancelled = false;
		void readCachedExternalAgents(api)
			.then((listed) => {
				if (!cancelled) setAgents(listed);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [api, enabled]);

	return useMemo(() => {
		const remote = Boolean(session?.cwd && isSshProjectUri(session.cwd));
		const remoteReason = t("externalInvocation.remoteUnsupported");
		const noSession = !session;
		return agents.map((agent) => {
			const disabled = remote || noSession;
			const label = agentMenuLabel(agent.id, agent.label, t);
			return {
				id: `external-agent:${agent.id}`,
				agentId: agent.id,
				label,
				disabled,
				disabledReason: remote ? remoteReason : undefined,
				pick() {
					if (disabled || !session) return;
					const client = window.vetta?.externalInvocations;
					if (!client || startingAgentsRef.current.has(agent.id)) return;
					startingAgentsRef.current.add(agent.id);
					if (session.sessionPath) {
						const bucketCwd = conversationBucketCwd(session.cwd, defaultConversationCwd);
						getDefaultStore().set(sessionsMapAtom, (prev) =>
							upsertLocalSession(prev, bucketCwd, {
								id: session.runtimeId,
								path: session.sessionPath,
								cwd: session.cwd,
								firstMessage: label,
								modifiedAt: Date.now(),
							}),
						);
					}
					const size = estimateExternalTerminalSize();
					void client
						.start({
							sessionId: session.runtimeId,
							cwd: session.cwd,
							prompt: "",
							agentId: agent.id,
							newSession: true,
							...(size ? { cols: size.cols, rows: size.rows } : {}),
						})
						.then(({ invocationId }) => {
							rememberExternalRecipient(scopeKey, agent.id);
							dispatch({
								type: "open-external-invocation",
								tabId: invocationId,
								newLeafId: `leaf-${invocationId}`,
								payload: {
									invocationId,
									status: "running",
									agentId: agent.id,
									agentLabel: label,
									projectLabel: formatExternalProjectLabel(session.cwd, defaultConversationCwd),
									sessionId: session.runtimeId,
								},
							});
						})
						.catch(() => {
							showToast({
								variant: "error",
								message: t("externalInvocation.startFailed", { agent: label }),
							});
						})
						.finally(() => {
							startingAgentsRef.current.delete(agent.id);
						});
				},
			};
		});
	}, [agents, defaultConversationCwd, dispatch, scopeKey, session, t]);
}
