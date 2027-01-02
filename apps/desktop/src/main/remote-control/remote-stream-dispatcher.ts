import { type Api, getModelReasoningPreset, type Message, type Model } from "@vetta/ai";
import { type CodingAgentSwarmView, readCodingAgentSwarmViewObservation } from "@vetta/coding-agent/session-extensions";
import type { RemoteMessageEvent, RemoteModelOption, RemoteSessionState, RemoteToolEvent } from "@vetta/remote-control";
import type { SessionEvent, SessionStateSnapshot } from "@vetta/runtime-core";
import type { TrackedSession } from "./desktop-remote-mirror-types.js";
import { modelLabel, preview, safeErrorMessage, textOf } from "./remote-transcript.js";

export interface RemoteStreamDispatcherHost {
	readonly coalesceMs: number;
	readonly now: () => number;
	readonly getMessages: (sessionId: string) => Message[];
	readonly modelFor: (
		sessionId: string | undefined,
	) => Pick<RemoteSessionState, "model" | "modelKey" | "thinkingLevel">;
	readonly emitMessage: (key: string, payload: RemoteMessageEvent) => Promise<void>;
	readonly emitTool: (key: string, payload: RemoteToolEvent) => Promise<void>;
	readonly emitState: (key: string, payload: RemoteSessionState) => Promise<void>;
	readonly onSwarmView: (tracked: TrackedSession, view: CodingAgentSwarmView | null) => void;
	readonly onPathChanged: (tracked: TrackedSession, nextPath: string) => void;
	readonly onListRefreshNeeded: () => void;
}

/** 将运行时的会话流事件转为手机端协议帧，并负责文本/思考/工具增量的节流合帧。 */
export class RemoteStreamDispatcher {
	constructor(private readonly host: RemoteStreamDispatcherHost) {}

	handleEvent(tracked: TrackedSession, event: SessionEvent): void {
		const key = tracked.handle.key;
		if (event.channel === "assistant") {
			if (event.type === "text_delta") {
				this.bufferDelta(tracked, "assistant", event.delta);
				return;
			}
			if (event.type === "thinking_delta") {
				this.bufferDelta(tracked, "thinking", event.delta);
				return;
			}
			if (event.type === "toolcall_start" || event.type === "toolcall_delta" || event.type === "toolcall_end") {
				const call = event.partial.content[event.contentIndex];
				if (call?.type !== "toolCall") return;
				const toolEvent: RemoteToolEvent = {
					toolCallId: call.id,
					toolName: call.name,
					phase: "generating",
					...(event.type === "toolcall_start" ? {} : { args: preview(call.arguments) }),
				};
				if (event.type === "toolcall_delta") {
					this.bufferToolUpdate(tracked, toolEvent);
					return;
				}
				if (event.type === "toolcall_end") {
					tracked.pendingToolUpdates.delete(toolUpdateKey(call.id, "generating"));
				}
				this.flush(tracked);
				void this.host.emitTool(key, toolEvent);
				return;
			}
			if (event.type === "done" || event.type === "error") {
				const message = event.type === "done" ? event.message : event.error;
				const text = textOf(message.content);
				const missing =
					tracked.observedText && text.startsWith(tracked.observedText)
						? text.slice(tracked.observedText.length)
						: text;
				if (missing) this.bufferDelta(tracked, "assistant", missing);
				this.flush(tracked);
			}
			return;
		}
		switch (event.type) {
			case "tool.start":
				this.flush(tracked);
				void this.host.emitTool(key, {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					phase: "started",
					args: preview(event.args),
				});
				return;
			case "tool.update":
				this.bufferToolUpdate(tracked, {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					phase: "updated",
					result: preview(event.partialResult),
				});
				return;
			case "tool.phase":
				this.flush(tracked);
				void this.host.emitTool(key, {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					phase: "phase",
					label: event.label,
				});
				return;
			case "tool.end":
				tracked.pendingToolUpdates.delete(toolUpdateKey(event.toolCallId, "updated"));
				this.flush(tracked);
				void this.host.emitTool(key, {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					phase: event.isError ? "failed" : "completed",
					result: preview(event.result),
					durationMs: event.durationMs,
				});
				return;
			case "retry.start":
				void this.host.emitState(key, {
					status: "running",
					detail: event.maxAttempts < 0 ? `retry ${event.attempt}` : `retry ${event.attempt}/${event.maxAttempts}`,
				});
				return;
			case "retry.end":
			case "compaction.end":
				void this.host.emitState(key, { status: "running" });
				return;
			case "compaction.start":
				this.flush(tracked);
				void this.host.emitState(key, { status: "running", detail: "compacting" });
				return;
			case "usage.update":
				if (typeof event.contextPercent === "number") {
					void this.host.emitState(key, { status: "running", contextPercent: event.contextPercent });
				}
				return;
			case "error":
				this.flush(tracked);
				void this.host.emitState(key, {
					status: "error",
					error: { code: String(event.error.code ?? "turn_failed"), message: safeErrorMessage(event.error) },
				});
				return;
			case "session.lifecycle":
				this.handleLifecycle(tracked, event.phase);
				return;
			case "session.extension": {
				const swarm = readCodingAgentSwarmViewObservation(event);
				if (swarm !== undefined) this.host.onSwarmView(tracked, swarm);
				return;
			}
			case "session.path_changed":
				if (event.path && event.path !== tracked.handle.path) {
					this.host.onPathChanged(tracked, event.path);
				}
				return;
			default:
				return;
		}
	}

	/** A turn started on the desktop carries a user message the phone never saw; replay it from history. */
	emitDesktopUserMessage(tracked: TrackedSession): void {
		const messages = this.host.getMessages(tracked.sessionId);
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index];
			if (message?.role !== "user") continue;
			if (message.timestamp <= tracked.lastUserTimestamp) return;
			tracked.lastUserTimestamp = message.timestamp;
			const text = textOf(message.content);
			if (tracked.pendingUserText !== undefined && tracked.pendingUserText === text) {
				tracked.pendingUserText = undefined;
				return;
			}
			tracked.pendingUserText = undefined;
			void this.host.emitMessage(tracked.handle.key, { kind: "user", text, at: message.timestamp });
			return;
		}
	}

	flush(tracked: TrackedSession): void {
		if (tracked.flushTimer) {
			clearTimeout(tracked.flushTimer);
			tracked.flushTimer = undefined;
		}
		const key = tracked.handle.key;
		if (tracked.thinkingBuffer) {
			const text = tracked.thinkingBuffer;
			tracked.thinkingBuffer = "";
			void this.host.emitMessage(key, { kind: "thinking_delta", text });
		}
		if (tracked.assistantBuffer) {
			const text = tracked.assistantBuffer;
			tracked.assistantBuffer = "";
			void this.host.emitMessage(key, { kind: "assistant_delta", text });
		}
		if (tracked.pendingToolUpdates.size > 0) {
			const updates = [...tracked.pendingToolUpdates.values()];
			tracked.pendingToolUpdates.clear();
			for (const update of updates) {
				void this.host.emitTool(key, update);
			}
		}
	}

	private handleLifecycle(tracked: TrackedSession, phase: string): void {
		const key = tracked.handle.key;
		switch (phase) {
			case "agent_start": {
				tracked.observedText = "";
				this.emitDesktopUserMessage(tracked);
				void this.host.emitState(key, { status: "running", ...this.host.modelFor(tracked.sessionId) });
				return;
			}
			case "turn_start":
				tracked.observedText = "";
				return;
			case "turn_end":
				this.flush(tracked);
				return;
			case "agent_end": {
				this.flush(tracked);
				void this.host.emitMessage(key, { kind: "turn_end", at: this.host.now() });
				void this.host.emitState(key, { status: "completed" });
				this.host.onListRefreshNeeded();
				return;
			}
			case "aborted":
				this.flush(tracked);
				void this.host.emitMessage(key, { kind: "turn_end", at: this.host.now() });
				void this.host.emitState(key, { status: "aborted" });
				return;
			default:
				return;
		}
	}

	private bufferDelta(tracked: TrackedSession, channel: "assistant" | "thinking", delta: string): void {
		if (!delta) return;
		if (channel === "assistant") {
			tracked.assistantBuffer += delta;
			tracked.observedText += delta;
		} else tracked.thinkingBuffer += delta;
		if (tracked.flushTimer) return;
		// The first delta after a quiet spell goes out at once so the phone shows the reply
		// starting without delay; the rest of the window is batched.
		this.flush(tracked);
		this.holdFlushWindow(tracked);
	}

	private bufferToolUpdate(tracked: TrackedSession, event: RemoteToolEvent): void {
		tracked.pendingToolUpdates.set(toolUpdateKey(event.toolCallId, event.phase), event);
		if (tracked.flushTimer) return;
		this.flush(tracked);
		this.holdFlushWindow(tracked);
	}

	private holdFlushWindow(tracked: TrackedSession): void {
		tracked.flushTimer = setTimeout(() => {
			tracked.flushTimer = undefined;
			if (!tracked.assistantBuffer && !tracked.thinkingBuffer && tracked.pendingToolUpdates.size === 0) return;
			this.flush(tracked);
			this.holdFlushWindow(tracked);
		}, this.host.coalesceMs);
	}
}

export function buildRemoteModelOptions(models: readonly Model<Api>[]): RemoteModelOption[] {
	return models.map((model) => {
		const preset = getModelReasoningPreset(model);
		// Same menu as the desktop: "off" (or the model's own "none") comes first.
		const levels = preset
			? preset.levels.includes("none")
				? ["none", ...preset.levels.filter((level) => level !== "none" && level !== "off")]
				: ["off", ...preset.levels.filter((level) => level !== "off")]
			: [];
		return {
			key: `${model.provider}/${model.id}`,
			name: model.name || model.id,
			provider: model.provider,
			thinkingLevels: levels,
			defaultThinkingLevel: preset?.default,
			supportsImage: model.input.includes("image"),
		};
	});
}

export function toRemoteModelState(
	snapshot: SessionStateSnapshot | undefined,
): Pick<RemoteSessionState, "model" | "modelKey" | "thinkingLevel"> {
	if (!snapshot) return {};
	const model = snapshot.model;
	return {
		model: modelLabel(model),
		modelKey: model?.provider && model.id ? `${model.provider}/${model.id}` : undefined,
		thinkingLevel: snapshot.thinkingLevel,
	};
}

function toolUpdateKey(toolCallId: string, phase: RemoteToolEvent["phase"]): string {
	return `${toolCallId}\0${phase}`;
}
