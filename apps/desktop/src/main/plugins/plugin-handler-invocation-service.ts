import type {
	AgentPluginContinuationResult,
	AgentPluginHandlerResult,
	AgentPluginRuntimeEffect,
	AgentPluginSystemPromptInvocation,
} from "@vetta/coding-agent/plugin-runtime";
import type { InstalledPlugin } from "../../preload/api-types/plugins.js";
import type { DesktopPluginAgentHandlerKind } from "./coding-agent-handler-registry.js";
import type { PluginAgentContributionService } from "./plugin-agent-contribution-service.js";
import {
	filterSystemPromptInvocationForPlugin,
	normalizeDynamicSystemPromptOperations,
} from "./system-prompt-operations.js";

/** 跑在宿主渲染端里的插件 handler。 */
export type PluginHandlerKind = DesktopPluginAgentHandlerKind | "hook";

/** 一次调用指向的 handler。 */
export interface PluginHandlerRef {
	readonly pluginId: string;
	readonly handlerId: string;
	readonly activationId?: string;
}

interface PluginHandlerInvocationLogger {
	debug(message: string, data?: Record<string, unknown>): void;
	warn(message: string, data?: Record<string, unknown>): void;
}

export interface PluginHandlerInvocationServiceDependencies {
	readonly contributions: Pick<
		PluginAgentContributionService,
		"readHandlerInvocationRejection" | "readHookInvocationRejection"
	>;
	listPlugins(): readonly InstalledPlugin[];
	readonly logger: PluginHandlerInvocationLogger;
}

/**
 * 调用宿主渲染端里的插件 handler 时的业务规则：调用前与回包后各查一次 handler 是否仍可调用，
 * 按插件权限过滤发出的请求、规范化回包里的 effects，回包带 error 时报错。
 *
 * 只认请求与回包，不碰 IPC；每个方法要么返回结果，要么抛出交给调用方的错误。
 */
export class PluginHandlerInvocationService {
	constructor(private readonly deps: PluginHandlerInvocationServiceDependencies) {}

	/** handler 已不能调用（被撤销、插件停用、激活已过期）时抛出拒绝原因。 */
	assertInvocable(kind: PluginHandlerKind, handler: PluginHandlerRef): void {
		const { pluginId, handlerId, activationId } = handler;
		const { contributions } = this.deps;
		const rejection =
			kind === "hook"
				? contributions.readHookInvocationRejection(pluginId, handlerId, activationId)
				: contributions.readHandlerInvocationRejection(kind, pluginId, handlerId, activationId);
		if (rejection) throw new Error(rejection);
	}

	readToolResponse(request: PluginHandlerRef, response: unknown): AgentPluginHandlerResult<unknown> {
		const failure = readFailure(response, "Plugin tool failed");
		if (failure) throw failure;
		this.assertInvocable("tool", request);
		const { value, effects } = readResponse(response);
		return { value, effects: this.normalizeEffects(request.pluginId, effects ?? []) };
	}

	readHookResponse(request: PluginHandlerRef, response: unknown): unknown {
		const failure = readFailure(response, "Plugin hook failed");
		if (failure) throw failure;
		this.assertInvocable("hook", request);
		return readResponse(response).value;
	}

	readContinuationResponse(
		request: PluginHandlerRef,
		response: unknown,
	): AgentPluginHandlerResult<AgentPluginContinuationResult | null> {
		const failure = readFailure(response, "Plugin continuation failed");
		if (failure) throw failure;
		this.assertInvocable("continuation", request);
		const { value, effects } = readResponse(response);
		const normalized = this.normalizeEffects(request.pluginId, effects ?? []);
		return { value: readContinuationValue(value), effects: normalized };
	}

	/** 发给渲染端之前：记下这次请求，按插件权限遮住它看不到的系统提示词；插件已不在目录时抛错。 */
	prepareSystemPromptRequest(
		request: AgentPluginSystemPromptInvocation,
		requestId: string,
	): AgentPluginSystemPromptInvocation {
		this.deps.logger.debug("[plugin-system-prompt] sending renderer request", {
			requestId,
			pluginId: request.pluginId,
			providerId: request.providerId,
			handlerId: request.handlerId,
			sessionId: request.session.id,
			runIndex: request.runtime.runIndex,
			messageCount: request.conversation.messageCount,
		});
		return filterSystemPromptInvocationForPlugin(this.findPlugin(request.pluginId), request);
	}

	readSystemPromptResponse(
		request: AgentPluginSystemPromptInvocation,
		requestId: string,
		response: unknown,
	): AgentPluginRuntimeEffect[] {
		const failure = readFailure(response, "Plugin system prompt failed");
		if (failure) {
			this.deps.logger.warn("[plugin-system-prompt] renderer handler failed", {
				requestId,
				pluginId: request.pluginId,
				providerId: request.providerId,
				error: failure.message,
			});
			throw failure;
		}
		this.assertInvocable("system-prompt", request);
		const operations = this.normalizeEffects(request.pluginId, readResponse(response).value);
		this.deps.logger.debug("[plugin-system-prompt] operations normalized", {
			requestId,
			pluginId: request.pluginId,
			providerId: request.providerId,
			operationTypes: operations.map((operation) => operation.type),
		});
		return operations;
	}

	private normalizeEffects(pluginId: string, effects: unknown): AgentPluginRuntimeEffect[] {
		return normalizeDynamicSystemPromptOperations(this.findPlugin(pluginId), effects);
	}

	private findPlugin(pluginId: string): InstalledPlugin {
		const plugin = this.deps.listPlugins().find((candidate) => candidate.id === pluginId);
		if (!plugin) throw new Error(`Plugin not found: ${pluginId}`);
		return plugin;
	}
}

/** 回包带 error 字段时的错误；error 为空时用缺省信息。 */
function readFailure(response: unknown, fallback: string): Error | undefined {
	if (typeof response !== "object" || response === null || !("error" in response)) return undefined;
	return new Error(String(response.error ?? fallback));
}

/** 回包里的结果与 effects；回包不是对象时当作空回包。 */
function readResponse(response: unknown): { readonly value?: unknown; readonly effects?: unknown } {
	if (typeof response !== "object" || response === null) return {};
	return {
		value: "value" in response ? response.value : undefined,
		effects: "effects" in response ? response.effects : undefined,
	};
}

function readContinuationValue(value: unknown): AgentPluginContinuationResult | null {
	if (value === null || value === undefined) return null;
	if (typeof value !== "object" || !("text" in value) || typeof value.text !== "string") {
		throw new Error("Plugin continuation returned an invalid result");
	}
	const idempotencyKey = "idempotencyKey" in value ? value.idempotencyKey : undefined;
	return { text: value.text, idempotencyKey: typeof idempotencyKey === "string" ? idempotencyKey : undefined };
}
