import type { McpClientHandle } from "../client/index.js";
import type {
	McpCancelTaskParams,
	McpCancelTaskResult,
	McpGetTaskParams,
	McpGetTaskResult,
	McpInitializeParams,
	McpInitializeResult,
	McpJsonObject,
	McpPromptGetParams,
	McpPromptGetResult,
	McpPromptsListResult,
	McpRequestOptions,
	McpResourceReadResult,
	McpResourcesListResult,
	McpSubscriptionFilter,
	McpSubscriptionHandler,
	McpSubscriptionsListenResult,
	McpTaskWaitOptions,
	McpTool,
	McpToolCallResult,
	McpToolsListResult,
	McpUpdateTaskParams,
	McpUpdateTaskResult,
} from "../protocol/index.js";

/** How a tool the model was shown (from a cached catalog) differs from what the live server reports. */
export type McpToolDrift = { readonly kind: "removed" } | { readonly kind: "changed"; readonly current: McpTool };

/** A started client plus the drift between the published tool definitions and the live ones. */
export interface McpLazyActivation {
	readonly client: McpClientHandle;
	readonly drift: ReadonlyMap<string, McpToolDrift>;
}

/** The model called a tool using a definition that no longer matches the live server. */
export class McpToolCatalogChangedError extends Error {
	constructor(
		readonly serverName: string,
		readonly toolName: string,
		readonly drift: McpToolDrift,
	) {
		super(
			drift.kind === "removed"
				? `MCP tool '${toolName}' is no longer provided by server '${serverName}'; its tool definitions changed since they were listed. Do not call it again.`
				: `The definition of MCP tool '${toolName}' on server '${serverName}' changed since it was listed. Retry the call using the updated definition. Updated input schema: ${JSON.stringify(drift.current.inputSchema)}`,
		);
		this.name = "McpToolCatalogChangedError";
	}
}

/** Optional idle hibernation settings for {@link LazyMcpClient}. */
export interface LazyMcpClientOptions {
	/** When > 0, closes the activated stdio process after this many idle milliseconds without in-flight operations. */
	readonly idleTimeoutMs?: number;
	/** Called after an idle process is closed and the client returns to standby. */
	readonly onIdle?: () => void;
}

/**
 * Stands in for a stdio client whose process has not been started. The first call starts it
 * (single-flight); later calls delegate to the real client, so the owning generation, and the
 * tools published from it, stay the same before and after activation.
 *
 * When `idleTimeoutMs` is configured, the underlying child process is closed after remaining
 * idle with zero in-flight operations and transparently re-activated on the next call.
 */
export class LazyMcpClient implements McpClientHandle {
	private active: McpClientHandle | undefined;
	private activation: Promise<McpClientHandle> | undefined;
	private hibernation: Promise<void> | undefined;
	private drift = new Map<string, McpToolDrift>();
	private closed = false;
	private inFlight = 0;
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly idleTimeoutMs: number | undefined;
	private readonly onIdle: (() => void) | undefined;

	constructor(
		private readonly serverName: string,
		private readonly activate: () => Promise<McpLazyActivation>,
		options: LazyMcpClientOptions = {},
	) {
		this.idleTimeoutMs =
			typeof options.idleTimeoutMs === "number" &&
			Number.isFinite(options.idleTimeoutMs) &&
			options.idleTimeoutMs > 0
				? options.idleTimeoutMs
				: undefined;
		this.onIdle = options.onIdle;
	}

	initialize(_params: McpInitializeParams): Promise<McpInitializeResult> {
		return Promise.reject(new Error(`MCP server '${this.serverName}' is initialized by its supervisor on first use`));
	}

	async listTools(cursor?: string, options?: McpRequestOptions): Promise<McpToolsListResult> {
		return this.withActiveClient((client) => client.listTools(cursor, options));
	}

	async callTool(name: string, args?: McpJsonObject, options?: McpRequestOptions): Promise<McpToolCallResult> {
		return this.withActiveClient((client) => {
			this.assertToolCurrent(name);
			return client.callTool(name, args, options);
		});
	}

	async listResources(cursor?: string, options?: McpRequestOptions): Promise<McpResourcesListResult> {
		return this.withActiveClient((client) => client.listResources(cursor, options));
	}

	async readResource(uri: string, options?: McpRequestOptions): Promise<McpResourceReadResult> {
		return this.withActiveClient((client) => client.readResource(uri, options));
	}

	async listPrompts(cursor?: string, options?: McpRequestOptions): Promise<McpPromptsListResult> {
		return this.withActiveClient((client) => client.listPrompts(cursor, options));
	}

	async getPrompt(params: McpPromptGetParams, options?: McpRequestOptions): Promise<McpPromptGetResult> {
		return this.withActiveClient((client) => {
			if (!client.getPrompt) throw unsupported("prompts/get");
			return client.getPrompt(params, options);
		});
	}

	async getTask(params: McpGetTaskParams, options?: McpRequestOptions): Promise<McpGetTaskResult> {
		return this.withActiveClient((client) => {
			if (!client.getTask) throw unsupported("tasks/get");
			return client.getTask(params, options);
		});
	}

	async updateTask(params: McpUpdateTaskParams, options?: McpRequestOptions): Promise<McpUpdateTaskResult> {
		return this.withActiveClient((client) => {
			if (!client.updateTask) throw unsupported("tasks/update");
			return client.updateTask(params, options);
		});
	}

	async cancelTask(params: McpCancelTaskParams, options?: McpRequestOptions): Promise<McpCancelTaskResult> {
		return this.withActiveClient((client) => {
			if (!client.cancelTask) throw unsupported("tasks/cancel");
			return client.cancelTask(params, options);
		});
	}

	async waitForTask(params: McpGetTaskParams, options?: McpTaskWaitOptions): Promise<McpGetTaskResult> {
		return this.withActiveClient((client) => {
			if (!client.waitForTask) throw unsupported("task waiting");
			return client.waitForTask(params, options);
		});
	}

	async listenSubscriptions(
		filter: McpSubscriptionFilter,
		onNotification: McpSubscriptionHandler,
		options?: McpRequestOptions,
	): Promise<McpSubscriptionsListenResult> {
		return this.withActiveClient((client) => {
			if (!client.listenSubscriptions) throw unsupported("subscriptions");
			return client.listenSubscriptions(filter, onNotification, options);
		});
	}

	/** Never starts the process. A start or hibernation already in flight is awaited so its client is closed cleanly. */
	async close(): Promise<void> {
		this.closed = true;
		this.clearIdleTimer();
		await this.activation?.catch(() => undefined);
		await this.hibernation?.catch(() => undefined);
		const active = this.active;
		this.active = undefined;
		await active?.close();
	}

	getName(): string {
		return this.serverName;
	}

	getPid(): number | undefined {
		return this.active?.getPid();
	}

	isClientInitialized(): boolean {
		return this.active?.isClientInitialized() ?? false;
	}

	private async withActiveClient<T>(run: (client: McpClientHandle) => Promise<T>): Promise<T> {
		this.inFlight += 1;
		this.clearIdleTimer();
		try {
			const client = await this.client();
			return await run(client);
		} finally {
			this.inFlight -= 1;
			if (this.inFlight === 0 && !this.closed && this.active) {
				this.scheduleIdleClose();
			}
		}
	}

	private clearIdleTimer(): void {
		if (!this.idleTimer) return;
		clearTimeout(this.idleTimer);
		this.idleTimer = undefined;
	}

	private scheduleIdleClose(): void {
		if (!this.idleTimeoutMs || this.closed || this.inFlight > 0 || !this.active) return;
		this.clearIdleTimer();
		this.idleTimer = setTimeout(() => {
			this.idleTimer = undefined;
			void this.hibernateIfIdle();
		}, this.idleTimeoutMs);
		this.idleTimer.unref?.();
	}

	private async hibernateIfIdle(): Promise<void> {
		if (this.closed || this.inFlight > 0 || !this.active) return;
		const active = this.active;
		this.active = undefined;
		const closing = (async () => {
			try {
				await active.close();
			} finally {
				if (!this.closed && !this.active) {
					this.onIdle?.();
				}
			}
		})();
		this.hibernation = closing.finally(() => {
			if (this.hibernation === closing) this.hibernation = undefined;
		});
		await this.hibernation;
	}

	private client(): Promise<McpClientHandle> {
		if (this.closed) return Promise.reject(new Error(`MCP server connection is closed: ${this.serverName}`));
		if (this.active) return Promise.resolve(this.active);
		// A failed start leaves no memo behind so the next call retries it.
		this.activation ??= this.start().finally(() => {
			this.activation = undefined;
		});
		return this.activation;
	}

	private async start(): Promise<McpClientHandle> {
		await this.hibernation?.catch(() => undefined);
		if (this.closed) throw new Error(`MCP server connection is closed: ${this.serverName}`);
		const { client, drift } = await this.activate();
		if (this.closed) {
			await client.close().catch(() => undefined);
			throw new Error(`MCP server connection is closed: ${this.serverName}`);
		}
		this.active = client;
		this.drift = new Map(drift);
		return client;
	}

	/** A removed tool stays rejected. A changed one is rejected once so the retry carries the new definition. */
	private assertToolCurrent(toolName: string): void {
		const drift = this.drift.get(toolName);
		if (!drift) return;
		if (drift.kind === "changed") this.drift.delete(toolName);
		throw new McpToolCatalogChangedError(this.serverName, toolName, drift);
	}
}

function unsupported(feature: string): Error {
	return new Error(`MCP server does not support ${feature}`);
}
