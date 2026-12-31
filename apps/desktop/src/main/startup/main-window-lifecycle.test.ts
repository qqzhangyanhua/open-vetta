import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_SHELL_CHANNELS } from "../../shared/app-shell-ipc.js";
import type { IpcTeardown } from "../ipc/index.js";
import type { DesktopLocalRpcServerHandle } from "../local-rpc/server.js";
import { attachMainWindowLifecycle } from "./main-window-lifecycle.js";
import type { MainProcessHandles } from "./types.js";

const mocks = vi.hoisted(() => ({
	attachWindow: vi.fn(),
	teardownAllIpc: vi.fn(),
	isAppQuitting: vi.fn(() => false),
	getTray: vi.fn((): object | null => null),
	rebuildTrayContextMenu: vi.fn(),
	getMainWindow: vi.fn(),
	setMainWindow: vi.fn(),
}));

vi.mock("../hang-watchdog/host.js", () => ({
	getDesktopHangWatchdog: () => ({ attachWindow: mocks.attachWindow }),
}));
vi.mock("../ipc/index.js", () => ({ teardownAllIpc: mocks.teardownAllIpc }));
vi.mock("../quit-cleanup.js", () => ({ isAppQuitting: mocks.isAppQuitting }));
vi.mock("../tray-manager.js", () => ({
	getTray: mocks.getTray,
	rebuildTrayContextMenu: mocks.rebuildTrayContextMenu,
}));
vi.mock("../window-manager.js", () => ({
	getMainWindow: mocks.getMainWindow,
	setMainWindow: mocks.setMainWindow,
}));

class FakeWindow extends EventEmitter {
	readonly webContents = { send: vi.fn() };
	readonly hide = vi.fn();
	readonly isMaximized = vi.fn(() => true);
}

const platform = process.platform;

function attach(handles: MainProcessHandles = {}): FakeWindow {
	const win = new FakeWindow();
	mocks.getMainWindow.mockReturnValue(win);
	attachMainWindowLifecycle(win as unknown as BrowserWindow, handles);
	return win;
}

function clickClose(win: FakeWindow): { preventDefault: ReturnType<typeof vi.fn> } {
	const event = { preventDefault: vi.fn() };
	win.emit("close", event);
	return event;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.isAppQuitting.mockReturnValue(false);
	mocks.getTray.mockReturnValue(null);
});

afterEach(() => {
	Object.defineProperty(process, "platform", { value: platform });
});

describe("attachMainWindowLifecycle", () => {
	it("挂上挂死看门狗，并把最大化状态推给 renderer", () => {
		const win = attach();
		expect(mocks.attachWindow).toHaveBeenCalledWith(win);

		win.emit("maximize");
		win.isMaximized.mockReturnValue(false);
		win.emit("unmaximize");

		expect(win.webContents.send.mock.calls).toEqual([
			[APP_SHELL_CHANNELS.WINDOW_MAXIMIZED_CHANGED, true],
			[APP_SHELL_CHANNELS.WINDOW_MAXIMIZED_CHANGED, false],
		]);
	});

	it("macOS 上未在退出时点关闭只隐藏窗口；退出流程中放行", () => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		const win = attach();

		expect(clickClose(win).preventDefault).toHaveBeenCalledOnce();
		expect(win.hide).toHaveBeenCalledOnce();

		mocks.isAppQuitting.mockReturnValue(true);
		expect(clickClose(win).preventDefault).not.toHaveBeenCalled();
		expect(win.hide).toHaveBeenCalledOnce();
	});

	it("Windows/Linux 有托盘时关闭隐藏到托盘，没有托盘时照常关闭", () => {
		Object.defineProperty(process, "platform", { value: "win32" });
		const win = attach();

		expect(clickClose(win).preventDefault).not.toHaveBeenCalled();
		expect(win.hide).not.toHaveBeenCalled();

		mocks.getTray.mockReturnValue({});
		expect(clickClose(win).preventDefault).toHaveBeenCalledOnce();
		expect(win.hide).toHaveBeenCalledOnce();
		expect(mocks.rebuildTrayContextMenu).toHaveBeenCalledOnce();
	});

	it("窗口销毁时收掉随窗口注册的 IPC 与后台任务，本地 RPC 与 App Monitor 不随窗口关", () => {
		const ipcTeardown = {} as IpcTeardown;
		const localRpcServer = {} as DesktopLocalRpcServerHandle;
		const appMonitorInitializationPromise = Promise.resolve();
		const handles: MainProcessHandles = {
			ipcTeardown,
			teardownSchedulerIpc: vi.fn(),
			teardownBatchTasksIpc: vi.fn(),
			stopPresetAutoSync: vi.fn(),
			stopWorktreeAutoCleanup: vi.fn(),
			stopWorkingCopyCleanup: vi.fn(),
			localRpcServer,
			appMonitorInitializationPromise,
		};
		const stops = [
			handles.teardownSchedulerIpc,
			handles.teardownBatchTasksIpc,
			handles.stopPresetAutoSync,
			handles.stopWorktreeAutoCleanup,
			handles.stopWorkingCopyCleanup,
		];
		const win = attach(handles);

		win.emit("closed");

		expect(mocks.setMainWindow).toHaveBeenCalledWith(null);
		expect(mocks.teardownAllIpc).toHaveBeenCalledWith(ipcTeardown);
		for (const stop of stops) expect(stop).toHaveBeenCalledOnce();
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
