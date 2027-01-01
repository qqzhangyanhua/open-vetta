import type { IpcRenderer } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryApi } from "../../preload/apis/memory.js";
import type {
	GenerateGlobalMemoryResult,
	GlobalMemoryEntry,
	MemoryModelChoice,
	SetMemoryPinnedInput,
	UpdateMemoryEntry,
} from "../../shared/memory.js";
import { type MemoryIpcService, registerMemoryIpc } from "./memory.js";

const bridge = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>() }));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
			bridge.handlers.set(channel, handler),
		removeHandler: (channel: string) => bridge.handlers.delete(channel),
	},
}));

describe("memory preload/main contract", () => {
	let teardown: (() => void) | undefined;
	afterEach(() => {
		teardown?.();
		bridge.handlers.clear();
	});

	function install(service: MemoryIpcService) {
		teardown = registerMemoryIpc(service);
		return createMemoryApi({
			invoke: async (channel: string, ...args: unknown[]) => bridge.handlers.get(channel)?.({}, ...args),
		} as unknown as IpcRenderer).memory;
	}

	function serviceWith(
		overrides: Partial<MemoryIpcService> & Pick<MemoryIpcService, "listGlobal" | "generate" | "save">,
	): MemoryIpcService {
		return {
			getReadEnabled: vi.fn(async () => true),
			setReadEnabled: vi.fn(async (enabled: boolean) => enabled),
			getProjectReadEnabled: vi.fn(async () => true),
			setProjectReadEnabled: vi.fn(async (enabled: boolean) => enabled),
			listProjects: vi.fn(async () => []),
			updateEntry: vi.fn(async () => undefined),
			deleteEntry: vi.fn(async () => undefined),
			getModelOverride: vi.fn(async () => null),
			setModelOverride: vi.fn(async () => undefined),
			listModels: vi.fn(async () => [] as MemoryModelChoice[]),
			setPinned: vi.fn(
				async (input: SetMemoryPinnedInput): Promise<GlobalMemoryEntry> => ({
					id: input.id,
					text: "unused",
					category: "other",
					recordedAt: "2026-10-28",
				}),
			),
			listKnownProjects: vi.fn(async () => []),
			deleteOrphanedProjectMemory: vi.fn(async () => []),
			reattachOrphanedProjectMemory: vi.fn(async () => []),
			...overrides,
		};
	}

	it("forwards a valid generate and save, and rejects invalid payloads before the service", async () => {
		const saved: GlobalMemoryEntry[] = [
			{
				id: "11111111-1111-4111-8111-111111111111",
				text: "住在昆山",
				category: "location",
				recordedAt: "2026-10-28",
			},
		];
		const generated: GenerateGlobalMemoryResult = {
			status: "candidates",
			candidates: [
				{ id: "22222222-2222-4222-8222-222222222222", text: "住在昆山", category: "location", scope: "global" },
			],
		};
		const generateRequests: string[] = [];
		const saveRequests: unknown[] = [];
		const projectReadWrites: boolean[] = [];
		const modelWrites: (string | null)[] = [];
		const service = serviceWith({
			listGlobal: vi.fn(async () => saved),
			generate: async (runtimeId) => {
				generateRequests.push(runtimeId);
				return generated;
			},
			save: async (candidates) => {
				saveRequests.push(candidates);
				return saved;
			},
			setProjectReadEnabled: async (enabled) => {
				projectReadWrites.push(enabled);
				return enabled;
			},
			getModelOverride: vi.fn(async () => null),
			setModelOverride: async (modelKey) => {
				modelWrites.push(modelKey);
				if (modelKey === "not-a-model") throw new Error("memory:invalid-model");
			},
			listModels: vi.fn(
				async () => [{ modelKey: "openai/memory-model", label: "Memory Model" }] as MemoryModelChoice[],
			),
		});
		const api = install(service);

		expect(await api.listGlobal()).toEqual(saved);
		expect(await api.generate("runtime-1")).toEqual(generated);
		await expect(api.generate("   ")).rejects.toThrow();
		await expect(api.generate("x".repeat(257))).rejects.toThrow();
		expect(generateRequests).toEqual(["runtime-1"]);

		expect(await api.save([{ text: "住在昆山", category: "location" }])).toEqual(saved);
		expect(await api.listProjects()).toEqual([]);
		expect(await api.getProjectReadEnabled()).toBe(true);
		expect(await api.setProjectReadEnabled(false)).toBe(false);
		expect(projectReadWrites).toEqual([false]);
		expect(await api.save([{ text: "这个仓库用 bun", category: "work", scope: "project" }])).toEqual(saved);
		expect(
			await api.save([
				{ text: "搬到上海", category: "location", replacesId: "33333333-3333-4333-8333-333333333333" },
			]),
		).toEqual(saved);
		const saveUnknown = api.save as (value: unknown) => Promise<GlobalMemoryEntry[]>;
		await expect(saveUnknown([{ text: "这个仓库用 bun", category: "work", scope: "workspace" }])).rejects.toThrow(
			"memory:invalid-candidates",
		);
		await expect(api.save([{ text: "  ", category: "location" }])).rejects.toThrow("memory:invalid-candidates");
		await expect(saveUnknown([{ text: "住在昆山", category: "project" }])).rejects.toThrow(
			"memory:invalid-candidates",
		);
		await expect(api.save([{ text: "搬到上海", category: "location", replacesId: "not-a-uuid" }])).rejects.toThrow(
			"memory:invalid-candidates",
		);
		expect(saveRequests).toEqual([
			[{ text: "住在昆山", category: "location" }],
			[{ text: "这个仓库用 bun", category: "work", scope: "project" }],
			[{ text: "搬到上海", category: "location", replacesId: "33333333-3333-4333-8333-333333333333" }],
		]);

		expect(await api.getModelOverride()).toBeNull();
		expect(await api.listModels()).toEqual([{ modelKey: "openai/memory-model", label: "Memory Model" }]);
		await expect(api.setModelOverride("not-a-model")).rejects.toThrow("memory:invalid-model");
		await api.setModelOverride(null);
		await expect(api.setModelOverride(1 as unknown as string)).rejects.toThrow("memory:invalid-model");
		expect(modelWrites).toEqual(["not-a-model", null]);

		teardown?.();
		expect(bridge.handlers.size).toBe(0);
	});

	it("forwards an entry update and delete, and rejects an invalid entry before the service", async () => {
		const updates: UpdateMemoryEntry[] = [];
		const deletedIds: string[] = [];
		const service = serviceWith({
			listGlobal: vi.fn(async () => []),
			generate: vi.fn(),
			save: vi.fn(),
			updateEntry: async (input) => {
				updates.push(input);
			},
			deleteEntry: async (id) => {
				deletedIds.push(id);
			},
		});
		const api = install(service);
		const update = {
			id: "11111111-1111-4111-8111-111111111111",
			text: "住在苏州",
			category: "family" as const,
			scope: "project" as const,
			projectPath: "/tmp/alpha",
		};
		await api.updateEntry(update);
		await expect(api.updateEntry({ ...update, id: "not-a-uuid" })).rejects.toThrow("memory:invalid-entry");
		await expect(api.updateEntry({ ...update, text: "  " })).rejects.toThrow("memory:invalid-entry");
		await expect(api.updateEntry({ ...update, scope: "project", projectPath: undefined })).rejects.toThrow(
			"memory:invalid-entry",
		);
		expect(updates).toEqual([update]);

		await api.deleteEntry(update.id);
		await expect(api.deleteEntry("not-a-uuid")).rejects.toThrow("memory:invalid-entry");
		expect(deletedIds).toEqual([update.id]);
	});

	it("forwards the read switch and rejects a non-boolean before the service", async () => {
		let stored = true;
		const readWrites: boolean[] = [];
		const service = serviceWith({
			listGlobal: vi.fn(async () => []),
			generate: vi.fn(),
			save: vi.fn(),
			getReadEnabled: async () => stored,
			setReadEnabled: async (enabled) => {
				readWrites.push(enabled);
				stored = enabled;
				return stored;
			},
		});
		const api = install(service);
		expect(await api.getReadEnabled()).toBe(true);
		expect(await api.setReadEnabled(false)).toBe(false);
		expect(await api.getReadEnabled()).toBe(false);
		await expect(api.setReadEnabled("no" as unknown as boolean)).rejects.toThrow();
		expect(await api.getReadEnabled()).toBe(false);
		expect(readWrites).toEqual([false]);
	});

	it("forwards a pin toggle and rejects a bad payload before the service", async () => {
		const entry: GlobalMemoryEntry = {
			id: "11111111-1111-4111-8111-111111111111",
			text: "住在昆山",
			category: "location",
			recordedAt: "2026-10-28",
			pinned: true,
		};
		const pinRequests: SetMemoryPinnedInput[] = [];
		const service = serviceWith({
			listGlobal: vi.fn(async () => []),
			generate: vi.fn(),
			save: vi.fn(),
			setPinned: async (input) => {
				pinRequests.push(input);
				return entry;
			},
		});
		const api = install(service);
		expect(await api.setPinned({ id: entry.id, scope: "global", pinned: true })).toEqual(entry);
		expect(await api.setPinned({ id: entry.id, scope: "project", projectPath: "/tmp/alpha", pinned: false })).toEqual(
			entry,
		);
		await expect(api.setPinned({ id: "not-a-uuid", scope: "global", pinned: true })).rejects.toThrow();
		await expect(api.setPinned({ id: entry.id, scope: "workspace" as "global", pinned: true })).rejects.toThrow();
		await expect(
			api.setPinned({ id: entry.id, scope: "global", pinned: "yes" as unknown as boolean }),
		).rejects.toThrow();
		expect(pinRequests).toEqual([
			{ id: entry.id, scope: "global", pinned: true },
			{ id: entry.id, scope: "project", projectPath: "/tmp/alpha", pinned: false },
		]);
	});

	it("forwards orphan delete and reattach, and rejects a bad payload before the service", async () => {
		const projects = [
			{
				path: "/tmp/gone",
				kind: "local" as const,
				orphaned: true,
				entries: [],
			},
		];
		const orphanDeletes: unknown[] = [];
		const reattachments: unknown[] = [];
		const listKnownProjects = vi.fn(async () => [{ path: "/tmp/live", kind: "local" as const }]);
		const service = serviceWith({
			listGlobal: vi.fn(async () => []),
			generate: vi.fn(),
			save: vi.fn(),
			listKnownProjects,
			deleteOrphanedProjectMemory: async (input) => {
				orphanDeletes.push(input);
				return projects;
			},
			reattachOrphanedProjectMemory: async (input) => {
				reattachments.push(input);
				return projects;
			},
		});
		const api = install(service);
		const entryId = "11111111-1111-4111-8111-111111111111";

		expect(await api.listKnownProjects()).toEqual([{ path: "/tmp/live", kind: "local" }]);
		expect(await api.deleteOrphanedProjectMemory({ path: "/tmp/gone" })).toEqual(projects);
		expect(await api.deleteOrphanedProjectMemory({ path: " /tmp/gone ", entryId })).toEqual(projects);
		await expect(api.deleteOrphanedProjectMemory({ path: "  " })).rejects.toThrow("memory:store-rejected");
		await expect(api.deleteOrphanedProjectMemory({ path: "/tmp/gone", entryId: "nope" })).rejects.toThrow(
			"memory:store-rejected",
		);
		expect(orphanDeletes).toEqual([{ path: "/tmp/gone" }, { path: "/tmp/gone", entryId }]);

		expect(await api.reattachOrphanedProjectMemory({ path: "/tmp/gone", targetPath: "/tmp/live", entryId })).toEqual(
			projects,
		);
		const reattachUnknown = api.reattachOrphanedProjectMemory as (value: unknown) => Promise<unknown>;
		await expect(reattachUnknown({ path: "/tmp/gone" })).rejects.toThrow("memory:store-rejected");
		expect(reattachments).toEqual([{ path: "/tmp/gone", targetPath: "/tmp/live", entryId }]);
	});
});
