import { randomUUID } from "node:crypto";
import type {
	AgentPluginContinuationInvocation,
	AgentPluginSystemPromptInvocation,
	AgentPluginToolInvocation,
} from "@vetta/coding-agent/plugin-runtime";
import { ipcMain, type WebContents } from "electron";
import { RendererCalls } from "../conversations/renderer-calls.js";
import { getAppLogger } from "../logger.js";
import { setDesktopPluginHookInvoker } from "../plugins/coding-agent-hook-invocation.js";
import { listPlugins, pluginAgentContributionService } from "../plugins/plugin-catalog.js";
import { PluginHandlerInvocationService } from "../plugins/plugin-handler-invocation-service.js";
import { getDesktopCodingAgentPluginRuntimeSource } from "../plugins/plugin-runtime-service.js";
import { PluginToolRendererHostLifecycle } from "../plugins/plugin-tool-renderer-host-lifecycle.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { assertNonEmptyString } from "./session-guards.js";

const pluginLog = getAppLogger("plugin");

export interface SessionPluginCallsIpcContext {
	readonly webContents: WebContents;
}

/** 本窗口作为插件宿主：主进程经它调用渲染端的插件工具、hook、continuation 与 system prompt。 */
export interface SessionPluginCallsIpc {
	/** `did-start-navigation` 监听：主 frame 跨文档导航时插件宿主回到加载中。 */
	readonly onDidStartNavigation: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void;
	/** 渲染进程消失：插件宿主不可用，作废工具调用的租约。 */
	readonly markHostUnavailable: () => void;
	/** 拆除：释放插件宿主，作废工具调用的租约。 */
	readonly disposeHost: () => void;
	/** 渲染进程消失后结算还在等应答的 hook、continuation、system prompt 调用。 */
	readonly settleCallsOnRenderGone: () => void;
	/** 拆除时结算还在等应答的 hook、continuation、system prompt 调用。 */
	readonly settleCallsOnTeardown: () => void;
	/** 撤下本窗口登记的四个插件调用入口。 */
	readonly clearInvokers: () => void;
}

export function registerSessionPluginCallsIpc({ webContents }: SessionPluginCallsIpcContext): SessionPluginCallsIpc {
	const pluginRuntimeSource = getDesktopCodingAgentPluginRuntimeSource();
	const pluginToolRendererHost = new PluginToolRendererHostLifecycle({
		// 插件工具干活期间主窗口不节流，窗口在后台（切到别的应用、最小化）也照常推进。
		onBusyChange: (busy) => {
			if (!webContents.isDestroyed()) webContents.setBackgroundThrottling(!busy);
		},
	});
	const pluginHandlers = new PluginHandlerInvocationService({
		contributions: pluginAgentContributionService,
		listPlugins,
		logger: pluginLog,
	});
	const pluginToolCalls = new RendererCalls(webContents, CHANNELS.PLUGIN_TOOL_REQUEST);
	const pluginHookCalls = new RendererCalls(webContents, CHANNELS.PLUGIN_HOOK_REQUEST);
	const pluginContinuationCalls = new RendererCalls(webContents, CHANNELS.PLUGIN_CONTINUATION_REQUEST);
	const pluginSystemPromptCalls = new RendererCalls(webContents, CHANNELS.PLUGIN_SYSTEM_PROMPT_REQUEST);

	ipcMain.handle(CHANNELS.PLUGIN_HOST_READY, (event) => {
		if (event.sender !== webContents) return;
		pluginToolRendererHost.markReady();
	});

	pluginRuntimeSource.setToolInvoker(async (request: AgentPluginToolInvocation, signal?: AbortSignal) => {
		await pluginToolRendererHost.waitUntilSettled(signal);
		if (webContents.isDestroyed()) throw new Error("Plugin host renderer is unavailable");
		pluginHandlers.assertInvocable("tool", request);
		return pluginToolCalls.call({
			requestId: randomUUID(),
			signal,
			payload: () => request,
			lease: (fail) => pluginToolRendererHost.acquire(fail),
			aborted: (reason) => {
				throw reason instanceof Error ? reason : new Error("Plugin tool invocation was aborted");
			},
			read: (response) => pluginHandlers.readToolResponse(request, response),
		});
	});

	setDesktopPluginHookInvoker(async (request, signal?: AbortSignal) => {
		await pluginToolRendererHost.waitUntilSettled(signal);
		// 空结果等于「检查通过」，窗口已销毁时必须报错，否则必要检查会被当成放行。
		if (webContents.isDestroyed()) throw new Error("Plugin hook renderer is unavailable");
		pluginHandlers.assertInvocable("hook", request);
		return pluginHookCalls.call({
			requestId: randomUUID(),
			signal,
			payload: () => request,
			aborted: () => {
				throw new Error("Plugin hook invocation was aborted");
			},
			read: (response) => pluginHandlers.readHookResponse(request, response),
		});
	});

	pluginRuntimeSource.setContinuationInvoker(
		async (request: AgentPluginContinuationInvocation, signal?: AbortSignal) => {
			await pluginToolRendererHost.waitUntilSettled(signal);
			if (webContents.isDestroyed()) return { value: null, effects: [] };
			pluginHandlers.assertInvocable("continuation", request);
			return pluginContinuationCalls.call({
				requestId: randomUUID(),
				signal,
				payload: () => request,
				aborted: () => ({ value: null, effects: [] }),
				read: (response) => pluginHandlers.readContinuationResponse(request, response),
			});
		},
	);

	pluginRuntimeSource.setSystemPromptInvoker(
		async (request: AgentPluginSystemPromptInvocation, signal?: AbortSignal) => {
			await pluginToolRendererHost.waitUntilSettled(signal);
			if (webContents.isDestroyed()) {
				pluginLog.warn("[plugin-system-prompt] invocation skipped: renderer destroyed", {
					pluginId: request.pluginId,
					providerId: request.providerId,
					sessionId: request.session.id,
					runIndex: request.runtime.runIndex,
				});
				return [];
			}
			pluginHandlers.assertInvocable("system-prompt", request);
			const requestId = randomUUID();
			return pluginSystemPromptCalls.call({
				requestId,
				signal,
				payload: () => pluginHandlers.prepareSystemPromptRequest(request, requestId),
				aborted: () => {
					throw new Error("Plugin system prompt invocation was aborted");
				},
				read: (response) => pluginHandlers.readSystemPromptResponse(request, requestId, response),
			});
		},
	);

	ipcMain.handle(CHANNELS.PLUGIN_TOOL_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		pluginToolCalls.respond(requestId, result);
	});
	ipcMain.handle(CHANNELS.PLUGIN_HOOK_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		pluginHookCalls.respond(requestId, result);
	});

	ipcMain.handle(CHANNELS.PLUGIN_CONTINUATION_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "requestId");
		pluginContinuationCalls.respond(requestId, result);
	});
	ipcMain.handle(CHANNELS.PLUGIN_SYSTEM_PROMPT_RESPONSE, (_event, requestId: unknown, result: unknown) => {
		assertNonEmptyString(requestId, "plugin system prompt request id");
		pluginLog.debug("[plugin-system-prompt] renderer response received", {
			requestId,
			hasPendingRequest: pluginSystemPromptCalls.isPending(requestId),
			operationCount:
				typeof result === "object" &&
				result !== null &&
				"value" in result &&
				Array.isArray((result as { value?: unknown }).value)
					? (result as { value: unknown[] }).value.length
					: undefined,
		});
		pluginSystemPromptCalls.respond(requestId, result);
	});

	const onDidStartNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
		if (!details.isMainFrame || details.isSameDocument) return;
		pluginToolRendererHost.markLoading();
	};

	return {
		onDidStartNavigation,
		markHostUnavailable: () => pluginToolRendererHost.markUnavailable(),
		disposeHost: () => pluginToolRendererHost.dispose(),
		settleCallsOnRenderGone: () => {
			pluginHookCalls.respondAll({ error: "Plugin host renderer is unavailable" });
			pluginContinuationCalls.respondAll({ value: null });
			pluginSystemPromptCalls.respondAll({ error: "Plugin host renderer disposed" });
		},
		settleCallsOnTeardown: () => {
			pluginHookCalls.respondAll({ error: "Plugin host renderer disposed" });
			pluginContinuationCalls.respondAll({ value: null });
			pluginSystemPromptCalls.respondAll({ error: "Plugin host renderer disposed" });
		},
		clearInvokers: () => {
			pluginRuntimeSource.setToolInvoker(undefined);
			setDesktopPluginHookInvoker(undefined);
			pluginRuntimeSource.setContinuationInvoker(undefined);
			pluginRuntimeSource.setSystemPromptInvoker(undefined);
		},
	};
}
