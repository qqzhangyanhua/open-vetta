// @vitest-environment jsdom

import type { InstalledPlugin, McpServerConfigData, OpenMarketplaceMcpRuntimeProgress } from "@preload/api";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpSettingsModel } from "../../settings/components/useMcpSettingsModel";
import type { McpAbility, PluginAbility } from "../types";

vi.mock("@shared/i18n", () => ({ i18n: { t: (key: string) => key } }));
const toasts = vi.hoisted(() => [] as unknown[]);
vi.mock("@shared/store/toast-atoms", () => ({
	showToast: (payload: unknown) => {
		toasts.push(payload);
	},
}));

const { useAbilityActions } = await import("./useAbilityActions");

function githubMcpAbility(): McpAbility {
	return {
		type: "mcp",
		id: "github:official:mcp:demo-mcp",
		slug: "demo-mcp",
		serverName: "demo-mcp",
		origin: {
			kind: "github-marketplace",
			sourceId: "official",
			marketplace: "official",
			marketplaceVersion: "2026.08.1",
			repository: "https://github.com/example/abilities",
		},
		market: {
			type: "mcp",
			slug: "demo-mcp",
			name: "Demo MCP",
			description: "Managed MCP",
			version: "1.0.0",
			configVersion: 2,
			icon: "",
			config: { mcp: { command: String.raw`\${VETTA_MCP_EXECUTABLE}` } },
		} as unknown as McpAbility["market"],
		preset: {
			id: "github:official:mcp:demo-mcp",
			name: "demo-mcp",
			displayName: "Demo MCP",
			description: "Managed MCP",
			config: { command: String.raw`\${VETTA_MCP_EXECUTABLE}` },
		},
		installConflictIds: [],
		readonly: false,
	} as unknown as McpAbility;
}

function createMcpModel(overrides?: Partial<McpSettingsModel>) {
	const addedBuiltins: Array<{ preset: unknown; meta: unknown }> = [];
	const deletedServers: string[] = [];
	const model = {
		onAddBuiltinServer: async (preset: unknown, meta: unknown) => {
			addedBuiltins.push({ preset, meta });
			return "installed" as const;
		},
		onAddRemoteServer: async () => undefined,
		onDeleteServer: async (serverName: string) => {
			deletedServers.push(serverName);
		},
		...overrides,
	} as McpSettingsModel;
	return { model, addedBuiltins, deletedServers };
}

function githubPluginAbility(installed: boolean): PluginAbility {
	return {
		type: "plugin",
		id: "github:official:plugin:demo-plugin",
		slug: "demo-plugin",
		title: "Demo plugin",
		version: "2.0.0",
		installed,
		permissions: [],
		grantedPermissions: [],
		commands: [],
		grantedCommands: [],
		origin: {
			kind: "github-marketplace",
			sourceId: "official",
			marketplace: "official",
			marketplaceVersion: "2026.09.1",
			repository: "https://github.com/example/abilities",
		},
	} as unknown as PluginAbility;
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
	let resolve!: () => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<void>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
}

describe("useAbilityActions managed MCP wiring", () => {
	let progressHandler: ((progress: OpenMarketplaceMcpRuntimeProgress) => void) | undefined;
	let preparedMcpCalls: Array<{ slug: string; sourceId?: string }>;
	let removedMcpCalls: Array<{ slug: string; sourceId?: string }>;
	let reloadedPlugins: string[];

	beforeEach(() => {
		toasts.length = 0;
		progressHandler = undefined;
		preparedMcpCalls = [];
		removedMcpCalls = [];
		reloadedPlugins = [];
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				abilities: {
					onMcpRuntimeProgress: (handler: (progress: OpenMarketplaceMcpRuntimeProgress) => void) => {
						progressHandler = handler;
						return () => {
							progressHandler = undefined;
						};
					},
					prepareOpenMcpAbility: async (slug: string, sourceId?: string) => {
						preparedMcpCalls.push({ slug, sourceId });
						return {
							command: "C:/Users/test/.vetta/abilities/mcp/demo/runtime/versions/1.0.0/demo.exe",
							args: ["--stdio"],
						};
					},
					removeOpenMcpRuntime: async (slug: string, sourceId?: string) => {
						removedMcpCalls.push({ slug, sourceId });
					},
					installOpenAbility: async () => undefined,
				},
				plugins: {
					applySetup: async () => ({ id: "demo-plugin" }) as InstalledPlugin,
					reload: async (id: string) => {
						reloadedPlugins.push(id);
						return { id: "demo-plugin" } as InstalledPlugin;
					},
				},
			},
		});
	});

	it("surfaces runtime download progress while preparation is in flight", async () => {
		let resolvePrepare!: (config: { command: string; args: string[] }) => void;
		window.vetta.abilities.prepareOpenMcpAbility = () =>
			new Promise<McpServerConfigData>((resolve) => {
				resolvePrepare = resolve;
			});
		const item = githubMcpAbility();
		const { result } = renderHook(() => useAbilityActions({ mcp: createMcpModel().model, refresh: () => {} }));

		act(() => result.current.install(item));
		await waitFor(() => expect(progressHandler).toBeDefined());
		act(() =>
			progressHandler?.({
				sourceId: "official",
				slug: "demo-mcp",
				phase: "downloading",
				downloadedBytes: 50,
				totalBytes: 100,
			}),
		);
		expect(result.current.operationProgressById.get(item.id)).toMatchObject({
			phase: "downloading",
			downloadedBytes: 50,
			totalBytes: 100,
		});
		await act(async () => resolvePrepare({ command: "/runtime/demo", args: [] }));
		await waitFor(() => expect(result.current.operationById.has(item.id)).toBe(false));
	});

	it("prepares a GitHub MCP runtime before handing its resolved config to the setup flow", async () => {
		const { model: mcp, addedBuiltins } = createMcpModel();
		let refreshCount = 0;
		const item = githubMcpAbility();
		const { result } = renderHook(() =>
			useAbilityActions({
				mcp,
				refresh: () => {
					refreshCount += 1;
				},
			}),
		);

		act(() => result.current.install(item));

		await waitFor(() => expect(addedBuiltins).toHaveLength(1));
		expect(preparedMcpCalls).toEqual([{ slug: "demo-mcp", sourceId: "official" }]);
		expect(addedBuiltins).toEqual([
			{
				preset: expect.objectContaining({
					config: {
						command: "C:/Users/test/.vetta/abilities/mcp/demo/runtime/versions/1.0.0/demo.exe",
						args: ["--stdio"],
					},
				}),
				meta: expect.objectContaining({ abilityVersion: "1.0.0", runtimeName: "demo-mcp" }),
			},
		]);
		expect(refreshCount).toBeGreaterThanOrEqual(1);
	});

	it("removes the server config before cleaning managed runtime files", async () => {
		const order: string[] = [];
		const { model: mcp } = createMcpModel({
			onDeleteServer: async (serverName) => {
				order.push(`delete:${serverName}`);
			},
		});
		window.vetta.abilities.removeOpenMcpRuntime = async (slug: string, sourceId?: string) => {
			removedMcpCalls.push({ slug, sourceId });
			order.push(`removeRuntime:${slug}:${sourceId ?? ""}`);
		};
		const item = githubMcpAbility();
		const { result } = renderHook(() => useAbilityActions({ mcp, refresh: () => {} }));

		act(() => result.current.uninstall(item));

		await waitFor(() => expect(removedMcpCalls).toHaveLength(1));
		expect(order).toEqual(["delete:demo-mcp", "removeRuntime:demo-mcp:official"]);
	});

	it("updates an installed plugin without requesting a redundant reload", async () => {
		const install = deferred();
		window.vetta.abilities.installOpenAbility = () => install.promise;
		let refreshCount = 0;
		const item = githubPluginAbility(true);
		const { result } = renderHook(() =>
			useAbilityActions({
				mcp: createMcpModel().model,
				refresh: () => {
					refreshCount += 1;
				},
			}),
		);

		act(() => result.current.install(item));
		expect(result.current.operationById.get(item.id)).toBe("updating");
		expect(result.current.busyIds.has(item.id)).toBe(true);

		await act(async () => install.resolve());
		await waitFor(() => expect(result.current.operationById.has(item.id)).toBe(false));
		expect(reloadedPlugins).toEqual([]);
		expect(refreshCount).toBe(1);
		expect(toasts).toEqual([
			{
				variant: "success",
				message: "abilities:message.updatedAndReloaded",
			},
		]);
		expect(result.current.permissionPromptSlug).toBeNull();
	});

	it("keeps first-time plugin setup separate and does not reload a fresh install", async () => {
		const item = githubPluginAbility(false);
		window.vetta.plugins.listAll = async () => [{ id: "demo-plugin", enabled: false } as InstalledPlugin];
		const { result } = renderHook(() => useAbilityActions({ mcp: createMcpModel().model, refresh: () => {} }));

		act(() => result.current.install(item));

		await waitFor(() => expect(result.current.permissionPromptSlug).toBe("demo-plugin"));
		expect(result.current.pendingPluginSetup?.plugin?.id).toBe("demo-plugin");
		expect(reloadedPlugins).toEqual([]);
		expect(toasts).toEqual([]);
	});

	it("pauses an update when the new manifest changes permissions", async () => {
		const item = {
			...githubPluginAbility(true),
			permissions: ["storage.read"],
			grantedPermissions: ["storage.read"],
			commands: ["old.command"],
			grantedCommands: ["old.command"],
		} as PluginAbility;
		window.vetta.plugins.listAll = async () => [
			{
				id: "demo-plugin",
				permissions: ["storage.read", "network.fetch"],
				grantedPermissions: ["storage.read"],
				declaredCommands: ["old.command", "new.command"],
				grantedCommandNames: ["old.command"],
				pendingVersion: "2.0.0",
				enabled: true,
			} as unknown as InstalledPlugin,
		];
		const { result } = renderHook(() => useAbilityActions({ mcp: createMcpModel().model, refresh: () => {} }));

		act(() => result.current.install(item));

		await waitFor(() => expect(result.current.permissionPromptSlug).toBe("demo-plugin"));
		expect(result.current.pendingPluginSetup?.permissionChanges).toEqual({
			added: ["network.fetch"],
			removed: [],
			retained: ["storage.read"],
		});
		expect(reloadedPlugins).toEqual([]);
	});

	it("reports a manual reload failure without claiming the plugin was reloaded", async () => {
		window.vetta.plugins.reload = async () => {
			throw new Error("reload failed");
		};
		let refreshCount = 0;
		const item = githubPluginAbility(true);
		const { result } = renderHook(() =>
			useAbilityActions({
				mcp: createMcpModel().model,
				refresh: () => {
					refreshCount += 1;
				},
			}),
		);

		act(() => result.current.reloadPlugin(item));

		await waitFor(() => expect(result.current.error).toBe("reload failed"));
		expect(result.current.operationById.has(item.id)).toBe(false);
		expect(refreshCount).toBe(1);
		expect(toasts).toEqual([]);
	});

	it("accepts a manual reload bridge abort when the requested plugin version is already active", async () => {
		const item = githubPluginAbility(true);
		window.vetta.plugins.reload = async () => {
			throw new Error("Error invoking remote method 'vetta:plugins:reload': AbortError: This operation was aborted");
		};
		window.vetta.plugins.listAll = async () => [
			{
				id: "demo-plugin",
				version: "2.0.0",
				activeVersion: "2.0.0",
				pendingVersion: undefined,
				permissions: [],
				grantedPermissions: [],
				declaredCommands: [],
				grantedCommandNames: [],
			} as unknown as InstalledPlugin,
		];
		const { result } = renderHook(() => useAbilityActions({ mcp: createMcpModel().model, refresh: () => {} }));

		act(() => result.current.reloadPlugin(item));

		await waitFor(() => expect(result.current.operationById.has(item.id)).toBe(false));
		expect(result.current.error).toBeNull();
		expect(toasts).toEqual([
			{
				variant: "success",
				message: "abilities:message.reloaded",
			},
		]);
	});
});
