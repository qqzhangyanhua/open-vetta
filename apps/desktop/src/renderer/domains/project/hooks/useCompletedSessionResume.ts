import { externalAgentLabel } from "@domains/conversation/components/external-invocation/external-agent-label";
import { launchExternalHistoryResumeTerminal } from "@domains/conversation/components/external-invocation/launch-history-resume-terminal";
import type { ExternalHistoryResume } from "@shared/store/external-history-resume";
import { rememberExternalRecipient } from "@shared/store/external-recipient";
import { showToast } from "@shared/store/toast-atoms";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { BUILTIN_AGENT_ID, type CompletedSessionAgent, completedSessionResume } from "../services/completed-sessions";

export interface CompletedSessionResumeActions {
	/** Agent 的显示名。 */
	readonly agentLabel: (agentId: string) => string;
	/**
	 * 交给它归属的 Agent 接着做（见 completedSessionResume）：外部工具记录在新会话的终端里续跑，
	 * 其余用 `open` 打开，交给过外部 Agent 的先把「发给」切过去。接不上的什么也不做。
	 * 打开的方式由调用方决定：会话总览与 ⌘T 同一套落点，侧栏走侧栏自己的选中。
	 */
	readonly resume: (entry: CompletedSessionAgent, open: () => void) => void;
}

/** 会话总览「已完成」与侧栏「已完成」折叠共用的「恢复」。 */
export function useCompletedSessionResume(): CompletedSessionResumeActions {
	const { t } = useTranslation("project");
	const { t: tChat } = useTranslation("chat");

	const agentLabel = useCallback(
		(agentId: string) =>
			agentId === BUILTIN_AGENT_ID ? tChat("externalInvocation.agent.penguin") : externalAgentLabel(agentId, tChat),
		[tChat],
	);
	const resume = useCallback(
		(entry: CompletedSessionAgent, open: () => void) => {
			const how = completedSessionResume(entry);
			if (!how) return;
			if (how.kind === "history") {
				const agent = agentLabel(entry.agentId);
				resumeInTerminal(how.record, agent, {
					directoryMissing: t("sessionOverview.completed.directoryMissing", { agent }),
					failed: tChat("externalInvocation.resume.terminalFailed", { agent }),
				});
				return;
			}
			// 「发给」跟着输入草稿走，已有会话的草稿 key 就是会话路径：打开后下一条消息交给这个 Agent。
			if (how.kind === "recipient") rememberExternalRecipient(entry.session.path, how.agentId);
			open();
		},
		[agentLabel, t, tChat],
	);
	return { agentLabel, resume };
}

/** 续跑要回到记录所在的目录：先确认目录还在，再新开会话在终端里续跑。 */
function resumeInTerminal(
	record: ExternalHistoryResume,
	agent: string,
	messages: { readonly directoryMissing: string; readonly failed: string },
): void {
	void Promise.resolve()
		.then(() => window.vetta.externalInvocations.recordedDirectoryExists(record.cwd))
		.then(
			(exists) => {
				if (exists) launchExternalHistoryResumeTerminal(record, agent);
				else showToast({ variant: "error", message: messages.directoryMissing });
			},
			() => showToast({ variant: "error", message: messages.failed }),
		);
}
