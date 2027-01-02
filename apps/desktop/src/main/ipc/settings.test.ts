import type { Transport } from "@vetta/ai";
import type { IpcRenderer, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PresetModelsResult, PresetProvidersResult } from "../../preload/api-types/models.js";
import { createSystemApi } from "../../preload/apis/system.js";
import { registerSettingsIpc } from "./settings.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	settingsDoc: {} as Record<string, unknown>,
	transport: "sse" as Transport,
	watcherStopped: 0,
	magpieMigrationStarted: 0,
	magpieNotice: { defaultModelCleared: true, noProvidersLeft: false } as {
		defaultModelCleared: boolean;
		noProvidersLeft: boolean;
	} | null,
	presetsResult: { providers: [], catalogSource: "snapshot" } as PresetProvidersResult,
	refreshModelCalls: [] as Array<{ providerId: string; apiKey?: string; baseUrl?: string }>,
	refreshModelResult: { models: [{ id: "deepseek-chat" }] } as PresetModelsResult,
	refreshCatalogResult: { ok: true, elapsedMs: 42, modelCount: 10 },
}));

vi.mock("electron", () => ({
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

vi.mock("../agent-settings/settings-document-store.js", () => ({
	readAgentSettingsDocument: () => ({ ...fake.settingsDoc }),
	updateAgentSettingsDocument: (mutate: (settings: Record<string, unknown>) => void) => {
		mutate(fake.settingsDoc);
	},
}));

vi.mock("../agent-settings/model-transport-settings.js", () => ({
	getModelTransport: () => fake.transport,
	setModelTransport: (value: unknown) => {
		if (value !== "sse" && value !== "websocket" && value !== "auto") {
			throw new Error(`Invalid model transport: ${String(value)}`);
		}
		fake.transport = value;
		return value;
	},
}));

vi.mock("../models/magpie-handover.js", () => ({
	startLegacyMagpieMigration: () => {
		fake.magpieMigrationStarted += 1;
	},
	takeMagpieHandoverNotice: () => {
		const notice = fake.magpieNotice;
		fake.magpieNotice = null;
		return notice;
	},
}));

vi.mock("../models/model-settings-host.js", () => ({
	startModelsConfigWatcher: () => () => {
		fake.watcherStopped += 1;
	},
}));

vi.mock("../models/presets/sync.js", () => ({
	listPresetProviders: async () => fake.presetsResult,
	refreshPresetCatalog: async () => fake.refreshCatalogResult,
	refreshPresetModels: async (providerId: string, apiKey?: string, baseUrl?: string) => {
		fake.refreshModelCalls.push({ providerId, apiKey, baseUrl });
		return fake.refreshModelResult;
	},
}));

const INVOKE_CHANNELS = [
	"vetta:settings:get-model-transport",
	"vetta:settings:set-model-transport",
	"vetta:models:list-presets",
	"vetta:models:refresh-preset-models",
	"vetta:models:refresh-preset-catalog",
	"vetta:models:take-magpie-handover-notice",
];

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	const api = createSystemApi(ipc, {} as WebUtils);
	return { settings: api.settings, models: api.models, invoke };
}

describe("settings preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.settingsDoc = { serverUrl: "https://legacy.example", theme: "dark" };
		fake.transport = "sse";
		fake.watcherStopped = 0;
		fake.magpieMigrationStarted = 0;
		fake.magpieNotice = { defaultModelCleared: true, noProvidersLeft: false };
		fake.refreshModelCalls = [];
		dispose = registerSettingsIpc();
	});

	afterEach(() => {
		dispose();
	});

	it("cleans legacy serverUrl, starts magpie migration, and registers/disposes all channels", () => {
		expect(fake.settingsDoc).toEqual({ theme: "dark" });
		expect(fake.magpieMigrationStarted).toBe(1);
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);
		expect(fake.watcherStopped).toBe(1);

		dispose = registerSettingsIpc();
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
	});

	it("forwards model transport, preset queries, catalog refresh, and one-shot magpie handover notice", async () => {
		const { settings, models } = connectRenderer();

		expect(await settings.getModelTransport()).toBe("sse");
		expect(await settings.setModelTransport("websocket")).toBe("websocket");
		expect(await settings.getModelTransport()).toBe("websocket");

		expect(await models.listPresets()).toEqual(fake.presetsResult);
		expect(await models.refreshPresetModels(" deepseek ", "sk-test", "https://api.deepseek.com")).toEqual(
			fake.refreshModelResult,
		);
		expect(fake.refreshModelCalls).toEqual([
			{ providerId: "deepseek", apiKey: "sk-test", baseUrl: "https://api.deepseek.com" },
		]);
		expect(await models.refreshPresetCatalog()).toEqual(fake.refreshCatalogResult);

		expect(await models.takeMagpieHandoverNotice()).toEqual({
			defaultModelCleared: true,
			noProvidersLeft: false,
		});
		expect(await models.takeMagpieHandoverNotice()).toBeNull();
	});

	it("validates malformed providerId and model transport arguments", async () => {
		const { invoke } = connectRenderer();

		await expect(invoke("vetta:settings:set-model-transport", "grpc")).rejects.toThrow(
			"Invalid model transport: grpc",
		);
		expect(await invoke("vetta:models:refresh-preset-models", "   ", 123, null)).toEqual({
			models: [],
			error: { code: "unknown-provider", params: { provider: "   " } },
		});
		expect(fake.refreshModelCalls).toEqual([]);
	});
});
