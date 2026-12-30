import { launchExternalAgentInNewSession } from "@shared/lib/launch-external-agent-session";
import { activeSessionAtom, getCachedExternalAgents, readCachedExternalAgents } from "@shared/store/atoms";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import { useAtomValue, useStore } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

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

export function useExternalAgentMenuItems(
	_explicitScopeKey?: string,
	enabled = true,
): readonly ExternalAgentMenuItem[] {
	const { t } = useTranslation("chat");
	const store = useStore();
	const session = useAtomValue(activeSessionAtom);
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
					if (startingAgentsRef.current.has(agent.id)) return;
					startingAgentsRef.current.add(agent.id);
					void launchExternalAgentInNewSession({
						sourceCwd: session.cwd,
						agentId: agent.id,
						agentLabel: label,
						store,
					}).finally(() => {
						startingAgentsRef.current.delete(agent.id);
					});
				},
			};
		});
	}, [agents, session, store, t]);
}
