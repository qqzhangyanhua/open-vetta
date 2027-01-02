import type { IpcRenderer, IpcRendererEvent } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalPortsApi } from "../../preload/apis/local-ports.js";
import type { LocalAdvertisedUrl, LocalPortScanResult } from "../../shared/local-ports.js";
import { registerLocalPortsIpc } from "./local-ports.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: IpcRendererEvent, ...args: unknown[]) => void;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	scanCalls: [] as string[],
	listCalls: [] as Array<string | undefined>,
	terminateCalls: [] as Array<{ pid: number; force: boolean }>,
	subscribers: new Set<() => void>(),
	scanResult: { tool: "lsof", ports: [] } as LocalPortScanResult,
	advertised: [
		{
			url: "http://localhost:5173",
			origin: "http://localhost:5173",
			host: "localhost",
			hostKind: "loopback",
			protocol: "http",
			port: 5173,
			cwd: "/workspace/app",
			sourceId: "terminal:1",
			sourceKind: "terminal",
			lastSeenAt: 1000,
		},
	] as LocalAdvertisedUrl[],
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

vi.mock("../local-ports/host.js", () => ({
	getLocalPortsService: () => ({
		scan: async (cwd: string) => {
			fake.scanCalls.push(cwd);
			return fake.scanResult;
		},
		listAdvertisedUrls: (cwd?: string) => {
			fake.listCalls.push(cwd);
			return cwd ? fake.advertised.filter((item) => item.cwd === cwd) : fake.advertised;
		},
		terminateProcess: async (pid: number, force: boolean) => {
			fake.terminateCalls.push({ pid, force });
			return { exited: true };
		},
		subscribeAdvertisedUrls: (listener: () => void) => {
			fake.subscribers.add(listener);
			return () => {
				fake.subscribers.delete(listener);
			};
		},
	}),
}));

const INVOKE_CHANNELS = [
	"local-ports:scan",
	"local-ports:list-advertised",
	"local-ports:watch-advertised",
	"local-ports:terminate-process",
];

function connectRenderer(senderId = 1) {
	const listeners = new Map<string, Set<IpcListener>>();
	const lifecycleListeners = new Map<string, Set<() => void>>();
	let destroyed = false;
	const sender = {
		id: senderId,
		isDestroyed: () => destroyed,
		send: (channel: string, ...args: unknown[]) => {
			for (const listener of listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
		},
		once: (event: string, listener: () => void) => {
			lifecycleListeners.set(event, (lifecycleListeners.get(event) ?? new Set()).add(listener));
		},
		removeListener: (event: string, listener: () => void) => {
			lifecycleListeners.get(event)?.delete(listener);
		},
	};
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({ sender }, ...args);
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
		api: createLocalPortsApi(ipc).localPorts,
		invoke,
		destroySender: () => {
			destroyed = true;
			for (const listener of [...(lifecycleListeners.get("destroyed") ?? [])]) listener();
		},
		listenerChannels: () => [...listeners].filter(([, set]) => set.size > 0).map(([channel]) => channel),
	};
}

describe("local-ports preload/main contract", () => {
	let dispose: () => void = () => {};

	beforeEach(() => {
		fake.handlers.clear();
		fake.scanCalls = [];
		fake.listCalls = [];
		fake.terminateCalls = [];
		fake.subscribers.clear();
		dispose = registerLocalPortsIpc();
	});

	afterEach(() => {
		dispose();
	});

	it("registers all local-ports channels and releases watches on teardown", async () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());

		const { api } = connectRenderer();
		api.onAdvertisedUrlsChanged(() => {});
		await Promise.resolve();
		expect(fake.subscribers.size).toBe(1);

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);
		expect(fake.subscribers.size).toBe(0);
	});

	it("scans ports, lists advertised URLs, terminates processes, and notifies watchers", async () => {
		const { api, destroySender, listenerChannels } = connectRenderer();

		expect(await api.scan("/workspace/app")).toEqual(fake.scanResult);
		expect(fake.scanCalls).toEqual(["/workspace/app"]);

		expect(await api.listAdvertisedUrls()).toEqual(fake.advertised);
		expect(await api.listAdvertisedUrls("/workspace/app")).toEqual(fake.advertised);
		expect(await api.listAdvertisedUrls("/workspace/other")).toEqual([]);
		expect(fake.listCalls).toEqual([undefined, "/workspace/app", "/workspace/other"]);

		expect(await api.terminateProcess({ pid: 4321 })).toEqual({ exited: true });
		expect(await api.terminateProcess({ pid: 4322, force: true })).toEqual({ exited: true });
		expect(fake.terminateCalls).toEqual([
			{ pid: 4321, force: false },
			{ pid: 4322, force: true },
		]);

		let notifications = 0;
		const stop = api.onAdvertisedUrlsChanged(() => {
			notifications += 1;
		});
		await Promise.resolve();
		expect(listenerChannels()).toEqual(["local-ports:advertised-changed"]);
		expect(fake.subscribers.size).toBe(1);

		for (const notify of fake.subscribers) notify();
		expect(notifications).toBe(1);

		stop();
		expect(listenerChannels()).toEqual([]);

		destroySender();
		expect(fake.subscribers.size).toBe(0);
	});

	it("rejects SSH URIs, blank paths, and invalid pids", async () => {
		const { invoke } = connectRenderer();

		await expect(invoke("local-ports:scan", "")).rejects.toThrow("cwd must be a non-empty local path");
		await expect(invoke("local-ports:scan", "ssh://dev/repo")).rejects.toThrow("cwd must be a non-empty local path");
		await expect(invoke("local-ports:list-advertised", "ssh://dev/repo")).rejects.toThrow(
			"cwd must be a non-empty local path",
		);
		await expect(invoke("local-ports:terminate-process", null)).rejects.toThrow(
			"terminate request must be an object",
		);
		await expect(invoke("local-ports:terminate-process", { pid: 1 })).rejects.toThrow(
			"pid must be an integer greater than 1",
		);
		await expect(invoke("local-ports:terminate-process", { pid: 12.5 })).rejects.toThrow(
			"pid must be an integer greater than 1",
		);
		expect(fake.terminateCalls).toEqual([]);
	});
});
