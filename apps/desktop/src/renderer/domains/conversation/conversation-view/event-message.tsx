import type { ChatTimelineEventViewModel } from "@shared/store/chat-atoms";
import { createContext, type ReactNode, useContext } from "react";
import { ExternalInvocationHistoryCard } from "../components/message-list/ExternalInvocationHistoryCard";
import { CompactionBoundary, OmittedReasoningNote } from "../components/message-list/TimelineEventViews";
import { useMessageRow } from "./message-scope";

const EventContext = createContext<ChatTimelineEventViewModel | null>(null);

export function useEventMessage(part: string): ChatTimelineEventViewModel {
	const event = useContext(EventContext);
	if (!event) throw new Error(`${part} must be rendered inside <EventMessage.Root>`);
	return event;
}

/** A timeline event in the row of the enclosing `<Conversation.EventMessage>` template. */
function EventMessageRoot({ children }: { readonly children?: ReactNode }) {
	const { message } = useMessageRow("EventMessage.Root");
	if (message.kind !== "event") return null;
	return <EventContext.Provider value={message.event}>{children}</EventContext.Provider>;
}

/** The boundary where earlier history was compacted into a summary. */
function EventMessageCompaction() {
	return useEventMessage("EventMessage.Compaction").kind === "compaction" ? <CompactionBoundary /> : null;
}

/** Reasoning turns omitted from an external transcript. */
function EventMessageOmittedReasoning() {
	const event = useEventMessage("EventMessage.OmittedReasoning");
	return event.kind === "omitted_reasoning" ? <OmittedReasoningNote count={event.count} /> : null;
}

/** A recorded call to an external agent. The live session supplies the terminal action. */
function EventMessageExternalInvocation() {
	const event = useEventMessage("EventMessage.ExternalInvocation");
	return event.kind === "external_invocation" ? <ExternalInvocationHistoryCard event={event} /> : null;
}

/** Every event kind with its standard presentation. */
function EventMessageBody() {
	return (
		<>
			<EventMessageCompaction />
			<EventMessageOmittedReasoning />
			<EventMessageExternalInvocation />
		</>
	);
}

/** Parts for `<Conversation.EventMessage>` templates (ADR-0147); each renders only its own kind. */
export const EventMessage = {
	Root: EventMessageRoot,
	Compaction: EventMessageCompaction,
	OmittedReasoning: EventMessageOmittedReasoning,
	ExternalInvocation: EventMessageExternalInvocation,
	Body: EventMessageBody,
} as const;
