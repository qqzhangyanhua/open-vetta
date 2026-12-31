import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcTeardown } from "../ipc/index.js";
import { runAfterRendererContentPaint } from "./after-content-paint.js";
import type { MainProcessHandles } from "./types.js";

const mocks = vi.hoisted(() => {
	const calls: string[] = [];
	const step = <T>(name: string, result: T) =>
		vi.fn((..._args: unknown[]) => {
			calls.push(name);
			return result;
		});
	const stops = { presetAutoSync: vi.fn(), worktreeAutoCleanup: vi.fn(), workingCopyCleanup: vi.fn() };
	const workingCopies = { kind: "working-copies" };
	const sandboxCapability = { kind: "sandbox-capability" };
	return {
		calls,
		stops,
		workingCopies,
		sandboxCapability,
		registerProtocolClient: step("registerProtocolClient", undefined),
		createTray: step("createTray", undefined),
		cleanupOldImageCaches: step("cleanupOldImageCaches", Promise.resolve()),
		prewarmDesktopApplicationMcp: step("prewarmDesktopApplicationMcp", Promise.resolve()),
		startPresetModelsAutoSync: step("startPresetModelsAutoSync", stops.presetAutoSync),
		startDesktopWorktreeAutoCleanup: step("startDesktopWorktreeAutoCleanup", stops.worktreeAutoCleanup),
		getDesktopWorkingCopies: step("getDesktopWorkingCopies", workingCopies),
		startWorkingCopyCleanup: step("startWorkingCopyCleanup", stops.workingCopyCleanup),
		initializeManagedRuntimeAndCli: step("initializeManagedRuntimeAndCli", Promise.resolve()),
		initializeSandboxCapability: step("initializeSandboxCapability", Promise.resolve(sandboxCapability)),
		initializePetWindow: step("initializePetWindow", null),
		startPetIdleGuard: step("startPetIdleGuard", undefined),
		syncAppshotGesture: step("syncAppshotGesture", Promise.resolve()),
		updaterService: {
			setMainWindow: step("updaterService.setMainWindow", undefined),
			onAppReady: step("updaterService.onAppReady", Promise.resolve()),
		},
		runUpgradeE2e: step("runUpgradeE2e", Promise.resolve()),
		reloadKnowledgePoller: step("reloadKnowledgePoller", Promise.resolve()),
		imHostBootstrap: step("imHost.bootstrap", Promise.resolve()),
	};
});

vi.mock("../agent-runtime/composition.js", () => ({
	prewarmDesktopApplicationMcp: mocks.prewarmDesktopApplicationMcp,
}));
vi.mock("../im-host/index.js", () => ({ getImHost: () => ({ bootstrap: mocks.imHostBootstrap }) }));
vi.mock("../image-cache/image-cache-service.js", () => ({ cleanupOldImageCaches: mocks.cleanupOldImageCaches }));
vi.mock("../ipc/appshot.js", () => ({ syncAppshotGesture: mocks.syncAppshotGesture }));
vi.mock("../knowledge/poller.js", () => ({ reloadKnowledgePoller: mocks.reloadKnowledgePoller }));
vi.mock("../models/presets/sync.js", () => ({ startPresetModelsAutoSync: mocks.startPresetModelsAutoSync }));
vi.mock("../pet/pet-idle-guard.js", () => ({ startPetIdleGuard: mocks.startPetIdleGuard }));
vi.mock("../pet-window.js", () => ({ initializePetWindow: mocks.initializePetWindow }));
vi.mock("../sandbox/capability.js", () => ({ initializeSandboxCapability: mocks.initializeSandboxCapability }));
vi.mock("../tray-manager.js", () => ({ createTray: mocks.createTray }));
vi.mock("../updater.js", () => ({ runUpgradeE2e: mocks.runUpgradeE2e, updaterService: mocks.updaterService }));
vi.mock("../working-copies/desktop-working-copies.js", () => ({
	getDesktopWorkingCopies: mocks.getDesktopWorkingCopies,
}));
vi.mock("../working-copies/working-copy-cleanup.js", () => ({
	startWorkingCopyCleanup: mocks.startWorkingCopyCleanup,
}));
vi.mock("../worktrees/worktree-auto-cleanup-host.js", () => ({
	startDesktopWorktreeAutoCleanup: mocks.startDesktopWorktreeAutoCleanup,
}));
vi.mock("./launch-requests.js", () => ({ registerProtocolClient: mocks.registerProtocolClient }));
vi.mock("./managed-runtime.js", () => ({ initializeManagedRuntimeAndCli: mocks.initializeManagedRuntimeAndCli }));

const appRoot = "/repo/apps/desktop";
const devMainEntryPath = "/repo/apps/desktop/dist/main/index.js";
const packagedCliAppPath = "/Applications/Vetta.app/Contents/Resources/cli-app/bin/darwin-arm64/vetta";

function record(name: string) {
	return () => {
		mocks.calls.push(name);
	};
}

function setup(existing: MainProcessHandles = {}) {
	const window = { destroyed: false };
	const mainWindow = { isDestroyed: () => window.destroyed } as unknown as BrowserWindow;
	const ipc = {
		warmSessionRuntime: vi.fn(record("warmSessionRuntime")),
		warmExternalInvocations: vi.fn(record("warmExternalInvocations")),
		preloadSpeechInput: vi.fn(async () => record("preloadSpeechInput")()),
	};
	const handles: MainProcessHandles = { ...existing, ipcTeardown: ipc as unknown as IpcTeardown };
	const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const runtimeManager = { initialize: vi.fn(async () => {}), applyEnv: vi.fn() };
	const ensureAppMonitorInitialized = vi.fn(async () => record("ensureAppMonitorInitialized")());
	const run = () =>
		runAfterRendererContentPaint("painted", {
			mainWindow,
			rendererBootStartedAt: 9_250,
			handles,
			log,
			isCliMode: false,
			appRoot,
			devMainEntryPath,
			packagedCliAppPath,
			runtimeManager,
			syncWindowsTaskbarIdentity: record("syncWindowsTaskbarIdentity"),
			ensureAppMonitorInitialized,
		});
	return { window, mainWindow, ipc, handles, log, runtimeManager, ensureAppMonitorInitialized, run };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(10_000);
});

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
	mocks.calls.length = 0;
});

describe("runAfterRendererContentPaint", () => {
	it("主窗口已销毁时直接返回，不启动任何后续工作", () => {
		const { window, log, run } = setup();
		window.destroyed = true;

		run();

		expect(mocks.calls).toEqual([]);
		expect(log.info).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("按原顺序启动首屏后的工作，内容帧耗时从 renderer 启动算起", () => {
		const { mainWindow, handles, log, run } = setup();

		run();

		expect(log.info).toHaveBeenCalledWith("renderer content frame visible", { durationMs: 750, result: "painted" });
		expect(mocks.calls).toEqual([
			"registerProtocolClient",
			"syncWindowsTaskbarIdentity",
			"createTray",
			"cleanupOldImageCaches",
			"warmSessionRuntime",
			"warmExternalInvocations",
			"prewarmDesktopApplicationMcp",
			"startPresetModelsAutoSync",
			"startDesktopWorktreeAutoCleanup",
			"getDesktopWorkingCopies",
			"startWorkingCopyCleanup",
			"ensureAppMonitorInitialized",
			"initializePetWindow",
			"startPetIdleGuard",
			"syncAppshotGesture",
			"updaterService.setMainWindow",
			"updaterService.onAppReady",
			"runUpgradeE2e",
			"reloadKnowledgePoller",
			"imHost.bootstrap",
		]);
		expect(mocks.registerProtocolClient).toHaveBeenCalledWith({ isCliMode: false, devMainEntryPath });
		expect(mocks.startWorkingCopyCleanup).toHaveBeenCalledWith(mocks.workingCopies);
		expect(mocks.updaterService.setMainWindow).toHaveBeenCalledWith(mainWindow);
		expect(handles.stopPresetAutoSync).toBe(mocks.stops.presetAutoSync);
		expect(handles.stopWorktreeAutoCleanup).toBe(mocks.stops.worktreeAutoCleanup);
		expect(handles.stopWorkingCopyCleanup).toBe(mocks.stops.workingCopyCleanup);
	});

	it("托管运行时与 CLI、sandbox 探测延后 500ms，语音预热延后 8s", async () => {
		const { ipc, log, runtimeManager, run } = setup();
		run();
		mocks.calls.length = 0;

		await vi.advanceTimersByTimeAsync(499);
		expect(mocks.calls).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(mocks.calls).toEqual(["initializeManagedRuntimeAndCli", "initializeSandboxCapability"]);
		expect(mocks.initializeManagedRuntimeAndCli).toHaveBeenCalledWith({
			runtimeManager,
			appRoot,
			devMainEntryPath,
			packagedCliAppPath,
			log,
		});
		expect(log.info).toHaveBeenCalledWith("sandbox startup probe", mocks.sandboxCapability, {
			durationMs: expect.any(Number),
		});

		await vi.advanceTimersByTimeAsync(7_499);
		expect(ipc.preloadSpeechInput).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(ipc.preloadSpeechInput).toHaveBeenCalledOnce();
		expect(log.error).not.toHaveBeenCalled();
	});

	it("语音预热到点时主窗口已关闭就跳过", async () => {
		const { window, ipc, run } = setup();
		run();
		window.destroyed = true;

		await vi.advanceTimersByTimeAsync(8_000);

		expect(ipc.preloadSpeechInput).not.toHaveBeenCalled();
	});

	it("已有的后台任务句柄保持不变，不重复启动", () => {
		const existing = {
			stopPresetAutoSync: vi.fn(),
			stopWorktreeAutoCleanup: vi.fn(),
			stopWorkingCopyCleanup: vi.fn(),
		};
		const { handles, run } = setup(existing);

		run();

		expect(mocks.startPresetModelsAutoSync).not.toHaveBeenCalled();
		expect(mocks.startDesktopWorktreeAutoCleanup).not.toHaveBeenCalled();
		expect(mocks.getDesktopWorkingCopies).not.toHaveBeenCalled();
		expect(mocks.startWorkingCopyCleanup).not.toHaveBeenCalled();
		expect(handles.stopPresetAutoSync).toBe(existing.stopPresetAutoSync);
		expect(handles.stopWorktreeAutoCleanup).toBe(existing.stopWorktreeAutoCleanup);
		expect(handles.stopWorkingCopyCleanup).toBe(existing.stopWorkingCopyCleanup);
	});

	it("旁路任务失败只记日志，不影响其余启动", async () => {
		const errors = {
			appMonitor: new Error("migration failed"),
			appshot: new Error("uiohook failed"),
			knowledge: new Error("poller failed"),
			imHost: new Error("sidecar failed"),
			runtime: new Error("runtime failed"),
		};
		const { ensureAppMonitorInitialized, log, run } = setup();
		ensureAppMonitorInitialized.mockRejectedValueOnce(errors.appMonitor);
		mocks.syncAppshotGesture.mockRejectedValueOnce(errors.appshot);
		mocks.reloadKnowledgePoller.mockRejectedValueOnce(errors.knowledge);
		mocks.imHostBootstrap.mockRejectedValueOnce(errors.imHost);
		mocks.initializeManagedRuntimeAndCli.mockRejectedValueOnce(errors.runtime);

		run();
		await vi.advanceTimersByTimeAsync(500);

		expect(log.warn.mock.calls).toEqual([["app monitor background initialization failed", errors.appMonitor]]);
		expect(log.error.mock.calls).toEqual([
			["failed to sync appshot gesture", errors.appshot],
			["failed to start knowledge poller:", errors.knowledge],
			["im-host bootstrap failed", errors.imHost],
			["deferred startup initialization failed", errors.runtime],
		]);
		expect(mocks.initializeSandboxCapability).toHaveBeenCalledOnce();
	});
});
