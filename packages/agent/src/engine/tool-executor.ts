import { Value } from "@sinclair/typebox/value";
import type { Message, ToolCall, ToolResultMessage } from "@vetta/ai";
import { AgentToolExecutionError, ToolCallSupersededError } from "../tool-execution-error.js";
import { TRUNCATED_TOOL_CALL_ERROR_CODE, truncatedToolCallMessage } from "./truncated-tool-calls.js";
import type {
	AgentExecutionEvent,
	AgentInputCollector,
	AgentToolPhase,
	AgentToolPolicy,
	RuntimeToolDefinition,
	RuntimeToolResult,
} from "./types.js";

interface ExecuteToolCallsRequest {
	readonly calls: readonly ToolCall[];
	readonly tools: readonly RuntimeToolDefinition[];
	readonly messages: readonly Message[];
	readonly modelCallIndex: number;
	readonly signal: AbortSignal;
	readonly policy: AgentToolPolicy;
	readonly emit: (event: AgentExecutionEvent) => void;
	readonly takeSteeringMessages?: AgentInputCollector;
	readonly hasPendingSteering?: () => boolean;
	readonly truncatedCallId?: string;
}

export interface ToolExecutionBatchResult {
	readonly results: readonly ToolResultMessage[];
	readonly steeringMessages?: readonly Message[];
}

const MAX_CONCURRENT_READONLY_TOOLS = 6;

function isReadonlyParallelCall(call: ToolCall, request: ExecuteToolCallsRequest): boolean {
	if (call.id === request.truncatedCallId) return false;
	const tool = request.tools.find((candidate) => candidate.name === call.name);
	return tool?.concurrency === "readonly-parallel";
}

function collectReadonlyParallelBatch(request: ExecuteToolCallsRequest, startIndex: number): ToolCall[] {
	const batch: ToolCall[] = [];
	const end = Math.min(request.calls.length, startIndex + MAX_CONCURRENT_READONLY_TOOLS);
	for (let cursor = startIndex; cursor < end; cursor += 1) {
		const call = request.calls[cursor];
		if (!call || !isReadonlyParallelCall(call, request)) break;
		batch.push(call);
	}
	return batch;
}

/**
 * 默认逐个串行执行：每个有副作用的工具启动前都让位给用户插话（steering），跳过尚未启动的调用
 * （openvetta/open-vetta#115）。显式声明 `concurrency: "readonly-parallel"` 的纯只读工具在连续窗口内
 * 并发执行（按原始调用顺序归位结果），窗口边界与任何串行工具之前仍保持完整的 steering 栅栏。
 */
export async function executeRuntimeToolCalls(request: ExecuteToolCallsRequest): Promise<ToolExecutionBatchResult> {
	const results: ToolResultMessage[] = [];
	// 多走一步：最后一个工具（或批次）结束后还要收一次 steering。
	for (let index = 0; index <= request.calls.length; ) {
		// 先确认未取消再收插话：取走后随回合中止会丢掉用户的消息。
		request.signal.throwIfAborted();
		const steeringMessages = await request.takeSteeringMessages?.({
			modelCallIndex: request.modelCallIndex + 1,
			messages: [...request.messages, ...results],
			signal: request.signal,
		});
		if (steeringMessages && steeringMessages.length > 0) {
			for (const skippedCall of request.calls.slice(index)) {
				results.push(skipToolCall(skippedCall, request.emit));
			}
			return { results, steeringMessages };
		}
		const call = request.calls[index];
		if (!call) break;

		if (isReadonlyParallelCall(call, request)) {
			const batch = collectReadonlyParallelBatch(request, index);
			const batchResults =
				batch.length === 1
					? [await executeOne(batch[0]!, request)]
					: await Promise.all(batch.map((item) => executeOne(item, request)));
			results.push(...batchResults);
			index += batch.length;
			continue;
		}

		results.push(
			call.id === request.truncatedCallId
				? rejectTruncatedCall(call, request.emit)
				: await executeOne(call, request),
		);
		index += 1;
	}
	return { results };
}

async function executeOne(call: ToolCall, request: ExecuteToolCallsRequest): Promise<ToolResultMessage> {
	const startedAt = Date.now();
	const phases: AgentToolPhase[] = [];
	const tool = request.tools.find((candidate) => candidate.name === call.name);
	let result: ToolResultMessage;

	if (!tool) {
		const message = `Tool ${call.name} not found`;
		request.emit({ type: "tool_validation", call, valid: false, error: message });
		request.emit({ type: "tool_execution_start", call, startedAt });
		result = toolError(call, message, "AGENT_TOOL_NOT_FOUND");
	} else {
		const validation = validateToolInput(tool, call);
		if (!validation.valid) {
			request.emit({ type: "tool_validation", call, valid: false, error: validation.error });
			request.emit({ type: "tool_execution_start", call, startedAt });
			result = toolError(call, validation.error, "AGENT_TOOL_INPUT_INVALID");
		} else {
			request.emit({ type: "tool_validation", call, valid: true });
			request.emit({ type: "tool_execution_start", call, startedAt });
			result = await executeValidatedTool(call, tool, validation.input, request, startedAt, phases);
		}
	}

	request.emit({
		type: "tool_execution_finish",
		call,
		result,
		startedAt,
		durationMs: Date.now() - startedAt,
		phases: [...phases],
	});
	return result;
}

async function executeValidatedTool(
	call: ToolCall,
	tool: RuntimeToolDefinition,
	input: unknown,
	request: ExecuteToolCallsRequest,
	startedAt: number,
	phases: AgentToolPhase[],
): Promise<ToolResultMessage> {
	const throwIfSuperseded = (): void => {
		if (request.hasPendingSteering?.()) throw new ToolCallSupersededError();
	};
	try {
		await request.policy.authorize({
			call,
			tool,
			modelCallIndex: request.modelCallIndex,
			messages: request.messages,
			signal: request.signal,
		});
		throwIfSuperseded();
		const executed = await tool.execute(input, {
			toolCallId: call.id,
			messages: request.messages,
			signal: request.signal,
			onUpdate: (update: RuntimeToolResult) => request.emit({ type: "tool_execution_update", call, update }),
			reportPhase: (label) => {
				const phase = { label, atMs: Date.now() - startedAt };
				phases.push(phase);
				request.emit({ type: "tool_execution_phase", call, phase });
			},
			throwIfSuperseded,
		});
		return {
			role: "toolResult",
			toolCallId: call.id,
			toolName: call.name,
			content: [...executed.content],
			details: executed.details,
			isError: executed.isError === true,
			timestamp: Date.now(),
		};
	} catch (error) {
		request.signal.throwIfAborted();
		if (error instanceof ToolCallSupersededError) return skippedResult(call);
		return toolError(
			call,
			error instanceof Error ? error.message : "Tool execution failed",
			"AGENT_TOOL_EXECUTION_FAILED",
			error instanceof AgentToolExecutionError ? error.details : undefined,
		);
	}
}

function validateToolInput(
	tool: RuntimeToolDefinition,
	call: ToolCall,
): { readonly valid: true; readonly input: unknown } | { readonly valid: false; readonly error: string } {
	try {
		if (tool.validateInput) return { valid: true, input: tool.validateInput(call.arguments) };
		const errors = [...Value.Errors(tool.inputSchema, call.arguments)];
		if (errors.length > 0) {
			return {
				valid: false,
				error: errors.map((error) => `${error.path || "/"}: ${error.message}`).join("; "),
			};
		}
		return { valid: true, input: Value.Decode(tool.inputSchema, call.arguments) };
	} catch (error) {
		return { valid: false, error: error instanceof Error ? error.message : "Tool input validation failed" };
	}
}

function rejectTruncatedCall(call: ToolCall, emit: (event: AgentExecutionEvent) => void): ToolResultMessage {
	const startedAt = Date.now();
	const message = truncatedToolCallMessage(call);
	emit({ type: "tool_validation", call, valid: false, error: message });
	emit({ type: "tool_execution_start", call, startedAt });
	const result = toolError(call, message, TRUNCATED_TOOL_CALL_ERROR_CODE);
	emit({ type: "tool_execution_finish", call, result, startedAt, durationMs: 0, phases: [] });
	return result;
}

function skipToolCall(call: ToolCall, emit: (event: AgentExecutionEvent) => void): ToolResultMessage {
	const startedAt = Date.now();
	const result = skippedResult(call);
	emit({ type: "tool_execution_start", call, startedAt });
	emit({ type: "tool_execution_finish", call, result, startedAt, durationMs: 0, phases: [] });
	return result;
}

function skippedResult(call: ToolCall): ToolResultMessage {
	return toolError(call, new ToolCallSupersededError().message, "AGENT_TOOL_SKIPPED", {});
}

function toolError(call: ToolCall, message: string, code: string, details?: unknown): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: call.id,
		toolName: call.name,
		content: [{ type: "text", text: message }],
		details: details ?? { code },
		isError: true,
		timestamp: Date.now(),
	};
}
