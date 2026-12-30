/**
 * 插件四类调用（工具、hook、continuation、system prompt）的夹具：请求、回包、各类调用在各种结局下的预期。
 *
 * 宿主与 Electron 边界的截断在 session-interactions.testing.ts；这里只描述插件调用本身。
 */
import type {
	AgentPluginContinuationInvocation,
	AgentPluginSystemPromptInvocation,
	AgentPluginToolInvocation,
} from "@vetta/coding-agent/plugin-runtime";
import type { PluginCodingAgentHookEvent } from "@vetta-org/plugin-sdk";
import { invokeDesktopPluginHook } from "../plugins/coding-agent-hook-invocation.js";
import type { DesktopPluginHookBinding } from "../plugins/coding-agent-hook-registry.js";
import { CWD, host, pluginRuntime, rejectionKey, SESSION_ID } from "./session-interactions.testing.js";

export const PLUGIN_CHANNEL = {
	hostReady: "vetta:plugins:agent-contribution-host-ready",
	toolRequest: "vetta:plugins:agent-tool-request",
	toolResponse: "vetta:plugins:agent-tool-response",
	hookRequest: "vetta:plugins:agent-hook-request",
	hookResponse: "vetta:plugins:agent-hook-response",
	continuationRequest: "vetta:plugins:continuation-request",
	continuationResponse: "vetta:plugins:continuation-response",
	systemPromptRequest: "vetta:plugins:system-prompt-request",
	systemPromptResponse: "vetta:plugins:system-prompt-response",
} as const;

export const RENDER_FRAME_GONE = "Render frame was disposed before WebFrameMain could be accessed";
export const LOADING = "Plugin host renderer is loading; retry the tool after it is ready";
export const PLUGIN_ID = "acme";
export const ACTIVATION_ID = "act-1";
export const MAIN_FRAME_NAVIGATION = { isMainFrame: true, isSameDocument: false };

export const agentSession = { id: SESSION_ID, cwd: CWD, scenario: "conversation" };
const context = {
	session: agentSession,
	model: { provider: "test", id: "test-model", api: "test", input: ["text"] },
	conversation: { messages: [], messageCount: 0 },
	runtime: { activeToolNames: [], availableToolNames: [], runIndex: 0 },
};
export const toolCall: AgentPluginToolInvocation = {
	...context,
	pluginId: PLUGIN_ID,
	toolId: "forecast",
	toolName: "acme_forecast",
	handlerId: "tool-handler",
	activationId: ACTIVATION_ID,
	input: { city: "Oslo" },
	trigger: { kind: "tool-call", timestamp: 1, toolCallId: "call-1" },
};
export const continuationCall: AgentPluginContinuationInvocation = {
	...context,
	pluginId: PLUGIN_ID,
	providerId: "follow-up",
	handlerId: "continuation-handler",
	activationId: ACTIVATION_ID,
	trigger: { kind: "continuation", timestamp: 1 },
};
export const systemPromptCall: AgentPluginSystemPromptInvocation = {
	...context,
	pluginId: PLUGIN_ID,
	providerId: "units",
	handlerId: "system-prompt-handler",
	activationId: ACTIVATION_ID,
	trigger: { kind: "agent-run", timestamp: 1 },
};
export const hookBinding: DesktopPluginHookBinding = {
	pluginId: PLUGIN_ID,
	id: "audit",
	eventName: "UserPromptSubmit",
	handlerId: "hook-handler",
	activationId: ACTIVATION_ID,
	scope_use: [],
	order: 0,
};
export const hookEvent: PluginCodingAgentHookEvent = {
	eventName: "UserPromptSubmit",
	sessionId: SESSION_ID,
	cwd: CWD,
	model: "test-model",
	permissionMode: "default",
	turnId: "turn-1",
	prompt: "What is the weather?",
};

export const unitsBlock = { type: "addBlock", block: { id: "plugin.acme.units", content: "Use metric units." } };
export const normalizedUnitsBlock = {
	type: "addBlock",
	block: {
		id: "plugin.acme.units",
		content: "Use metric units.",
		type: "plugin",
		source: { kind: "plugin", pluginId: PLUGIN_ID },
		priority: 850,
		enabled: true,
	},
};
export const toolToggle = { type: "setToolEnabled", toolName: "write", enabled: false };
export const continuationRequest = { type: "requestContinuation", result: { text: "Keep going" } };
export const noContinuation = { value: null, effects: [] };

export type Outcome = { readonly resolved: unknown } | { readonly rejected: string };
export const PENDING = "pending";

/** 立刻挂上结局处理：插件调用可能在用例看结局之前就 reject。 */
export function track(promise: Promise<unknown>): Promise<Outcome> {
	return promise.then(
		(resolved) => ({ resolved }),
		(error: unknown) => ({ rejected: error instanceof Error ? error.message : String(error) }),
	);
}

export function tick(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

/** 已排队的回调跑完后还没结算，就是 PENDING。 */
export async function soon(outcome: Promise<Outcome>): Promise<Outcome | typeof PENDING> {
	return await Promise.race([outcome, tick().then((): typeof PENDING => PENDING)]);
}

export function requestsOn(channel: string): unknown[] {
	return host.log.filter(([sent]) => sent === channel).map(([, payload]) => payload);
}

export function lastRequestId(channel: string): string {
	const payload = requestsOn(channel).at(-1);
	if (typeof payload !== "object" || payload === null || !("requestId" in payload)) {
		throw new Error(`no request on ${channel}`);
	}
	return String(payload.requestId);
}

export interface PluginCallKind {
	readonly name: string;
	readonly requestChannel: string;
	readonly responseChannel: string;
	readonly rejection: string;
	call(signal?: AbortSignal): Promise<unknown>;
	/** 发给渲染端的请求体，不含 requestId。 */
	readonly sent: object;
	readonly answer: unknown;
	readonly answered: Outcome;
	/** 回包 `{ error: null }` 时的错误信息。 */
	readonly failed: string;
	readonly aborted: Outcome;
	readonly destroyed: Outcome;
	readonly navigated: Outcome | typeof PENDING;
	readonly loadingTimedOut: Outcome | "sent";
	readonly renderGone: Outcome;
	readonly tornDown: Outcome | typeof PENDING;
	readonly afterTeardown: Outcome;
}

export const kinds: readonly PluginCallKind[] = [
	{
		name: "工具",
		requestChannel: PLUGIN_CHANNEL.toolRequest,
		responseChannel: PLUGIN_CHANNEL.toolResponse,
		rejection: rejectionKey("tool", PLUGIN_ID, toolCall.handlerId, ACTIVATION_ID),
		call: (signal) => pluginRuntime.invokeTool(toolCall, signal),
		sent: toolCall,
		answer: { value: { forecast: "sunny" }, effects: [unitsBlock] },
		answered: { resolved: { value: { forecast: "sunny" }, effects: [normalizedUnitsBlock] } },
		failed: "Plugin tool failed",
		aborted: { rejected: "This operation was aborted" },
		destroyed: { rejected: "Plugin host renderer is unavailable" },
		navigated: { rejected: LOADING },
		loadingTimedOut: { rejected: LOADING },
		renderGone: { rejected: "Plugin host renderer is unavailable" },
		tornDown: { rejected: "Plugin host renderer was disposed" },
		afterTeardown: { rejected: "Desktop Plugin tool host is unavailable" },
	},
	{
		name: "hook",
		requestChannel: PLUGIN_CHANNEL.hookRequest,
		responseChannel: PLUGIN_CHANNEL.hookResponse,
		rejection: rejectionKey("hook", PLUGIN_ID, hookBinding.handlerId, ACTIVATION_ID),
		call: (signal) => invokeDesktopPluginHook(hookBinding, agentSession, hookEvent, signal),
		sent: {
			pluginId: PLUGIN_ID,
			hookId: hookBinding.id,
			handlerId: hookBinding.handlerId,
			activationId: ACTIVATION_ID,
			session: agentSession,
			event: hookEvent,
		},
		answer: { value: { action: "continue" } },
		answered: { resolved: { action: "continue" } },
		failed: "Plugin hook failed",
		aborted: { rejected: "Plugin hook invocation was aborted" },
		destroyed: { rejected: "Plugin hook renderer is unavailable" },
		navigated: PENDING,
		loadingTimedOut: "sent",
		renderGone: { rejected: "Plugin host renderer is unavailable" },
		tornDown: { rejected: "Plugin host renderer disposed" },
		afterTeardown: { rejected: "Desktop Plugin Hook renderer bridge is unavailable" },
	},
	{
		name: "continuation",
		requestChannel: PLUGIN_CHANNEL.continuationRequest,
		responseChannel: PLUGIN_CHANNEL.continuationResponse,
		rejection: rejectionKey("continuation", PLUGIN_ID, continuationCall.handlerId, ACTIVATION_ID),
		call: (signal) => pluginRuntime.invokeContinuation(continuationCall, signal),
		sent: continuationCall,
		answer: { value: { text: "Summarize the diff", idempotencyKey: "diff-1" }, effects: [unitsBlock] },
		answered: {
			resolved: {
				value: { text: "Summarize the diff", idempotencyKey: "diff-1" },
				effects: [normalizedUnitsBlock],
			},
		},
		failed: "Plugin continuation failed",
		aborted: { resolved: noContinuation },
		destroyed: { resolved: noContinuation },
		navigated: PENDING,
		loadingTimedOut: "sent",
		renderGone: { resolved: noContinuation },
		tornDown: { resolved: noContinuation },
		afterTeardown: { resolved: noContinuation },
	},
	{
		name: "system prompt",
		requestChannel: PLUGIN_CHANNEL.systemPromptRequest,
		responseChannel: PLUGIN_CHANNEL.systemPromptResponse,
		rejection: rejectionKey("system-prompt", PLUGIN_ID, systemPromptCall.handlerId, ACTIVATION_ID),
		call: (signal) => pluginRuntime.invokeSystemPrompt(systemPromptCall, signal),
		sent: systemPromptCall,
		answer: { value: [unitsBlock] },
		answered: { resolved: [normalizedUnitsBlock] },
		failed: "Plugin system prompt failed",
		aborted: { rejected: "Plugin system prompt invocation was aborted" },
		destroyed: { resolved: [] },
		navigated: PENDING,
		loadingTimedOut: "sent",
		renderGone: { rejected: "Plugin host renderer disposed" },
		// 拆除不结算进行中的 system prompt 调用：它只等调用方自己的中断。
		tornDown: PENDING,
		afterTeardown: { resolved: [] },
	},
];

export const [toolKind, hookKind, continuationKind, systemPromptKind] = kinds as [
	PluginCallKind,
	PluginCallKind,
	PluginCallKind,
	PluginCallKind,
];
