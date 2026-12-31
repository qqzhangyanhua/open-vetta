import { useActiveSessionRuntimeIds } from "@shared/workspace/active-session-runtime";
import { createActivityWorkspace } from "@shared/workspace/activity-workspace";
import { type JSX, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSessionHistoryViewer } from "../../hooks/useSessionHistoryViewer";
import { TranscriptConversation } from "../TranscriptConversation";
import {
	type ExternalInvocationTranscriptClient,
	useExternalInvocationTranscript,
} from "./external-invocation-transcript";

/** 终端标签页的对话视图（ADR-0201）：只读跟随这次调用对方自己的会话文件，找不到时说明原因。 */
export function ExternalInvocationConversation({
	client,
	sessionId,
	invocationId,
	agentLabel,
	cwd,
}: {
	readonly client: ExternalInvocationTranscriptClient;
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentLabel: string;
	/** 对话里打开文件时用的工作区目录。 */
	readonly cwd: string | null;
}): JSX.Element {
	const { t } = useTranslation("chat");
	const lookup = useExternalInvocationTranscript(client, sessionId, invocationId);
	switch (lookup.state) {
		case "found":
			return <FollowedTranscript path={lookup.path} cwd={cwd} />;
		case "loading":
			return <Notice text={t("externalInvocation.conversation.loading", { agent: agentLabel })} />;
		case "waiting":
			return <Notice text={t("externalInvocation.conversation.waiting", { agent: agentLabel })} />;
		case "unavailable":
			return <Notice text={t("externalInvocation.conversation.unavailable", { agent: agentLabel })} />;
		case "failed":
			return <Notice text={t("externalInvocation.conversation.failed", { message: lookup.message })} />;
	}
}

function FollowedTranscript({ path, cwd }: { readonly path: string; readonly cwd: string | null }): JSX.Element {
	const { t } = useTranslation("chat");
	const { messages, error } = useSessionHistoryViewer(path);
	const runtimeIds = useActiveSessionRuntimeIds();
	const workspace = useMemo(() => createActivityWorkspace(cwd ?? path, cwd, runtimeIds), [cwd, path, runtimeIds]);
	if (error) return <Notice text={t("externalInvocation.conversation.failed", { message: error })} />;
	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
			<TranscriptConversation feedKey={path} messages={messages} workspace={workspace} />
		</div>
	);
}

function Notice({ text }: { readonly text: string }): JSX.Element {
	return (
		<div className="flex min-h-0 flex-1 items-center justify-center px-4 text-center text-[12px] text-muted-foreground">
			{text}
		</div>
	);
}
