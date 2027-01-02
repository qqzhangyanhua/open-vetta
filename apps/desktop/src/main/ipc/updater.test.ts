import type { IpcRenderer, IpcRendererEvent, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdaterState } from "../../preload/api-types/updater.js";
import { createSystemApi } from "../../preload/apis/system.js";
import { registerUpdaterIpc } from "./updater.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: IpcRendererEvent, ...args: unknown[]) => void;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	isPackaged: true,
	language: "zh",
	version: "0.6.71",
	releaseNote: "### Highlights\n- Faster startup" as string | undefined,
	releaseNoteRequests: [] as Array<Record<string, unknown>>,
	state: { phase: "idle", currentVersion: "0.6.71" } as UpdaterState,
	actions: [] as string[],
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return fake.isPackaged;
		},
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

vi.mock("../current-release-note.js", () => ({
	readCurrentReleaseNote: (input: Record<string, unknown>) => {
		fake.releaseNoteRequests.push(input);
		return fake.releaseNote;
	},
}));

vi.mock("../i18n/index.js", () => ({
	getAppLanguage: () => fake.language,
}));

vi.mock("../updater.js", () => ({
	getAppVersion: () => fake.version,
	updaterService: {
		check: async () => {
			fake.actions.push("check");
			fake.state = { phase: "available", currentVersion: fake.version, latestVersion: "0.6.72" };
			return fake.state;
		},
		syncInBackground: async () => {
			fake.actions.push("sync");
		},
		getState: () => fake.state,
		startDownload: async () => {
			fake.actions.push("download");
			fake.state = { phase: "ready", currentVersion: fake.version, latestVersion: "0.6.72", progress: 1 };
			return fake.state;
		},
		install: async () => {
			fake.actions.push("install");
		},
		dismissReady: () => {
			fake.actions.push("dismiss");
		},
		cancel: () => {
			fake.actions.push("cancel");
		},
	},
}));

const INVOKE_CHANNELS = [
	"vetta:updater:check",
	"vetta:updater:sync",
	"vetta:updater:get-state",
	"vetta:updater:get-current-version",
	"vetta:updater:get-current-release-note",
	"vetta:updater:download",
	"vetta:updater:install",
	"vetta:updater:dismiss",
	"vetta:updater:cancel",
];

function connectRenderer() {
	const listeners = new Map<string, Set<IpcListener>>();
	const ipc = {
		invoke: async (channel: string, ...args: unknown[]) => {
			const handler = fake.handlers.get(channel);
			if (!handler) throw new Error(`No handler registered for '${channel}'`);
			return handler({}, ...args);
		},
		on: (channel: string, listener: IpcListener) => {
			listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener));
		},
		removeListener: (channel: string, listener: IpcListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;

	return {
		api: createSystemApi(ipc, {} as WebUtils).updater,
		emitState: (state: UpdaterState) => {
			for (const listener of listeners.get("vetta:updater:state") ?? []) {
				listener({} as IpcRendererEvent, state);
			}
		},
		listenerChannels: () => [...listeners].filter(([, set]) => set.size > 0).map(([channel]) => channel),
	};
}

describe("updater preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.isPackaged = true;
		fake.language = "zh";
		fake.version = "0.6.71";
		fake.releaseNote = "### Highlights\n- Faster startup";
		fake.releaseNoteRequests = [];
		fake.state = { phase: "idle", currentVersion: "0.6.71" };
		fake.actions = [];
		dispose = registerUpdaterIpc();
	});

	afterEach(() => {
		dispose();
	});

	it("registers all updater channels and removes them cleanly on teardown", () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);

		dispose = registerUpdaterIpc();
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
	});

	it("forwards check, sync, state, version, release note, download, install, dismiss and cancel", async () => {
		const { api } = connectRenderer();

		expect(await api.getCurrentVersion()).toBe("0.6.71");
		expect(await api.getState()).toEqual({ phase: "idle", currentVersion: "0.6.71" });
		expect(await api.getCurrentReleaseNote()).toBe("### Highlights\n- Faster startup");
		expect(fake.releaseNoteRequests).toEqual([
			expect.objectContaining({ version: "0.6.71", isPackaged: true, language: "zh" }),
		]);

		fake.releaseNote = undefined;
		expect(await api.getCurrentReleaseNote()).toBeNull();

		expect(await api.check()).toEqual({ phase: "available", currentVersion: "0.6.71", latestVersion: "0.6.72" });
		await api.sync();
		expect(await api.download()).toEqual({
			phase: "ready",
			currentVersion: "0.6.71",
			latestVersion: "0.6.72",
			progress: 1,
		});
		await api.install();
		await api.dismiss();
		await api.cancel();

		expect(fake.actions).toEqual(["check", "sync", "download", "install", "dismiss", "cancel"]);
	});

	it("delivers pushed updater state changes and unsubscribes cleanly", () => {
		const { api, emitState, listenerChannels } = connectRenderer();
		const received: UpdaterState[] = [];

		const stop = api.onStateChanged((state) => received.push(state));
		expect(listenerChannels()).toEqual(["vetta:updater:state"]);

		emitState({ phase: "downloading", currentVersion: "0.6.71", progress: 0.5 });
		expect(received).toEqual([{ phase: "downloading", currentVersion: "0.6.71", progress: 0.5 }]);

		stop();
		expect(listenerChannels()).toEqual([]);
		emitState({ phase: "ready", currentVersion: "0.6.71" });
		expect(received).toHaveLength(1);
	});
});
