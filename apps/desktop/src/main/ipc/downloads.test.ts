import type { IpcRenderer, WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadEvent, DownloadItem, DownloadStartParams } from "../../preload/api-types/downloads.js";
import { createDownloadsApi } from "../../preload/apis/downloads.js";
import { DOWNLOAD_CHANNELS } from "../../shared/downloads-ipc.js";

type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown;
type EventListener = (event: unknown, ...args: unknown[]) => void;

const state = vi.hoisted(() => ({
	handlers: new Map<string, InvokeHandler>(),
	rendererListeners: new Map<string, Set<EventListener>>(),
	ops: [] as Array<{ op: string; args: unknown[] }>,
	sink: undefined as ((event: DownloadEvent) => void) | undefined,
	detached: false,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: InvokeHandler) => state.handlers.set(channel, handler),
		removeHandler: (channel: string) => state.handlers.delete(channel),
	},
}));

vi.mock("../downloads/download-service.js", () => ({
	getDesktopDownloadService: () => ({
		attachEventSink: (cb: (event: DownloadEvent) => void) => {
			state.sink = cb;
			state.detached = false;
			return () => {
				state.detached = true;
				state.sink = undefined;
			};
		},
		start: async (params: DownloadStartParams): Promise<DownloadItem> => {
			state.ops.push({ op: "start", args: [params] });
			return {
				id: "dl-1",
				url: params.url,
				filename: params.filename ?? "file.bin",
				path: "/downloads/file.bin",
				totalBytes: 100,
				receivedBytes: 0,
				status: "queued",
				createdAt: 1,
			};
		},
		pause: async (id: string) => state.ops.push({ op: "pause", args: [id] }),
		resume: async (id: string) => state.ops.push({ op: "resume", args: [id] }),
		cancel: async (id: string) => state.ops.push({ op: "cancel", args: [id] }),
		remove: async (id: string, deleteFile: boolean) => state.ops.push({ op: "remove", args: [id, deleteFile] }),
		list: async () => [],
		openFile: async (id: string) => state.ops.push({ op: "openFile", args: [id] }),
		showInFolder: async (id: string) => state.ops.push({ op: "showInFolder", args: [id] }),
		getDefaultDir: async () => "/downloads",
	}),
}));

import { registerDownloadsIpc } from "./downloads.js";

describe("downloads typed IPC contract", () => {
	beforeEach(() => {
		state.handlers.clear();
		state.rendererListeners.clear();
		state.ops.length = 0;
		state.detached = false;
		state.sink = undefined;
	});

	it("wires all download handlers, event sink, validation, and clean disposal", async () => {
		const webContents = {
			isDestroyed: () => false,
			send: (channel: string, payload: unknown) => {
				for (const listener of state.rendererListeners.get(channel) ?? []) listener({}, payload);
			},
		} as unknown as WebContents;

		const dispose = registerDownloadsIpc(webContents);
		const ipc = {
			invoke: async (channel: string, ...args: unknown[]) => {
				const handler = state.handlers.get(channel);
				if (!handler) throw new Error(`Missing handler for ${channel}`);
				return handler({}, ...args);
			},
			on: (channel: string, listener: EventListener) => {
				let set = state.rendererListeners.get(channel);
				if (!set) {
					set = new Set();
					state.rendererListeners.set(channel, set);
				}
				set.add(listener);
			},
			removeListener: (channel: string, listener: EventListener) => {
				state.rendererListeners.get(channel)?.delete(listener);
			},
		} as unknown as IpcRenderer;

		const { downloads } = createDownloadsApi(ipc);
		const events: DownloadEvent[] = [];
		const unsub = downloads.onEvent((event) => events.push(event));

		const started = await downloads.start({ url: "https://example.test/a.zip", filename: "a.zip" });
		expect(started.id).toBe("dl-1");
		await downloads.pause("dl-1");
		await downloads.resume("dl-1");
		await downloads.cancel("dl-1");
		await downloads.openFile("dl-1");
		await downloads.showInFolder("dl-1");
		await downloads.remove("dl-1", true);
		expect(await downloads.list()).toEqual([]);
		expect(await downloads.getDefaultDir()).toBe("/downloads");

		state.sink?.({ type: "removed", id: "dl-1" });
		expect(events).toEqual([{ type: "removed", id: "dl-1" }]);

		await expect(ipc.invoke(DOWNLOAD_CHANNELS.START, { url: "" })).rejects.toThrow("url must be a non-empty string");
		await expect(ipc.invoke(DOWNLOAD_CHANNELS.PAUSE, "")).rejects.toThrow("id must be a non-empty string");

		unsub();
		dispose();
		expect(state.detached).toBe(true);
		expect(state.handlers.size).toBe(0);
	});
});
