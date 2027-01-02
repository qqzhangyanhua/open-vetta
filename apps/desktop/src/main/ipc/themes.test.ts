import type { IpcRenderer, IpcRendererEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopThemePackage, DesktopThemeStorageChangedEvent } from "../../preload/api-types/themes.js";
import { createThemesApi } from "../../preload/apis/themes.js";
import type { ThemeStorageJson } from "../../shared/theme-storage.js";
import { registerThemesIpc } from "./themes.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: IpcRendererEvent, ...args: unknown[]) => void;

interface FakeWindow {
	destroyed: boolean;
	isDestroyed(): boolean;
	readonly webContents: { send(channel: string, ...args: unknown[]): void };
}

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	windows: [] as FakeWindow[],
	themes: [] as DesktopThemePackage[],
	storage: new Map<string, Record<string, ThemeStorageJson>>(),
}));

vi.mock("electron", () => ({
	BrowserWindow: {
		getAllWindows: () => fake.windows,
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
}));

vi.mock("../themes/theme-store.js", () => ({
	listThemes: () => fake.themes,
}));

vi.mock("../capabilities/capability-host.js", () => ({
	getDesktopCapabilityHost: () => ({
		adapters: {
			theme: {
				getStorage: async (themeId: string) => ({ ...(fake.storage.get(themeId) ?? {}) }),
				setStorage: async (themeId: string, key: string, value: ThemeStorageJson) => {
					const next = { ...(fake.storage.get(themeId) ?? {}), [key]: value };
					fake.storage.set(themeId, next);
					return { ...next };
				},
				removeStorage: async (themeId: string, key: string) => {
					const next = { ...(fake.storage.get(themeId) ?? {}) };
					delete next[key];
					fake.storage.set(themeId, next);
					return { ...next };
				},
				clearStorage: async (themeId: string) => {
					fake.storage.set(themeId, {});
					return {};
				},
			},
		},
	}),
}));

const INVOKE_CHANNELS = [
	"vetta:themes:list",
	"vetta:themes:storage:get-all",
	"vetta:themes:storage:set",
	"vetta:themes:storage:remove",
	"vetta:themes:storage:clear",
];

function connectWindow(destroyed = false) {
	const listeners = new Map<string, Set<IpcListener>>();
	const win: FakeWindow = {
		destroyed,
		isDestroyed: () => win.destroyed,
		webContents: {
			send: (channel, ...args) => {
				for (const listener of listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
			},
		},
	};
	fake.windows.push(win);
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({ sender: win.webContents }, ...args);
	};
	const ipc = {
		invoke,
		on: (channel: string, listener: IpcListener) => {
			listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener));
		},
		removeListener: (channel: string, listener: IpcListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;

	return {
		api: createThemesApi(ipc).themes,
		win,
		invoke,
		listenerChannels: () => [...listeners].filter(([, set]) => set.size > 0).map(([channel]) => channel),
	};
}

describe("themes preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.windows = [];
		fake.storage.clear();
		fake.themes = [
			{
				id: "aurora",
				displayName: { en: "Aurora", zh: "极光" },
				version: "1.0.0",
				sdkVersion: "0.1.0",
				source: "remote",
				entryUrl: "vetta-theme://aurora/entry.js",
				styleUrls: [],
				moduleFederation: { remoteName: "aurora", expose: "./Theme" },
			},
		];
		dispose = registerThemesIpc();
	});

	afterEach(() => {
		dispose();
	});

	it("registers every themes channel and tears them down cleanly", () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);

		dispose = registerThemesIpc();
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
	});

	it("lists themes, mutates storage, and broadcasts changes only to live windows", async () => {
		const primary = connectWindow();
		const closed = connectWindow(true);
		const events: DesktopThemeStorageChangedEvent[] = [];
		const closedEvents: DesktopThemeStorageChangedEvent[] = [];

		const stopPrimary = primary.api.storage.onChanged((event) => events.push(event));
		closed.api.storage.onChanged((event) => closedEvents.push(event));
		expect(primary.listenerChannels()).toEqual(["vetta:themes:storage:changed"]);

		expect(await primary.api.list()).toEqual(fake.themes);
		expect(await primary.api.storage.getAll("aurora")).toEqual({});

		expect(await primary.api.storage.set("aurora", "accent", "#38bdf8")).toEqual({ accent: "#38bdf8" });
		expect(await primary.api.storage.set("aurora", "blur", 12)).toEqual({ accent: "#38bdf8", blur: 12 });
		expect(await primary.api.storage.remove("aurora", "accent")).toEqual({ blur: 12 });
		expect(await primary.api.storage.clear("aurora")).toEqual({});

		expect(events).toEqual([
			{ themeId: "aurora", data: { accent: "#38bdf8" } },
			{ themeId: "aurora", data: { accent: "#38bdf8", blur: 12 } },
			{ themeId: "aurora", data: { blur: 12 } },
			{ themeId: "aurora", data: {} },
		]);
		expect(closedEvents).toEqual([]);

		stopPrimary();
		expect(primary.listenerChannels()).toEqual([]);
	});

	it("rejects non-string themeId and key before touching storage", async () => {
		const { invoke } = connectWindow();

		await expect(invoke("vetta:themes:storage:get-all", 123)).rejects.toThrow("themeId must be a string");
		await expect(invoke("vetta:themes:storage:set", null, "k", "v")).rejects.toThrow("themeId must be a string");
		await expect(invoke("vetta:themes:storage:set", "aurora", 42, "v")).rejects.toThrow("key must be a string");
		await expect(invoke("vetta:themes:storage:remove", "aurora", undefined)).rejects.toThrow("key must be a string");
		await expect(invoke("vetta:themes:storage:clear", {})).rejects.toThrow("themeId must be a string");
		expect(fake.storage.size).toBe(0);
	});
});
