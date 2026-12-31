import { activeSessionAtom, externalInvocationProgramStatusByInvocationAtom } from "@shared/store/atoms";
import { useAtomValue, useSetAtom } from "jotai";
import { useTranslation } from "react-i18next";
import { externalAgentLabel } from "../components/external-invocation/external-agent-label";
import { ExternalWorkingCopyReview } from "../components/external-invocation/ExternalWorkingCopyReview";
import { openExternalInvocationTabAtom } from "../components/external-invocation/open-external-invocation-tab";
import { ExternalInvocationHistoryCard } from "../components/message-list/ExternalInvocationHistoryCard";
import { useEventMessage } from "../conversation-view/event-message";

/** Live session's external-agent record, with a button that reopens its terminal. */
export function SessionExternalInvocationEvent() {
	const event = useEventMessage("SessionExternalInvocationEvent");
	const { t } = useTranslation("chat");
	const session = useAtomValue(activeSessionAtom);
	const programStatusesByInvocation = useAtomValue(externalInvocationProgramStatusByInvocationAtom);
	const openTab = useSetAtom(openExternalInvocationTabAtom);
	if (event.kind !== "external_invocation") return null;
	const agent = externalAgentLabel(event.agentId, t) || event.agentId;
	const programStatus = programStatusesByInvocation.get(event.invocationId);
	const copies = window.vetta?.externalInvocations;
	return (
		<ExternalInvocationHistoryCard
			event={event}
			review={
				event.workingCopyId && copies ? (
					<ExternalWorkingCopyReview
						client={copies}
						invocationId={event.invocationId}
						agentLabel={agent}
						working={programStatus?.state === "working"}
						refreshKey={`${event.status}:${programStatus?.state ?? ""}`}
					/>
				) : undefined
			}
			onViewInTerminal={
				session
					? () =>
							openTab({
								scopeKey: session.sessionPath,
								invocationId: event.invocationId,
								status: event.status === "running" || event.status === "queued" ? "running" : "finished",
								cwd: session.cwd,
								sessionId: session.runtimeId,
								agentLabel: agent,
								agentId: event.agentId,
							})
					: undefined
			}
		/>
	);
}
