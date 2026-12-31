import type { ExternalWorkingCopyUiDetails } from "@shared/conversation/external-working-copy-details";
import { externalInvocationProgramStatusByInvocationAtom } from "@shared/store/atoms";
import { useAtomValue } from "jotai";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import { externalAgentLabel } from "./external-agent-label";
import { ExternalWorkingCopyReview } from "./ExternalWorkingCopyReview";

/** penguin 的委派在独立工作副本里跑过时，工具卡片上的审阅区（ADR-0200）。对方在终端里接着改时随它的状态刷新。 */
export function ExternalDelegationWorkingCopy({
	copy,
}: {
	readonly copy: ExternalWorkingCopyUiDetails;
}): JSX.Element | null {
	const { t } = useTranslation("chat");
	const programStatus = useAtomValue(externalInvocationProgramStatusByInvocationAtom).get(copy.invocationId);
	const client = window.vetta?.externalInvocations;
	if (!client) return null;
	return (
		<ExternalWorkingCopyReview
			client={client}
			invocationId={copy.invocationId}
			agentLabel={externalAgentLabel(copy.agentId, t) || copy.agentId}
			working={programStatus?.state === "working"}
			refreshKey={programStatus?.state ?? ""}
		/>
	);
}
