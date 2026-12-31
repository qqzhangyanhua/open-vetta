import type { ConversationAgentMessageViewModel } from "@shared/conversation";
import type { ChatErrorDetails, ContentBlock, ToolCallBlock } from "@shared/store/atoms";
import { classifyChatError } from "./classifyChatError";
import { nextId } from "./streaming-state";

/**
 * Convert a stored assistant message's content array into ContentBlock[].
 * Used for history loading only — tool_call blocks get status "success"
 * because history messages are already complete.
 */
/**
 * Block ids follow the live stream contract `<messageId>:<type>:<index in message>`,
 * so the same message projected from history and from events keeps its DOM rows.
 */
function historyBlockId(owner: HistoryBlockOwner, type: string, offset: number): string {
	return `${owner.id}:${type}:${owner.startIndex + offset}`;
}

interface HistoryBlockOwner {
	readonly id: string;
	readonly startIndex: number;
}

export function messageToBlocks(
	content: unknown,
	toolStatus: ToolCallBlock["status"] = "success",
	owner?: HistoryBlockOwner,
): ContentBlock[] {
	const blockId = (type: string, offset: number) => (owner ? historyBlockId(owner, type, offset) : nextId("blk"));
	if (typeof content === "string") {
		return content ? [{ type: "text", id: blockId("text", 0), text: content }] : [];
	}
	if (!Array.isArray(content)) return [];
	const blocks: ContentBlock[] = [];
	for (const part of content as Array<Record<string, unknown>>) {
		if (part.type === "text" && typeof part.text === "string") {
			blocks.push({ type: "text", id: blockId("text", blocks.length), text: part.text });
		} else if (part.type === "thinking" && typeof part.thinking === "string") {
			blocks.push({ type: "thinking", id: blockId("thinking", blocks.length), text: part.thinking });
		} else if (part.type === "toolCall" && typeof part.name === "string" && part.name !== "") {
			// Skip empty-name toolCall parts left behind by old provider parser bugs
			// (OpenAI-compat placeholder frames produced ghost {id:"", name:""} blocks
			// in some sessions). Showing them as unnamed tool blocks is meaningless
			// and confuses users.
			blocks.push({
				type: "tool_call",
				toolCallId: String(part.id ?? ""),
				toolName: String(part.name),
				args: (part.arguments as Record<string, unknown>) ?? {},
				status: toolStatus,
			});
		}
	}
	return blocks;
}

/**
 * 往历史回放的块列表里追加一条错误，连续同类的合并成一条并累加 repeated。
 *
 * 会话文件保留了自动重试期间每一次失败的 assistant message（见 coding-agent
 * retry-controller「keep in session for history」），直译就是重开会话后一次限流
 * 变成四五个一模一样的错误卡。live 链路那边由 runtime-core 的延迟发射解决，
 * 历史这条路只能在这里折叠。
 */
export function pushHistoryError(
	ownerId: string,
	blocks: ContentBlock[],
	errorMessage: string,
	turnId?: string,
	details?: ChatErrorDetails,
): void {
	if (turnId) {
		const existing = blocks.find((block) => block.type === "error" && block.turnId === turnId);
		if (existing?.type === "error") {
			existing.text = errorMessage;
			if (details) existing.details = { ...existing.details, ...details };
			existing.kind = classifyChatError(errorMessage, existing.details);
			return;
		}
		// The durable assistant error message is projected before turn.failed and
		// cannot carry turnId in the shared Message contract. Bind the following
		// durable turn failure to that immediately preceding error instead of
		// counting the same provider failure twice on session restore.
		const pending = blocks.at(-1);
		if (pending?.type === "error" && pending.turnId === undefined && pending.text === errorMessage) {
			pending.turnId = turnId;
			if (details) pending.details = { ...pending.details, ...details };
			pending.kind = classifyChatError(errorMessage, pending.details);
			return;
		}
	}
	const kind = classifyChatError(errorMessage, details);
	const last = blocks.at(-1);
	if (last?.type === "error" && last.kind === kind) {
		last.repeated = (last.repeated ?? 1) + 1;
		// 末次错误往往信息最全（例如带上了配额重置时间），以它为准。
		last.text = errorMessage;
		if (details) last.details = { ...last.details, ...details };
		return;
	}
	blocks.push({
		type: "error",
		id: `${ownerId}:error:${blocks.length}`,
		text: errorMessage,
		kind,
		...(turnId ? { turnId } : {}),
		...(details ? { details } : {}),
	});
}

interface DeferredHistoryError {
	readonly target: ConversationAgentMessageViewModel;
	readonly message: string;
	readonly details?: ChatErrorDetails;
}

/**
 * 历史里失败的 assistant 尝试先暂存：同一轮随后有正常结束的 assistant（自动重试成功、
 * 上下文溢出压缩后重试成功）就丢弃，与 live 链路 runtime-core 延迟发射的表现一致；
 * 到用户消息、持久化的 turn 失败或历史结尾仍未恢复，才落成错误卡。
 */
export function createDeferredHistoryErrors() {
	let pending: DeferredHistoryError[] = [];
	return {
		defer(error: DeferredHistoryError): void {
			pending.push(error);
		},
		recover(): void {
			pending = [];
		},
		pending(): readonly DeferredHistoryError[] {
			return pending;
		},
		flush(): void {
			for (const { target, message, details } of pending) {
				pushHistoryError(target.id, target.blocks!, message, undefined, details);
				if (!target.text) target.text = message;
			}
			pending = [];
		},
	};
}
