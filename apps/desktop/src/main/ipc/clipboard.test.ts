import type { IpcRenderer, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	writtenRich: [] as Array<{ text?: string; html?: string; image?: unknown }>,
	writtenImages: [] as string[],
	writtenBuffers: [] as Array<{ format: string; bytes: Uint8Array }>,
	persistedCalls: [] as Array<{ sessionId: string; images: unknown[] }>,
	readHtml: '<div data-vetta-user-message="1"><img data-vetta-clipboard-image src="data:image/png;base64,AQID"></div>',
	readText: "hello",
}));

vi.mock("electron", () => ({
	clipboard: {
		write: (payload: { text?: string; html?: string; image?: unknown }) => {
			fake.writtenRich.push(payload);
		},
		writeImage: (img: { toDataURL: () => string }) => {
			fake.writtenImages.push(img.toDataURL());
		},
		writeBuffer: (format: string, buffer: Buffer) => {
			fake.writtenBuffers.push({ format, bytes: new Uint8Array(buffer) });
		},
		readHTML: () => fake.readHtml,
		readText: () => fake.readText,
	},
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
	nativeImage: {
		createFromDataURL: (dataUrl: string) => ({
			isEmpty: () => false,
			toDataURL: () => dataUrl,
		}),
	},
}));

vi.mock("node:fs/promises", () => ({ readFile: async () => Buffer.from([1, 2, 3]) }));
vi.mock("../image-cache/image-cache-service.js", () => ({
	persistImageCache: async (sessionId: string, images: unknown[]) => {
		fake.persistedCalls.push({ sessionId, images });
		return [{ path: "C:/cache/copied.png", format: "png", sizeBytes: 3, width: 1, height: 1 }];
	},
}));

const { registerClipboardIpc } = await import("./clipboard.js");

const INVOKE_CHANNELS = [
	"vetta:clipboard:write-image",
	"vetta:clipboard:write-user-message",
	"vetta:clipboard:paste-user-message",
];

function connectRenderer() {
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({}, ...args);
	};
	const ipc = { invoke } as unknown as IpcRenderer;
	return { api: createSystemApi(ipc, {} as WebUtils).clipboard, invoke };
}

describe("clipboard preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.writtenRich = [];
		fake.writtenImages = [];
		fake.writtenBuffers = [];
		fake.persistedCalls = [];
		dispose = registerClipboardIpc();
	});

	afterEach(() => {
		dispose();
	});

	it("registers all clipboard channels and removes them cleanly on teardown", () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);

		dispose = registerClipboardIpc();
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
	});

	it("validates and forwards image writes and rich user-message clipboard operations", async () => {
		const { api, invoke } = connectRenderer();

		await expect(invoke("vetta:clipboard:write-image", 123)).rejects.toThrow("Invalid image data URL");
		await api.writeImage("data:image/png;base64,AQID");
		if (process.platform === "darwin") {
			expect(fake.writtenBuffers).toEqual([{ format: "public.png", bytes: new Uint8Array([1, 2, 3]) }]);
		} else {
			expect(fake.writtenImages).toEqual(["data:image/png;base64,AQID"]);
		}

		await expect(
			invoke("vetta:clipboard:write-user-message", { text: "hello", images: ["not-an-image"] }),
		).rejects.toThrow("Invalid user message clipboard request");

		await api.writeUserMessage({
			text: "hello",
			images: [{ kind: "data-url", dataUrl: "data:image/png;base64,AQID" }],
		});
		expect(fake.writtenRich).toEqual([
			{
				text: "hello",
				html: expect.stringContaining('data-vetta-user-message="1"'),
				image: expect.objectContaining({ isEmpty: expect.any(Function) }),
			},
		]);

		await expect(api.pasteUserMessage("session-1")).resolves.toEqual({
			text: "hello",
			images: [{ path: "C:/cache/copied.png", format: "png", sizeBytes: 3, width: 1, height: 1 }],
		});
		expect(fake.persistedCalls).toEqual([
			{
				sessionId: "session-1",
				images: [expect.objectContaining({ data: "AQID", mimeType: "image/png" })],
			},
		]);
		await expect(invoke("vetta:clipboard:paste-user-message", "")).rejects.toThrow(
			"Invalid clipboard image cache session",
		);
	});
});
