import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcRenderer, IpcRendererEvent, WebUtils } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSystemApi } from "../../preload/apis/system.js";
import { registerAppShellIpc } from "./app-shell.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: IpcRendererEvent, ...args: unknown[]) => void;
type SystemApi = ReturnType<typeof createSystemApi>;

interface CaptureRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface FakeWebContents {
	send(channel: string, ...args: unknown[]): void;
	capturePage(rect: CaptureRect): Promise<{ toPNG(): Buffer }>;
}

interface FakeMainWindow {
	readonly webContents: FakeWebContents;
	readonly vibrancy: string[];
	readonly backgroundColors: string[];
	minimized: boolean;
	maximized: boolean;
	closed: boolean;
	alwaysOnTop: boolean;
	setVibrancy(type: string): void;
	setBackgroundColor(color: string): void;
	minimize(): void;
	isMaximized(): boolean;
	maximize(): void;
	unmaximize(): void;
	close(): void;
	isAlwaysOnTop(): boolean;
	setAlwaysOnTop(flag: boolean): void;
}

interface Renderer {
	readonly api: SystemApi;
	readonly webContents: FakeWebContents;
	readonly captured: CaptureRect[];
	readonly listenerChannels: () => string[];
}

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	theme: { source: "system", systemDark: false, listeners: new Set<() => void>() },
	shell: { opened: [] as string[], revealed: [] as string[], external: [] as string[] },
	downloadsDir: "",
	saveDialog: {
		result: { canceled: false, filePath: "" as string | undefined },
		shown: [] as Array<{ readonly window: unknown; readonly options: unknown }>,
	},
	tray: {
		hideToTrayOnClose: true,
		instance: null as { readonly tooltips: string[]; setToolTip(text: string): void } | null,
	},
	mainWindow: null as FakeMainWindow | null,
}));

vi.mock("electron", () => ({
	app: {
		getPath: (name: string) => {
			if (name !== "downloads") throw new Error(`unexpected app path: ${name}`);
			return fake.downloadsDir;
		},
	},
	dialog: {
		showSaveDialog: async (window: unknown, options: unknown) => {
			fake.saveDialog.shown.push({ window, options });
			return fake.saveDialog.result;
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
	nativeTheme: {
		get themeSource() {
			return fake.theme.source;
		},
		set themeSource(source: string) {
			fake.theme.source = source;
		},
		get shouldUseDarkColors() {
			return fake.theme.source === "dark" || (fake.theme.source === "system" && fake.theme.systemDark);
		},
		on: (event: string, listener: () => void) => {
			if (event === "updated") fake.theme.listeners.add(listener);
		},
		removeListener: (event: string, listener: () => void) => {
			if (event === "updated") fake.theme.listeners.delete(listener);
		},
	},
	shell: {
		openPath: async (path: string) => {
			fake.shell.opened.push(path);
			return "";
		},
		showItemInFolder: (path: string) => {
			fake.shell.revealed.push(path);
		},
		openExternal: async (url: string) => {
			fake.shell.external.push(url);
		},
	},
}));
vi.mock("../window-manager.js", () => ({ getMainWindow: () => fake.mainWindow }));
vi.mock("../tray-manager.js", () => ({
	getHideToTrayOnClose: () => fake.tray.hideToTrayOnClose,
	setHideToTrayOnClose: (value: boolean) => {
		fake.tray.hideToTrayOnClose = value;
	},
	getTray: () => fake.tray.instance,
}));

/** 渲染端、插件和远程控制依赖的 invoke 通道名；迁移前后都必须原样保留。 */
const INVOKE_CHANNELS = [
	"vetta:theme:set",
	"vetta:theme:get-native",
	"vetta:shell:show-in-folder",
	"vetta:shell:show-item-in-folder",
	"vetta:shell:open-external",
	"vetta:window:minimize",
	"vetta:window:maximize",
	"vetta:window:close",
	"vetta:window:is-maximized",
	"vetta:window:toggle-always-on-top",
	"vetta:window:is-always-on-top",
	"vetta:window:capture-region",
	"vetta:tray:set-quit-behavior",
	"vetta:tray:get-quit-behavior",
	"vetta:tray:set-tooltip",
];

const PNG_BYTES = Buffer.from("fake-png-bytes");
const originalPlatform = process.platform;

/** 一个渲染端：preload 的 IpcRenderer 调到 fake ipcMain，main 推给它的消息回到同一组监听。 */
function connectRenderer(): Renderer {
	const listeners = new Map<string, Set<IpcListener>>();
	const captured: CaptureRect[] = [];
	const webContents: FakeWebContents = {
		send: (channel, ...args) => {
			for (const listener of listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
		},
		capturePage: async (rect) => {
			captured.push(rect);
			return { toPNG: () => PNG_BYTES };
		},
	};
	const ipc = {
		invoke: async (channel: string, ...args: unknown[]) => {
			const handler = fake.handlers.get(channel);
			if (!handler) throw new Error(`No handler registered for '${channel}'`);
			return handler({ sender: webContents }, ...args);
		},
		on: (channel: string, listener: IpcListener) => {
			listeners.set(channel, (listeners.get(channel) ?? new Set<IpcListener>()).add(listener));
		},
		removeListener: (channel: string, listener: IpcListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;
	return {
		api: createSystemApi(ipc, {} as WebUtils),
		webContents,
		captured,
		listenerChannels: () => [...listeners].filter(([, set]) => set.size > 0).map(([channel]) => channel),
	};
}

/** 主窗口及其渲染端：主窗口状态记在字段里，测试直接断言状态而不是调用次数。 */
function openMainWindow(): Renderer & { readonly window: FakeMainWindow } {
	const renderer = connectRenderer();
	const window: FakeMainWindow = {
		webContents: renderer.webContents,
		vibrancy: [],
		backgroundColors: [],
		minimized: false,
		maximized: false,
		closed: false,
		alwaysOnTop: false,
		setVibrancy: (type) => window.vibrancy.push(type),
		setBackgroundColor: (color) => window.backgroundColors.push(color),
		minimize: () => {
			window.minimized = true;
		},
		isMaximized: () => window.maximized,
		maximize: () => {
			window.maximized = true;
		},
		unmaximize: () => {
			window.maximized = false;
		},
		close: () => {
			window.closed = true;
		},
		isAlwaysOnTop: () => window.alwaysOnTop,
		setAlwaysOnTop: (flag) => {
			window.alwaysOnTop = flag;
		},
	};
	fake.mainWindow = window;
	return { ...renderer, window };
}

function changeSystemAppearance(dark: boolean): void {
	fake.theme.systemDark = dark;
	for (const listener of fake.theme.listeners) listener();
}

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value: platform });
}

describe("app shell preload/main contract", () => {
	beforeEach(async () => {
		fake.theme.source = "system";
		fake.theme.systemDark = false;
		fake.shell = { opened: [], revealed: [], external: [] };
		fake.downloadsDir = await mkdtemp(join(tmpdir(), "vetta-app-shell-"));
		fake.saveDialog.result = { canceled: false, filePath: undefined };
		fake.saveDialog.shown = [];
		fake.tray.hideToTrayOnClose = true;
		fake.tray.instance = null;
		fake.mainWindow = null;
		registerAppShellIpc();
	});
	afterEach(async () => {
		fake.handlers.clear();
		fake.theme.listeners.clear();
		setPlatform(originalPlatform);
		await rm(fake.downloadsDir, { recursive: true, force: true });
	});

	it("registers every app shell channel and a single native theme listener", () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
		expect(fake.theme.listeners.size).toBe(1);
	});

	it("applies the requested theme source and reports the native appearance", async () => {
		const { api, window } = openMainWindow();
		fake.theme.systemDark = true;

		await api.theme.set("light");
		expect(await api.theme.getNative()).toEqual({ source: "light", shouldUseDarkColors: false });
		await api.theme.set("system");
		expect(await api.theme.getNative()).toEqual({ source: "system", shouldUseDarkColors: true });
		await api.theme.set("dark");
		expect(await api.theme.getNative()).toEqual({ source: "dark", shouldUseDarkColors: true });
		// 毛玻璃材质不随明暗变化，每次切换都重设为 sidebar。
		expect(window.vibrancy).toEqual(["sidebar", "sidebar", "sidebar"]);

		// 主窗口不在时照样切换原生主题，只是没有窗口可重设材质。
		fake.mainWindow = null;
		await api.theme.set("light");
		expect(fake.theme.source).toBe("light");
		expect(window.vibrancy).toHaveLength(3);
	});

	it("pushes native appearance changes to the main window and repaints its background off macOS", () => {
		setPlatform("linux");
		const { api, window, listenerChannels } = openMainWindow();
		const received: Array<{ shouldUseDarkColors: boolean }> = [];
		const stop = api.theme.onNativeChanged((info) => received.push(info));
		expect(listenerChannels()).toEqual(["vetta:theme:native-changed"]);

		changeSystemAppearance(true);
		changeSystemAppearance(false);
		expect(received).toEqual([{ shouldUseDarkColors: true }, { shouldUseDarkColors: false }]);
		expect(window.backgroundColors).toEqual(["#161616", "#f5f5f7"]);

		// macOS 的窗口背景由 vibrancy 负责，只推送不重刷背景色。
		setPlatform("darwin");
		changeSystemAppearance(true);
		expect(received).toHaveLength(3);
		expect(window.backgroundColors).toHaveLength(2);

		stop();
		expect(listenerChannels()).toEqual([]);
		fake.mainWindow = null;
		expect(() => changeSystemAppearance(false)).not.toThrow();
		expect(received).toHaveLength(3);
	});

	it("delivers main window maximize changes on the maximized-changed channel", () => {
		const { api, webContents } = connectRenderer();
		const received: boolean[] = [];
		api.window.onMaximizedChanged((isMaximized) => received.push(isMaximized));

		webContents.send("vetta:window:maximized-changed", true);
		webContents.send("vetta:window:maximized-changed", false);
		expect(received).toEqual([true, false]);
	});

	it("opens folders, reveals items and only hands web, mail and phone links to the system", async () => {
		const { api } = connectRenderer();

		await api.shell.showInFolder("/work/project");
		await api.shell.showItemInFolder("/work/project/notes.md");
		await api.shell.openExternal("https://example.com/docs?q=1");
		await api.shell.openExternal("mailto:dev@example.com");
		await expect(api.shell.openExternal("file:///etc/passwd")).rejects.toThrow(
			"Unsupported external URL protocol: file:",
		);
		await expect(api.shell.openExternal("not a url")).rejects.toThrow("Invalid URL");

		expect(fake.shell).toEqual({
			opened: ["/work/project"],
			revealed: ["/work/project/notes.md"],
			external: ["https://example.com/docs?q=1", "mailto:dev@example.com"],
		});
	});

	it("minimizes, toggles maximize, pins and closes the main window", async () => {
		const { api, window } = openMainWindow();

		await api.window.minimize();
		expect(window.minimized).toBe(true);

		await api.window.maximize();
		expect(await api.window.isMaximized()).toBe(true);
		await api.window.maximize();
		expect(await api.window.isMaximized()).toBe(false);

		expect(await api.window.toggleAlwaysOnTop()).toBe(true);
		expect(await api.window.isAlwaysOnTop()).toBe(true);
		expect(await api.window.toggleAlwaysOnTop()).toBe(false);
		expect(window.alwaysOnTop).toBe(false);

		await api.window.close();
		expect(window.closed).toBe(true);
	});

	it("returns neutral results without touching anything when there is no main window", async () => {
		const { api, captured } = connectRenderer();

		await expect(api.window.minimize()).resolves.toBeUndefined();
		await expect(api.window.maximize()).resolves.toBeUndefined();
		await expect(api.window.close()).resolves.toBeUndefined();
		expect(await api.window.isMaximized()).toBe(false);
		expect(await api.window.toggleAlwaysOnTop()).toBe(false);
		expect(await api.window.isAlwaysOnTop()).toBe(false);
		expect(await api.window.captureRegion({ x: 0, y: 0, width: 10, height: 10 }, "shot.png")).toBeNull();
		expect(captured).toEqual([]);
		expect(fake.saveDialog.shown).toEqual([]);
	});

	it("captures the requested region in whole pixels and saves the PNG where the user chose", async () => {
		const { api, window, captured } = openMainWindow();
		const target = join(fake.downloadsDir, "picked.png");
		fake.saveDialog.result = { canceled: false, filePath: target };

		const saved = await api.window.captureRegion({ x: -3.4, y: 10.6, width: 0.2, height: 99.5 }, "iPhone.png");

		expect(saved).toBe(target);
		expect(captured).toEqual([{ x: 0, y: 11, width: 1, height: 100 }]);
		expect(fake.saveDialog.shown).toEqual([
			{
				window,
				options: {
					defaultPath: join(fake.downloadsDir, "iPhone.png"),
					filters: [{ name: "PNG", extensions: ["png"] }],
				},
			},
		]);
		expect(await readFile(target)).toEqual(PNG_BYTES);
	});

	it("writes nothing when the user cancels the save dialog", async () => {
		const { api, captured } = openMainWindow();
		fake.saveDialog.result = { canceled: true, filePath: join(fake.downloadsDir, "ignored.png") };

		expect(await api.window.captureRegion({ x: 1, y: 2, width: 30, height: 40 }, "shot.png")).toBeNull();
		expect(captured).toEqual([{ x: 1, y: 2, width: 30, height: 40 }]);
		expect(await readdir(fake.downloadsDir)).toEqual([]);
	});

	it("stores the tray quit behavior and forwards the tooltip only when a tray exists", async () => {
		const { api } = connectRenderer();

		await api.tray.setQuitBehavior(false);
		expect(await api.tray.getQuitBehavior()).toBe(false);
		await api.tray.setQuitBehavior(true);
		expect(await api.tray.getQuitBehavior()).toBe(true);

		await expect(api.tray.setTooltip("before the tray exists")).resolves.toBeUndefined();
		const tray = {
			tooltips: [] as string[],
			setToolTip: (text: string) => {
				tray.tooltips.push(text);
			},
		};
		fake.tray.instance = tray;
		await api.tray.setTooltip("Vetta · 2 running");
		expect(tray.tooltips).toEqual(["Vetta · 2 running"]);
	});
});
