import type { IpcRenderer, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";
import { registerMediaIpc } from "./media.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	received: [] as unknown[],
	removedIds: [] as string[],
	previewChecked: [] as string[],
	providers: [{ id: "builtin-image", label: "Builtin", modalities: ["image"] as const }],
	customList: [
		{
			id: "c1",
			name: "Custom",
			baseUrl: "https://x/v1",
			models: [{ id: "m1", supportsTextToImage: true, supportsImageToImage: false }],
			hasApiKey: true,
		},
	],
	audioMetadata: {
		common: {
			title: "Track 1",
			artist: "Vetta",
			picture: [{ format: "image/png", data: Uint8Array.from([1, 2, 3]) }],
		},
	} as {
		common: { title?: string; artist?: string; picture?: Array<{ format: string; data: Uint8Array }> };
	} | null,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, listener: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			fake.handlers.set(channel, listener);
		},
		removeHandler: (channel: string) => fake.handlers.delete(channel),
	},
}));

vi.mock("music-metadata", () => ({
	parseFile: async () => {
		if (!fake.audioMetadata) throw new Error("corrupt audio");
		return fake.audioMetadata;
	},
}));

vi.mock("../capabilities/media-providers.js", () => ({
	getDesktopMediaRuntime: () => ({
		providers: {
			listProviders: () => fake.providers,
		},
		customImageProviders: {
			list: () => fake.customList,
			save: (input: unknown) => {
				fake.received.push(input);
				return input;
			},
			remove: (id: string) => {
				fake.removedIds.push(id);
			},
			fetchModels: async (request: unknown) => {
				fake.received.push(request);
				return request;
			},
		},
	}),
}));

vi.mock("./fs.js", () => ({
	assertPathReadableForPreview: (filePath: string) => {
		fake.previewChecked.push(filePath);
	},
}));

const INVOKE_CHANNELS = [
	"vetta:media:list-providers",
	"vetta:media:audio-metadata",
	"vetta:media:custom-image-providers:list",
	"vetta:media:custom-image-providers:save",
	"vetta:media:custom-image-providers:remove",
	"vetta:media:custom-image-providers:fetch-models",
];

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	return { api: createSystemApi(ipc, {} as WebUtils).media, invoke };
}

describe("media preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.received = [];
		fake.removedIds = [];
		fake.previewChecked = [];
		fake.audioMetadata = {
			common: {
				title: "Track 1",
				artist: "Vetta",
				picture: [{ format: "image/png", data: Uint8Array.from([1, 2, 3]) }],
			},
		};
		dispose = registerMediaIpc();
	});

	afterEach(() => {
		dispose();
	});

	it("registers all media channels and removes them cleanly on teardown", () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);

		dispose = registerMediaIpc();
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
	});

	it("forwards provider listing, custom image provider mutations, and audio metadata parsing", async () => {
		const { api } = connectRenderer();
		const models = [
			{ id: "a", supportsTextToImage: true, supportsImageToImage: false },
			{ id: "b", supportsTextToImage: false, supportsImageToImage: true },
		];

		expect(await api.listProviders()).toEqual(fake.providers);
		expect(await api.customImageProviders.list()).toEqual(fake.customList);
		expect(
			await api.customImageProviders.save({
				name: "n",
				baseUrl: "https://x/v1",
				models,
				apiKey: "k",
			}),
		).toEqual({
			name: "n",
			baseUrl: "https://x/v1",
			models,
			apiKey: "k",
		});
		await api.customImageProviders.remove("c1");
		expect(fake.removedIds).toEqual(["c1"]);
		expect(await api.customImageProviders.fetchModels({ id: "c1", baseUrl: "https://x/v1" })).toEqual({
			id: "c1",
			baseUrl: "https://x/v1",
		});

		expect(await api.getAudioMetadata("/music/song.mp3")).toEqual({
			title: "Track 1",
			artist: "Vetta",
			coverDataUrl: "data:image/png;base64,AQID",
		});
		expect(fake.previewChecked).toEqual(["/music/song.mp3"]);

		fake.audioMetadata = null;
		expect(await api.getAudioMetadata("/music/bad.mp3")).toEqual({});
	});

	it("strips extra fields and rejects malformed input before reaching media runtime", async () => {
		const { invoke } = connectRenderer();

		expect(
			await invoke("vetta:media:custom-image-providers:save", {
				name: "n",
				baseUrl: "https://x/v1",
				models: [{ id: "a", supportsTextToImage: true, supportsImageToImage: false }],
				apiKey: "k",
				extra: 1,
			}),
		).toEqual({
			name: "n",
			baseUrl: "https://x/v1",
			models: [{ id: "a", supportsTextToImage: true, supportsImageToImage: false }],
			apiKey: "k",
		});
		fake.received = [];

		await expect(
			invoke("vetta:media:custom-image-providers:save", { name: "n", baseUrl: "https://x/v1", model: "a" }),
		).rejects.toThrow(/Invalid/);
		await expect(
			invoke("vetta:media:custom-image-providers:save", { name: "n", baseUrl: "https://x/v1", models: [{ id: 1 }] }),
		).rejects.toThrow(/Invalid/);
		await expect(invoke("vetta:media:custom-image-providers:remove", "")).rejects.toThrow("Invalid id");
		await expect(invoke("vetta:media:custom-image-providers:fetch-models", { apiKey: "k" })).rejects.toThrow(
			/Invalid/,
		);
		await expect(invoke("vetta:media:audio-metadata", "  ")).rejects.toThrow("Invalid filePath");
		expect(fake.received).toEqual([]);
	});
});
