import type { AssistantSessionEvent, SessionEvent } from "@vetta/runtime-core";

type ToolCallDeltaEvent = Extract<AssistantSessionEvent, { type: "toolcall_delta" }>;
type TextDeltaEvent = Extract<AssistantSessionEvent, { type: "text_delta" }>;
type ThinkingDeltaEvent = Extract<AssistantSessionEvent, { type: "thinking_delta" }>;
type AssistantDeltaEvent = ToolCallDeltaEvent | TextDeltaEvent | ThinkingDeltaEvent;
type ToolUpdateEvent = Extract<Exclude<SessionEvent, { readonly channel: "assistant" }>, { type: "tool.update" }>;
type CoalescableEvent = AssistantDeltaEvent | ToolUpdateEvent;

export interface ToolCallDeltaCoalescer {
	push(event: SessionEvent): void;
	/** Drops a pending delta without sending it; the subscription is gone. */
	dispose(): void;
}

export interface ToolCallDeltaCoalescerOptions {
	readonly intervalMs?: number;
	/** Optional coalescing window for `text_delta` / `thinking_delta`; 0 disables text coalescing. */
	readonly textDeltaIntervalMs?: number;
	readonly setTimer?: (callback: () => void, ms: number) => unknown;
	readonly clearTimer?: (handle: unknown) => void;
}

/** Long enough to cut a large write's thousands of argument deltas to a few dozen sends. */
export const TOOL_CALL_DELTA_INTERVAL_MS = 50;

function isToolCallDelta(event: SessionEvent): event is ToolCallDeltaEvent {
	return event.channel === "assistant" && event.type === "toolcall_delta";
}

function isTextOrThinkingDelta(event: SessionEvent): event is TextDeltaEvent | ThinkingDeltaEvent {
	return event.channel === "assistant" && (event.type === "text_delta" || event.type === "thinking_delta");
}

function isToolUpdate(event: SessionEvent): event is ToolUpdateEvent {
	return event.channel !== "assistant" && event.type === "tool.update";
}

function sameAssistantBlock(a: AssistantDeltaEvent, b: AssistantDeltaEvent): boolean {
	return (
		a.type === b.type &&
		a.turnId === b.turnId &&
		a.modelCallIndex === b.modelCallIndex &&
		a.contentIndex === b.contentIndex
	);
}

/**
 * Each tool-call delta carries the arguments parsed so far and each `tool.update` carries
 * the latest partial output snapshot, so only the newest event of a burst matters to the
 * renderer. Sending every chunk causes quadratic structured-clone work on the main thread.
 * Bursts of one call (and optionally `text_delta`/`thinking_delta`) are held for at most
 * the configured interval; any other event flushes the held event first so ordering is unchanged.
 */
export function createToolCallDeltaCoalescer(
	send: (event: SessionEvent) => void,
	options: ToolCallDeltaCoalescerOptions = {},
): ToolCallDeltaCoalescer {
	const intervalMs = options.intervalMs ?? TOOL_CALL_DELTA_INTERVAL_MS;
	const textDeltaIntervalMs = options.textDeltaIntervalMs ?? 0;
	const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
	const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	let pending: CoalescableEvent | null = null;
	let timer: unknown = null;

	const cancelTimer = (): void => {
		if (timer === null) return;
		clearTimer(timer);
		timer = null;
	};

	const flush = (): void => {
		cancelTimer();
		const event = pending;
		pending = null;
		if (event) send(event);
	};

	return {
		push(event) {
			if (isToolCallDelta(event)) {
				if (pending && isToolCallDelta(pending) && sameAssistantBlock(pending, event)) {
					pending = { ...event, delta: `${pending.delta}${event.delta}` };
					return;
				}
				flush();
				pending = event;
				timer = setTimer(flush, intervalMs);
				return;
			}
			if (textDeltaIntervalMs > 0 && isTextOrThinkingDelta(event)) {
				if (pending && isTextOrThinkingDelta(pending) && sameAssistantBlock(pending, event)) {
					pending = { ...event, delta: `${pending.delta}${event.delta}` };
					return;
				}
				flush();
				pending = event;
				timer = setTimer(flush, textDeltaIntervalMs);
				return;
			}
			if (isToolUpdate(event)) {
				if (pending && isToolUpdate(pending) && pending.toolCallId === event.toolCallId) {
					pending = event;
					return;
				}
				flush();
				pending = event;
				timer = setTimer(flush, intervalMs);
				return;
			}
			flush();
			send(event);
		},
		dispose() {
			cancelTimer();
			pending = null;
		},
	};
}
