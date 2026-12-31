import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_SHELL_CHANNELS } from "../../shared/app-shell-ipc.js";
import type { IpcTeardown } from "../ipc/index.js";
import type { DesktopLocalRpcServerHandle } from "../local-rpc/server.js";
import { attachMainWindowLifecycle } from "./main-window-lifecycle.js";
import type { MainProcessHandles } from "./types.js";

const fake = vi.hoisted(() => ({
	events: [] as unknown[][],
	quitting: false,
	tray: null as object | null,
	mainWindow: null as unknown,
}));

vi.mock("../hang-watchdog/host.js", () => ({
	getDesktopHangWatchdog: () => ({ attachWindow: (win: unknown) => fake.events.push(["watchdog.attachWindow", win]) }),
}));
vi.mock("../ipc/index.js", () => ({
	teardownAllIpc: (teardown: unknown) => fake.events.push(["teardownAllIpc", teardown]),
}));
vi.mock("../quit-cleanup.js", () => ({ isAppQuitting: () => fake.quitting }));
vi.mock("../tray-manager.js", () => ({
	getTray: () => fake.tray,
	rebuildTrayContextMenu: () => fake.events.push(["rebuildTrayContextMenu"]),
}));
vi.mock("../window-manager.js", () => ({
	getMainWindow: () => fake.mainWindow,
	setMainWindow: (win: unknown) => fake.events.push(["setMainWindow", win]),
}));

class FakeWindow extends EventEmitter {
	maximized = true;
	readonly webContents = { send: (...args: unknown[]) => fake.events.push(["webContents.send", ...args]) };
	hide(): void {
		fake.events.push(["hide"]);
	}
	isMaximized(): boolean {
		return this.maximized;
	}
}

const platform = process.platform;

function attach(handles: MainProcessHandles = {}): FakeWindow {
	const win = new FakeWindow();
	fake.mainWindow = win;
	attachMainWindowLifecycle(win as unknown as BrowserWindow, handles);
	return win;
}

function clickClose(win: FakeWindow): void {
	win.emit("close", { preventDefault: () => fake.events.push(["preventDefault"]) });
}

/** 取出并清空目前记下的事件。 */
function drain(): unknown[][] {
	return fake.events.splice(0);
}

beforeEach(() => {
	fake.events.length = 0;
	fake.quitting = false;
	fake.tray = null;
	fake.mainWindow = null;
});

afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
});

describe("attachMainWindowLifecycle", () => {
	it("挂上挂死看门狗，并把最大化状态推给 renderer", () => {
		const win = attach();

		win.emit("maximize");
		win.maximized = false;
		win.emit("unmaximize");

		expect(drain()).toEqual([
			["watchdog.attachWindow", win],
			["webContents.send", APP_SHELL_CHANNELS.WINDOW_MAXIMIZED_CHANGED, true],
			["webContents.send", APP_SHELL_CHANNELS.WINDOW_MAXIMIZED_CHANGED, false],
		]);
	});

	it("macOS 上未在退出时点关闭只隐藏窗口；退出流程中放行", () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const win = attach();
		drain();

		clickClose(win);
		expect(drain()).toEqual([["preventDefault"], ["hide"]]);

		fake.quitting = true;
		clickClose(win);
		expect(drain()).toEqual([]);
	});

	it("Windows/Linux 有托盘时关闭隐藏到托盘，没有托盘时照常关闭", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const win = attach();
		drain();

		clickClose(win);
		expect(drain()).toEqual([]);

		fake.tray = {};
		clickClose(win);
		expect(drain()).toEqual([["preventDefault"], ["hide"], ["rebuildTrayContextMenu"]]);
	});

	it("窗口销毁时收掉随窗口注册的 IPC 与后台任务，本地 RPC 与 App Monitor 不随窗口关", () => {
		const ipcTeardown = { kind: "ipc-teardown" } as unknown as IpcTeardown;
		const localRpcServer = {} as DesktopLocalRpcServerHandle;
		const appMonitorInitializationPromise = Promise.resolve();
		const handles: MainProcessHandles = {
			ipcTeardown,
			teardownSchedulerIpc: () => fake.events.push(["teardownSchedulerIpc"]),
			teardownBatchTasksIpc: () => fake.events.push(["teardownBatchTasksIpc"]),
			stopPresetAutoSync: () => fake.events.push(["stopPresetAutoSync"]),
			stopWorktreeAutoCleanup: () => fake.events.push(["stopWorktreeAutoCleanup"]),
			stopWorkingCopyCleanup: () => fake.events.push(["stopWorkingCopyCleanup"]),
			localRpcServer,
			appMonitorInitializationPromise,
		};
		const win = attach(handles);
		drain();

		win.emit("closed");

		expect(drain()).toEqual([
			["setMainWindow", null],
			["teardownAllIpc", ipcTeardown],
			["teardownSchedulerIpc"],
			["teardownBatchTasksIpc"],
			["stopWorktreeAutoCleanup"],
			["stopWorkingCopyCleanup"],
			["stopPresetAutoSync"],
		]);
		expect(handles).toEqual({
			ipcTeardown: undefined,
			teardownSchedulerIpc: undefined,
			teardownBatchTasksIpc: undefined,
			stopPresetAutoSync: undefined,
			stopWorktreeAutoCleanup: undefined,
			stopWorkingCopyCleanup: undefined,
			localRpcServer,
			appMonitorInitializationPromise,
		});
	});
});
