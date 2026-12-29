import type { RuntimeToolDefinition } from "@vetta/runtime-core/kernel";
import type { McpAppExecutionHost } from "../apps/index.js";
import { isMcpAppToolVisibleToModel } from "../protocol/index.js";
import type { McpRuntimeToolBinding, McpRuntimeToolSource, McpRuntimeToolView } from "../runtime-tool-synchronizer.js";
import type { McpServerBinding } from "../server/index.js";
import type { McpTaskExecutionCoordinator } from "../tasks/index.js";
import { createMcpRuntimeTool } from "./mcp-runtime-tool.js";
import { type McpToolResultPolicy, PRESERVE_MCP_TOOL_RESULT_POLICY } from "./mcp-tool-result-policy.js";

export interface McpServerRuntimePort {
	reloadIfChanged(): Promise<boolean>;
	getReadyServerBindings(): readonly McpServerBinding[];
}

export interface McpRuntimeToolDecorationContext {
	readonly serverName: string;
	readonly toolName: string;
}

export type McpRuntimeToolDecorator = (
	tool: RuntimeToolDefinition,
	context: McpRuntimeToolDecorationContext,
) => RuntimeToolDefinition;

export interface McpServerRuntimeToolSourceOptions {
	readonly decorateTool?: McpRuntimeToolDecorator;
	readonly resultPolicy?: McpToolResultPolicy;
	readonly taskCoordinator?: McpTaskExecutionCoordinator;
	readonly appHost?: McpAppExecutionHost;
}

interface CachedServerToolBindings {
	readonly client: NonNullable<McpServerBinding["client"]>;
	readonly generation: number;
	readonly toolsRef: McpServerBinding["view"]["tools"];
	readonly configRef: McpServerBinding["view"]["config"];
	readonly bindings: readonly McpRuntimeToolBinding[];
}

/** Publishes ready Supervisor bindings directly as Runtime tools, without an AgentTool round-trip. */
export class McpServerRuntimeToolSource implements McpRuntimeToolSource {
	private readonly serverCache = new Map<string, CachedServerToolBindings>();

	constructor(
		private readonly servers: McpServerRuntimePort,
		private readonly options: McpServerRuntimeToolSourceOptions = {},
	) {}

	async refresh(): Promise<McpRuntimeToolView> {
		await this.servers.reloadIfChanged();
		const bindings = this.servers.getReadyServerBindings();
		await this.options.taskCoordinator?.recover(bindings);
		const resultPolicy = this.options.resultPolicy ?? PRESERVE_MCP_TOOL_RESULT_POLICY;
		const tools: McpRuntimeToolBinding[] = [];
		const activeServerNames = new Set<string>();
		for (const binding of bindings) {
			const client = binding.client;
			if (!client) continue;
			const serverName = binding.view.name;
			activeServerNames.add(serverName);
			const cached = this.serverCache.get(serverName);
			if (
				cached &&
				cached.client === client &&
				cached.generation === binding.view.generation &&
				cached.toolsRef === binding.view.tools &&
				cached.configRef === binding.view.config
			) {
				tools.push(...cached.bindings);
				continue;
			}
			const serverBindings: McpRuntimeToolBinding[] = [];
			for (const mcpTool of binding.view.tools) {
				if (!isMcpAppToolVisibleToModel(mcpTool)) continue;
				const createTool = (boundClient: typeof client): RuntimeToolDefinition => {
					const baseTool = createMcpRuntimeTool(mcpTool, boundClient, serverName, {
						resultPolicy,
						taskCoordinator: this.options.taskCoordinator,
						appHost: this.options.appHost,
						acquireAppClient: () => binding.acquireLease(),
						serverTools: binding.view.tools,
						autoApproveTools: binding.view.config.autoApprove ?? [],
					});
					return this.options.decorateTool
						? this.options.decorateTool(baseTool, {
								serverName,
								toolName: mcpTool.name,
							})
						: baseTool;
				};
				const decorated = createTool(client);
				const tool: RuntimeToolDefinition = {
					...decorated,
					bindForTurn: () => {
						const lease = binding.acquireLease();
						if (!lease.client) {
							void lease.release();
							throw new Error(`MCP server connection is unavailable: ${serverName}`);
						}
						return { tool: createTool(lease.client), release: () => lease.release() };
					},
				};
				serverBindings.push(
					Object.freeze({
						tool,
						serverName,
						fingerprint: JSON.stringify({
							server: serverName,
							generation: binding.view.generation,
							tool: mcpTool,
						}),
					}),
				);
			}
			const frozenServerBindings = Object.freeze(serverBindings);
			this.serverCache.set(serverName, {
				client,
				generation: binding.view.generation,
				toolsRef: binding.view.tools,
				configRef: binding.view.config,
				bindings: frozenServerBindings,
			});
			tools.push(...frozenServerBindings);
		}
		for (const serverName of this.serverCache.keys()) {
			if (!activeServerNames.has(serverName)) this.serverCache.delete(serverName);
		}
		return Object.freeze({ tools: Object.freeze(tools) });
	}
}

export function createMcpServerRuntimeToolSource(
	servers: McpServerRuntimePort,
	options?: McpServerRuntimeToolSourceOptions,
): McpRuntimeToolSource {
	return new McpServerRuntimeToolSource(servers, options);
}
