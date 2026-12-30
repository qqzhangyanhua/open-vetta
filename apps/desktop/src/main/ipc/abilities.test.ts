import type { IpcRenderer, IpcRendererEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AbilityLedger,
	AddMarketplaceSourceInput,
	DesktopAbilitiesApi,
	GitHubMarketplaceOrigin,
	MarketplaceSource,
	OpenMarketplaceMcpRuntimeProgress,
	OpenMarketplaceSourceSnapshot,
	UpdateMarketplaceSourceInput,
} from "../../preload/api-types/abilities.js";
import type { McpServerConfigData } from "../../preload/api-types/mcp.js";
import { createAbilitiesApi } from "../../preload/apis/abilities.js";
import { DEFAULT_MARKETPLACE_SOURCE_ID } from "../abilities/open-marketplace/official-marketplace-source.js";
import { registerAbilitiesIpc } from "./abilities.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: IpcRendererEvent, ...args: unknown[]) => void;

interface FakeWebContents {
	isDestroyed(): boolean;
	send(channel: string, ...args: unknown[]): void;
}

interface FakeWindow {
	isDestroyed(): boolean;
	readonly webContents: FakeWebContents;
}

interface World {
	readonly windows: FakeWindow[];
	sources: MarketplaceSource[];
	readonly ledger: AbilityLedger;
	readonly mcpServers: Record<string, McpServerConfigData>;
	readonly monitor: Array<{ readonly event: unknown; readonly context: unknown }>;
	readonly installed: string[];
	readonly removedRuntimes: string[];
	readonly updateListeners: Set<(sourceId: string) => void>;
	lastProgress?: (progress: OpenMarketplaceMcpRuntimeProgress) => void;
}

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	world: {} as World,
	manager: {} as object,
}));

vi.mock("electron", () => ({
	app: { getVersion: () => "0.0.0-test" },
	BrowserWindow: { getAllWindows: () => fake.world.windows },
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
}));
vi.mock("../abilities/open-marketplace/open-marketplace-manager.js", () => ({
	getOpenMarketplaceManager: () => fake.manager,
}));
vi.mock("../abilities/ability-ledger.js", () => ({
	readAbilityLedger: () => ({ ...fake.world.ledger }),
	recordAbilityInstall: (type: string, name: string, version: string, metadata: object) => {
		fake.world.ledger[`${type}:${name}`] = { version, installedAt: "2026-12-31T00:00:00.000Z", ...metadata };
	},
}));
vi.mock("../abilities/presentation/local-ability-presentations.js", () => ({
	listLocalAbilityPresentations: () => ({ "skill:writer": { icon: "writer.png" } }),
}));
vi.mock("../mcp/mcp-settings-service.js", () => ({
	readMcpConfig: async () => ({ mcpServers: fake.world.mcpServers }),
}));
vi.mock("../app-monitor/app-monitor-service.js", () => ({
	recordAppMonitorEvent: (event: unknown, context: unknown) => {
		fake.world.monitor.push({ event, context });
	},
}));

/** 渲染端、插件和远程控制依赖的 invoke 通道名；迁移前后都必须原样保留。 */
const INVOKE_CHANNELS = [
	"vetta:abilities:get-ledger",
	"vetta:abilities:list-local-presentations",
	"vetta:abilities:record-mcp-install",
	"vetta:abilities:list-open-marketplace",
	"vetta:abilities:refresh-open-marketplace",
	"vetta:abilities:list-open-marketplaces",
	"vetta:abilities:refresh-open-marketplaces",
	"vetta:abilities:get-open-mcp-setup-status",
	"vetta:abilities:list-marketplace-sources",
	"vetta:abilities:add-marketplace-source",
	"vetta:abilities:update-marketplace-source",
	"vetta:abilities:clear-marketplace-source-credential",
	"vetta:abilities:remove-marketplace-source",
	"vetta:abilities:refresh-marketplace-source",
	"vetta:abilities:install-open-ability",
	"vetta:abilities:prepare-open-mcp-ability",
	"vetta:abilities:remove-open-mcp-runtime",
];

const ORIGIN: GitHubMarketplaceOrigin = {
	kind: "github-marketplace",
	sourceId: DEFAULT_MARKETPLACE_SOURCE_ID,
	marketplace: "Vetta",
	marketplaceVersion: "2026.12",
	repository: "vetta-org/marketplace",
	ref: "main",
};

function createSource(id: string): MarketplaceSource {
	return {
		id,
		name: id,
		type: "github",
		repository: id,
		archiveUrl: `https://example.test/${id}.tar.gz`,
		ref: "main",
		enabled: true,
		builtin: id === DEFAULT_MARKETPLACE_SOURCE_ID,
		autoUpdate: false,
		priority: 0,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	};
}

/** 与真实 manager 同样的默认来源参数，这样「IPC 传 undefined」和「IPC 补默认值」在行为上等价。 */
function createManager(world: World) {
	const requireSource = (id: string): MarketplaceSource => {
		const source = world.sources.find((candidate) => candidate.id === id);
		if (!source) throw new Error(`Unknown marketplace source: ${id}`);
		return source;
	};
	const snapshot = (id: string, stale: boolean): OpenMarketplaceSourceSnapshot => ({
		sourceId: id,
		abilities: [],
		marketplaceVersion: "2026.12",
		repository: requireSource(id).repository,
		syncedAt: stale ? null : "2026-12-31T00:00:00.000Z",
		stale,
		source: { ...requireSource(id) },
	});
	return {
		subscribeToUpdates: (listener: (sourceId: string) => void) => {
			world.updateListeners.add(listener);
			return () => world.updateListeners.delete(listener);
		},
		listSources: () => world.sources.map((source) => ({ ...source })),
		addSource: ({ credential, ...input }: AddMarketplaceSourceInput) => {
			const source = { ...createSource(input.repository), ...input, credentialConfigured: credential !== undefined };
			world.sources.push(source);
			return { ...source };
		},
		updateSource: (id: string, { credential, ...input }: UpdateMarketplaceSourceInput) => {
			const source = Object.assign(requireSource(id), input, credential ? { credentialConfigured: true } : {});
			return { ...source };
		},
		clearSourceCredential: (id: string) => {
			requireSource(id).credentialConfigured = false;
		},
		removeSource: (id: string) => {
			world.sources = world.sources.filter((source) => source.id !== id);
		},
		listSource: async (id: string) => snapshot(id, true),
		refreshSource: async (id: string) => snapshot(id, false),
		list: async () => ({ sources: world.sources, snapshots: [], abilities: [], failedSourceIds: [] }),
		refresh: async () => ({ sources: world.sources, snapshots: [], abilities: [], failedSourceIds: ["offline"] }),
		install: async (type: string, slug: string, sourceId = DEFAULT_MARKETPLACE_SOURCE_ID) => {
			world.installed.push(`${sourceId}/${type}/${slug}`);
		},
		prepareMcp: async (
			slug: string,
			sourceId = DEFAULT_MARKETPLACE_SOURCE_ID,
			onProgress?: (progress: OpenMarketplaceMcpRuntimeProgress) => void,
		): Promise<McpServerConfigData> => {
			world.lastProgress = onProgress;
			onProgress?.({ sourceId, slug, phase: "downloading", downloadedBytes: 1, totalBytes: 2 });
			onProgress?.({ sourceId, slug, phase: "ready" });
			return { command: `${slug}-runtime` };
		},
		mcpSetupStatus: async () => ({ [`${DEFAULT_MARKETPLACE_SOURCE_ID}:browser`]: false }),
		removeMcpRuntime: async (slug: string, sourceId = DEFAULT_MARKETPLACE_SOURCE_ID) => {
			world.removedRuntimes.push(`${sourceId}/${slug}`);
		},
	};
}

async function invokeMain(sender: FakeWebContents, channel: string, args: unknown[]): Promise<unknown> {
	const handler = fake.handlers.get(channel);
	if (!handler) throw new Error(`No handler registered for '${channel}'`);
	return handler({ sender }, ...args);
}

/** 绕过 preload 的类型，模拟插件或被攻破的渲染端直接发来的原始参数。 */
function raw(name: string, ...args: unknown[]): Promise<unknown> {
	return invokeMain({ isDestroyed: () => false, send: () => undefined }, `vetta:abilities:${name}`, args);
}

function openWindow(): {
	readonly api: DesktopAbilitiesApi;
	readonly listenerChannels: () => string[];
	readonly destroy: () => void;
} {
	const listeners = new Map<string, Set<IpcListener>>();
	let destroyed = false;
	const webContents: FakeWebContents = {
		isDestroyed: () => destroyed,
		send: (channel, ...args) => {
			// Electron 37 只在 webContents 已销毁时让 send 抛错。
			if (destroyed) throw new Error("Object has been destroyed");
			for (const listener of listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
		},
	};
	const ipc = {
		invoke: (channel: string, ...args: unknown[]) => invokeMain(webContents, channel, args),
		on: (channel: string, listener: IpcListener) => {
			listeners.set(channel, (listeners.get(channel) ?? new Set<IpcListener>()).add(listener));
		},
		removeListener: (channel: string, listener: IpcListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;
	fake.world.windows.push({ isDestroyed: () => destroyed, webContents });
	return {
		api: createAbilitiesApi(ipc).abilities,
		listenerChannels: () => [...listeners].filter(([, set]) => set.size > 0).map(([channel]) => channel),
		destroy: () => {
			destroyed = true;
		},
	};
}

function notifyMarketplaceUpdated(sourceId: string): void {
	for (const listener of fake.world.updateListeners) listener(sourceId);
}

describe("abilities preload/main contract", () => {
	let teardown: (() => void) | undefined;
	beforeEach(() => {
		fake.world = {
			windows: [],
			sources: [createSource(DEFAULT_MARKETPLACE_SOURCE_ID)],
			ledger: {},
			mcpServers: { browser: { command: "browser-mcp" } },
			monitor: [],
			installed: [],
			removedRuntimes: [],
			updateListeners: new Set(),
		};
		fake.manager = createManager(fake.world);
		teardown = registerAbilitiesIpc();
	});
	afterEach(() => {
		teardown?.();
		teardown = undefined;
		fake.handlers.clear();
	});

	it("registers every abilities channel once and the teardown removes all of them", () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
		expect(fake.world.updateListeners.size).toBe(1);

		teardown?.();
		teardown = undefined;
		expect(fake.handlers.size).toBe(0);
		expect(fake.world.updateListeners.size).toBe(0);

		// ipcMain.handle 对已注册的 channel 会抛错，注销不干净就无法重新注册。
		teardown = registerAbilitiesIpc();
		expect(fake.handlers.size).toBe(INVOKE_CHANNELS.length);
	});

	it("serves reads and strips the source record from the default marketplace snapshot", async () => {
		fake.world.ledger["skill:writer"] = { version: "1.0.0", installedAt: "2026-12-01T00:00:00.000Z" };
		const { api } = openWindow();

		expect(await api.getLedger()).toEqual({
			"skill:writer": { version: "1.0.0", installedAt: "2026-12-01T00:00:00.000Z" },
		});
		expect(await api.listLocalPresentations()).toEqual({ "skill:writer": { icon: "writer.png" } });
		const listed = await api.listOpenMarketplace();
		expect(listed).toMatchObject({ sourceId: DEFAULT_MARKETPLACE_SOURCE_ID, stale: true });
		expect(listed).not.toHaveProperty("source");
		const refreshed = await api.refreshOpenMarketplace();
		expect(refreshed).toMatchObject({ sourceId: DEFAULT_MARKETPLACE_SOURCE_ID, stale: false });
		expect(refreshed).not.toHaveProperty("source");
		expect((await api.listOpenMarketplaces()).failedSourceIds).toEqual([]);
		expect((await api.refreshOpenMarketplaces()).failedSourceIds).toEqual(["offline"]);
		expect(await api.getOpenMcpSetupStatus()).toEqual({ [`${DEFAULT_MARKETPLACE_SOURCE_ID}:browser`]: false });
	});

	it("validates marketplace source edits before they reach the manager", async () => {
		const { api } = openWindow();
		const listIds = async () => (await api.listMarketplaceSources()).map((source) => source.id);

		const added = await api.addMarketplaceSource({ repository: "acme/abilities", name: "Acme", credential: "t" });
		expect(added).toMatchObject({ id: "acme/abilities", name: "Acme", credentialConfigured: true });
		expect(await api.updateMarketplaceSource("acme/abilities", { enabled: false, autoUpdate: true })).toMatchObject({
			id: "acme/abilities",
			enabled: false,
			autoUpdate: true,
		});
		await api.clearMarketplaceSourceCredential("acme/abilities");
		expect(await api.refreshMarketplaceSource("acme/abilities")).toMatchObject({
			sourceId: "acme/abilities",
			stale: false,
			source: { id: "acme/abilities", credentialConfigured: false },
		});
		await api.removeMarketplaceSource("acme/abilities");
		expect(await listIds()).toEqual([DEFAULT_MARKETPLACE_SOURCE_ID]);

		await expect(raw("add-marketplace-source", null)).rejects.toThrow(
			"addMarketplaceSource requires an input object",
		);
		await expect(raw("add-marketplace-source", { repository: " " })).rejects.toThrow(
			"repository must be a non-empty string",
		);
		await expect(
			raw("add-marketplace-source", { repository: "acme/x", credential: "x".repeat(1025) }),
		).rejects.toThrow("credential is too long");
		await expect(raw("update-marketplace-source", "", { enabled: true })).rejects.toThrow(
			"id must be a non-empty string",
		);
		await expect(raw("update-marketplace-source", DEFAULT_MARKETPLACE_SOURCE_ID, { enabled: "no" })).rejects.toThrow(
			"enabled must be a boolean",
		);
		await expect(raw("clear-marketplace-source-credential", 1)).rejects.toThrow("id must be a non-empty string");
		await expect(raw("remove-marketplace-source", undefined)).rejects.toThrow("id must be a non-empty string");
		await expect(raw("refresh-marketplace-source", " ")).rejects.toThrow("id must be a non-empty string");
		expect(await listIds()).toEqual([DEFAULT_MARKETPLACE_SOURCE_ID]);
		expect(await raw("add-marketplace-source", { repository: "acme/extra", extra: true })).not.toHaveProperty(
			"extra",
		);
	});

	it("installs abilities and streams MCP runtime progress only to the requesting window", async () => {
		const requester = openWindow();
		const bystander = openWindow();
		const requesterProgress: OpenMarketplaceMcpRuntimeProgress[] = [];
		const bystanderProgress: OpenMarketplaceMcpRuntimeProgress[] = [];
		requester.api.onMcpRuntimeProgress((progress) => requesterProgress.push(progress));
		bystander.api.onMcpRuntimeProgress((progress) => bystanderProgress.push(progress));
		expect(requester.listenerChannels()).toEqual(["vetta:abilities:mcp-runtime-progress"]);

		await requester.api.installOpenAbility("skill", "writer");
		await requester.api.installOpenAbility("plugin", "linter", "acme");
		expect(fake.world.installed).toEqual([`${DEFAULT_MARKETPLACE_SOURCE_ID}/skill/writer`, "acme/plugin/linter"]);
		await expect(raw("install-open-ability", "bundle", "kit")).rejects.toThrow(
			"installOpenAbility requires a skill/plugin type and non-empty slug",
		);
		await expect(raw("install-open-ability", "skill", "writer", "")).rejects.toThrow(
			"sourceId must be a non-empty string",
		);
		expect(fake.world.installed).toHaveLength(2);

		expect(await requester.api.prepareOpenMcpAbility("browser")).toEqual({ command: "browser-runtime" });
		expect(requesterProgress).toEqual([
			{
				sourceId: DEFAULT_MARKETPLACE_SOURCE_ID,
				slug: "browser",
				phase: "downloading",
				downloadedBytes: 1,
				totalBytes: 2,
			},
			{ sourceId: DEFAULT_MARKETPLACE_SOURCE_ID, slug: "browser", phase: "ready" },
		]);
		expect(bystanderProgress).toEqual([]);
		await expect(raw("prepare-open-mcp-ability", "")).rejects.toThrow("slug must be a non-empty string");

		// 受管运行时可能在窗口关闭后才汇报进度：发送方已销毁时静默丢弃，不能抛错。
		requester.destroy();
		expect(() =>
			fake.world.lastProgress?.({ sourceId: DEFAULT_MARKETPLACE_SOURCE_ID, slug: "browser", phase: "failed" }),
		).not.toThrow();

		await bystander.api.removeOpenMcpRuntime("browser");
		await bystander.api.removeOpenMcpRuntime("browser", "acme");
		expect(fake.world.removedRuntimes).toEqual([`${DEFAULT_MARKETPLACE_SOURCE_ID}/browser`, "acme/browser"]);
		await expect(raw("remove-open-mcp-runtime", " ")).rejects.toThrow("slug must be a non-empty string");
	});

	it("broadcasts marketplace updates without a payload to every live window", () => {
		const first = openWindow();
		const second = openWindow();
		openWindow().destroy();
		const firstCalls: unknown[][] = [];
		const secondCalls: unknown[][] = [];
		const stopFirst = first.api.onOpenMarketplacesUpdated((...args: unknown[]) => firstCalls.push(args));
		second.api.onOpenMarketplacesUpdated((...args: unknown[]) => secondCalls.push(args));
		expect(first.listenerChannels()).toEqual(["vetta:abilities:open-marketplaces-updated"]);

		notifyMarketplaceUpdated("acme");
		expect(firstCalls).toEqual([[]]);
		expect(secondCalls).toEqual([[]]);

		stopFirst();
		expect(first.listenerChannels()).toEqual([]);
		notifyMarketplaceUpdated("acme");
		expect(firstCalls).toHaveLength(1);
		expect(secondCalls).toHaveLength(2);
	});

	it("records MCP installs only for servers in mcp.json and reports marketplace lifecycle", async () => {
		const { api } = openWindow();
		const lifecycle = (operation: string) => ({
			type: "resource.lifecycle",
			resourceKind: "mcp",
			resourceId: "browser",
			operation,
			source: "market",
		});

		await api.recordMcpInstall("ghost", "1.0.0", { origin: ORIGIN });
		await api.recordMcpInstall("browser", " ");
		expect(fake.world.ledger).toEqual({});

		await api.recordMcpInstall("browser", "1.2.0", { origin: ORIGIN, slug: "browser-use", configVersion: 2 });
		await api.recordMcpInstall("browser", "1.3.0", { origin: ORIGIN, slug: "browser-use", configVersion: 2 });
		expect(fake.world.ledger["mcp:browser"]).toEqual({
			version: "1.3.0",
			installedAt: "2026-12-31T00:00:00.000Z",
			origin: ORIGIN,
			slug: "browser-use",
			configVersion: 2,
			runtimeName: "browser",
		});
		expect(fake.world.monitor.map(({ event }) => event)).toEqual([lifecycle("installed"), lifecycle("updated")]);
		expect(fake.world.monitor[0]?.context).toEqual({
			version: "1.2.0",
			installMode: "marketplace",
			artifactKind: "snapshot-source",
			marketplaceSourceId: DEFAULT_MARKETPLACE_SOURCE_ID,
			marketplaceName: "Vetta",
			marketplaceVersion: "2026.12",
			marketplaceRepository: "vetta-org/marketplace",
			marketplaceRef: "main",
		});

		await api.recordMcpInstall("browser", "1.4.0", { origin: { kind: "server" } });
		expect(fake.world.ledger["mcp:browser"]).toMatchObject({ version: "1.4.0", origin: { kind: "server" } });
		expect(fake.world.monitor).toHaveLength(2);

		await expect(raw("record-mcp-install", 1, "1.5.0")).rejects.toThrow(
			"recordMcpInstall requires runtimeName and version strings",
		);
		await expect(api.recordMcpInstall("browser", "1.5.0", { runtimeName: "other" })).rejects.toThrow(
			"metadata.runtimeName must match runtimeName",
		);
		await expect(raw("record-mcp-install", "browser", "1.5.0", { configVersion: 0 })).rejects.toThrow(
			"configVersion must be a positive integer",
		);
		await expect(raw("record-mcp-install", "browser", "1.5.0", { origin: { kind: "gitlab" } })).rejects.toThrow(
			"origin kind is invalid",
		);
		expect(fake.world.ledger["mcp:browser"]?.version).toBe("1.4.0");
	});
});
