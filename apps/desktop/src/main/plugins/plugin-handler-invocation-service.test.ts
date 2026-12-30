import type { AgentPluginSystemPromptInvocation } from "@vetta/coding-agent/plugin-runtime";
import { describe, expect, it } from "vitest";
import type { InstalledPlugin } from "../../preload/api-types/plugins.js";
import { PluginHandlerInvocationService } from "./plugin-handler-invocation-service.js";

function plugin(): InstalledPlugin {
	return {
		id: "acme",
		name: "Acme",
		version: "1.0.0",
		activeVersion: "1.0.0",
		pluginApiVersion: "^2.0.0",
		moduleFederation: { remoteName: "acme", expose: "./plugin" },
		entryUrl: "vetta-plugin://acme/index.js",
		styleUrls: [],
		permissions: [],
		grantedPermissions: [],
		allowedNetworkHosts: [],
		allowedBrowserHosts: [],
		declaredCommands: [],
		grantedCommandNames: [],
		defaultLocale: "en",
		locales: {},
		enabled: true,
		required: false,
		installedAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		source: "archive",
		trustLevel: "local",
		rootPath: "/plugins/acme",
	};
}

const handler = { pluginId: "acme", handlerId: "handler", activationId: "act-1" };
const systemPromptCall: AgentPluginSystemPromptInvocation = {
	...handler,
	providerId: "units",
	session: { id: "sess-1", cwd: "/work/project", scenario: "conversation" },
	model: { provider: "test", id: "test-model", api: "test", input: ["text"] },
	conversation: { messages: [], messageCount: 0 },
	runtime: { activeToolNames: [], availableToolNames: [], runIndex: 0 },
	trigger: { kind: "agent-run", timestamp: 1 },
};
const unitsBlock = { type: "addBlock", block: { id: "plugin.acme.units", content: "Use metric units." } };
const toolToggle = { type: "setToolEnabled", toolName: "write", enabled: false };

function setup() {
	const rejections = new Map<string, string>();
	const logs: Array<readonly [string, string, Record<string, unknown> | undefined]> = [];
	const key = (kind: string, pluginId: string, handlerId: string, activationId?: string): string =>
		[kind, pluginId, handlerId, activationId ?? ""].join(" ");
	const service = new PluginHandlerInvocationService({
		contributions: {
			readHandlerInvocationRejection: (kind, pluginId, handlerId, activationId) =>
				rejections.get(key(kind, pluginId, handlerId, activationId)),
			readHookInvocationRejection: (pluginId, handlerId, activationId) =>
				rejections.get(key("hook", pluginId, handlerId, activationId)),
		},
		listPlugins: () => [plugin()],
		logger: {
			debug: (message, data) => logs.push(["debug", message, data]),
			warn: (message, data) => logs.push(["warn", message, data]),
		},
	});
	return { service, rejections, logs };
}

describe("PluginHandlerInvocationService", () => {
	it("hook 查 hook 的登记，其余按种类查 handler 的登记；有拒绝原因时以它抛出", () => {
		const { service, rejections } = setup();
		rejections.set("hook acme handler act-1", "Hook was revoked");
		rejections.set("continuation acme handler act-1", "Handler was revoked");

		expect(() => service.assertInvocable("hook", handler)).toThrow("Hook was revoked");
		expect(() => service.assertInvocable("continuation", handler)).toThrow("Handler was revoked");
		expect(() => service.assertInvocable("tool", handler)).not.toThrow();
		expect(() => service.assertInvocable("system-prompt", handler)).not.toThrow();
	});

	it("回包不是对象：当作空回包读", () => {
		const { service } = setup();

		expect(service.readToolResponse(handler, null)).toEqual({ value: undefined, effects: [] });
		expect(service.readHookResponse(handler, undefined)).toBeUndefined();
		expect(service.readContinuationResponse(handler, null)).toEqual({ value: null, effects: [] });
		expect(() => service.readSystemPromptResponse(systemPromptCall, "r1", null)).toThrow(
			"Invalid dynamic system prompt result",
		);
	});

	it("continuation 回包先规范化 effects 再校验结果：两者都不合法时报 effects 的错", () => {
		const { service } = setup();

		expect(() => service.readContinuationResponse(handler, { value: { text: 7 }, effects: [toolToggle] })).toThrow(
			"Plugin acme cannot change runtime tool availability",
		);
	});

	it("system prompt：发出前记下请求；回包带 error 时记 warn 再抛出，成功时记下规范化后的操作类型", () => {
		const { service, logs } = setup();

		service.prepareSystemPromptRequest(systemPromptCall, "r1");
		expect(() => service.readSystemPromptResponse(systemPromptCall, "r1", { error: "Quota exceeded" })).toThrow(
			"Quota exceeded",
		);
		service.readSystemPromptResponse(systemPromptCall, "r2", { value: [unitsBlock] });

		expect(logs).toEqual([
			[
				"debug",
				"[plugin-system-prompt] sending renderer request",
				{
					requestId: "r1",
					pluginId: "acme",
					providerId: "units",
					handlerId: "handler",
					sessionId: "sess-1",
					runIndex: 0,
					messageCount: 0,
				},
			],
			[
				"warn",
				"[plugin-system-prompt] renderer handler failed",
				{ requestId: "r1", pluginId: "acme", providerId: "units", error: "Quota exceeded" },
			],
			[
				"debug",
				"[plugin-system-prompt] operations normalized",
				{ requestId: "r2", pluginId: "acme", providerId: "units", operationTypes: ["addBlock"] },
			],
		]);
	});
});
