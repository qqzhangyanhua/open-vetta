import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcTeardown } from "../ipc/index.js";
import { runAfterRendererContentPaint } from "./after-content-paint.js";
import type { MainLog, MainProcessHandles } from "./types.js";

const fake = vi.hoisted(() => {
	const events: unknown[][] = [];
	const failures = new Map<string, Error>();
	// 同步步骤：记下名字与参数，返回给定结果。
	const step =
		<T>(name: string, result: T) =>
		(...args: unknown[]): T => {
			events.push([name, ...args]);
			return result;
		};
	// 异步步骤：同样记下名字与参数；在 failures 里登记过的按该错误 reject。
	const asyncStep =
		<T>(name: string, result: T) =>
		async (...args: unknown[]): Promise<T> => {
			events.push([name, ...args]);
			const failure = failures.get(name);
			if (failure) throw failure;
			return result;
		};
	return {
		events,
		failures,
		step,
		asyncStep,
		stops: { presetAutoSync: () => {}, worktreeAutoCleanup: () => {}, workingCopyCleanup: () => {} },
		workingCopies: { kind: "working-copies" },
		sandboxCapability: { kind: "sandbox-capability" },
	};
});

vi.mock("../agent-runtime/composition.js", () => ({
	prewarmDesktopApplicationMcp: fake.asyncStep("prewarmDesktopApplicationMcp", undefined),
}));
vi.mock("../im-host/index.js", () => ({
	getImHost: () => ({ bootstrap: fake.asyncStep("imHost.bootstrap", undefined) }),
}));
vi.mock("../image-cache/image-cache-service.js", () => ({
	cleanupOldImageCaches: fake.asyncStep("cleanupOldImageCaches", undefined),
}));
vi.mock("../ipc/appshot.js", () => ({ syncAppshotGesture: fake.asyncStep("syncAppshotGesture", undefined) }));
vi.mock("../knowledge/poller.js", () => ({
	reloadKnowledgePoller: fake.asyncStep("reloadKnowledgePoller", undefined),
}));
vi.mock("../models/presets/sync.js", () => ({
	startPresetModelsAutoSync: fake.step("startPresetModelsAutoSync", fake.stops.presetAutoSync),
}));
vi.mock("../pet/pet-idle-guard.js", () => ({ startPetIdleGuard: fake.step("startPetIdleGuard", undefined) }));
vi.mock("../pet-window.js", () => ({ initializePetWindow: fake.step("initializePetWindow", null) }));
vi.mock("../sandbox/capability.js", () => ({
	initializeSandboxCapability: fake.asyncStep("initializeSandboxCapability", fake.sandboxCapability),
}));
vi.mock("../tray-manager.js", () => ({ createTray: fake.step("createTray", undefined) }));
vi.mock("../updater.js", () => ({
	runUpgradeE2e: fake.asyncStep("runUpgradeE2e", undefined),
	updaterService: {
		setMainWindow: fake.step("updaterService.setMainWindow", undefined),
		onAppReady: fake.asyncStep("updaterService.onAppReady", undefined),
	},
}));
vi.mock("../working-copies/desktop-working-copies.js", () => ({
	getDesktopWorkingCopies: fake.step("getDesktopWorkingCopies", fake.workingCopies),
}));
vi.mock("../working-copies/working-copy-cleanup.js", () => ({
	startWorkingCopyCleanup: fake.step("startWorkingCopyCleanup", fake.stops.workingCopyCleanup),
}));
vi.mock("../worktrees/worktree-auto-cleanup-host.js", () => ({
	startDesktopWorktreeAutoCleanup: fake.step("startDesktopWorktreeAutoCleanup", fake.stops.worktreeAutoCleanup),
}));
vi.mock("./launch-requests.js", () => ({ registerProtocolClient: fake.step("registerProtocolClient", undefined) }));
vi.mock("./managed-runtime.js", () => ({
	initializeManagedRuntimeAndCli: fake.asyncStep("initializeManagedRuntimeAndCli", undefined),
}));

const appRoot = "/repo/apps/desktop";
const devMainEntryPath = "/repo/apps/desktop/dist/main/index.js";
const packagedCliAppPath = "/Applications/Vetta.app/Contents/Resources/cli-app/bin/darwin-arm64/vetta";
const log: MainLog = {
	info: (...args) => fake.events.push(["info", ...args]),
	warn: (...args) => fake.events.push(["warn", ...args]),
	error: (...args) => fake.events.push(["error", ...args]),
};
const runtimeManager = { initialize: async () => {}, applyEnv: () => {} };

function setup(existing: MainProcessHandles = {}) {
	const window = { destroyed: false };
	const mainWindow = { isDestroyed: () => window.destroyed } as unknown as BrowserWindow;
	const ipc = {
		warmSessionRuntime: fake.step("warmSessionRuntime", undefined),
		warmExternalInvocations: fake.step("warmExternalInvocations", undefined),
		preloadSpeechInput: fake.asyncStep("preloadSpeechInput", undefined),
	};
	const handles: MainProcessHandles = { ...existing, ipcTeardown: ipc as unknown as IpcTeardown };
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
			syncWindowsTaskbarIdentity: fake.step("syncWindowsTaskbarIdentity", undefined),
			ensureAppMonitorInitialized: fake.asyncStep("ensureAppMonitorInitialized", undefined),
		});
	return { window, mainWindow, handles, run };
}

/** 取出并清空目前记下的事件。 */
function drain(): unknown[][] {
	return fake.events.splice(0);
}

function eventNames(): unknown[] {
	return fake.events.map(([name]) => name);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(10_000);
	fake.events.length = 0;
	fake.failures.clear();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("runAfterRendererContentPaint", () => {
	it("主窗口已销毁时直接返回，不启动任何后续工作", () => {
		const { window, run } = setup();
		window.destroyed = true;

		run();

		expect(fake.events).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("按原顺序启动首屏后的工作，内容帧耗时从 renderer 启动算起", () => {
		const { mainWindow, handles, run } = setup();

		run();

		expect(drain()).toEqual([
			["info", "renderer content frame visible", { durationMs: 750, result: "painted" }],
			["registerProtocolClient", { isCliMode: false, devMainEntryPath }],
			["syncWindowsTaskbarIdentity"],
			["createTray"],
			["cleanupOldImageCaches"],
			["warmSessionRuntime"],
			["warmExternalInvocations"],
			["prewarmDesktopApplicationMcp"],
			["startPresetModelsAutoSync"],
			["startDesktopWorktreeAutoCleanup"],
			["getDesktopWorkingCopies"],
			["startWorkingCopyCleanup", fake.workingCopies],
			["ensureAppMonitorInitialized"],
			["initializePetWindow"],
			["startPetIdleGuard"],
			["syncAppshotGesture"],
			["updaterService.setMainWindow", mainWindow],
			["updaterService.onAppReady"],
			["runUpgradeE2e"],
			["reloadKnowledgePoller"],
			["imHost.bootstrap"],
		]);
		expect(handles.stopPresetAutoSync).toBe(fake.stops.presetAutoSync);
		expect(handles.stopWorktreeAutoCleanup).toBe(fake.stops.worktreeAutoCleanup);
		expect(handles.stopWorkingCopyCleanup).toBe(fake.stops.workingCopyCleanup);
	});

	it("托管运行时与 CLI、sandbox 探测延后 500ms，语音预热延后 8s", async () => {
		const { run } = setup();
		run();
		drain();

		await vi.advanceTimersByTimeAsync(499);
		expect(drain()).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(drain()).toEqual([
			["initializeManagedRuntimeAndCli", { runtimeManager, appRoot, devMainEntryPath, packagedCliAppPath, log }],
			["initializeSandboxCapability"],
			["info", "sandbox startup probe", fake.sandboxCapability, { durationMs: expect.any(Number) }],
		]);

		await vi.advanceTimersByTimeAsync(7_499);
		expect(drain()).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(drain()).toEqual([["preloadSpeechInput"]]);
	});

	it("语音预热到点时主窗口已关闭就跳过", async () => {
		const { window, run } = setup();
		run();
		window.destroyed = true;

		await vi.advanceTimersByTimeAsync(8_000);

		expect(eventNames()).not.toContain("preloadSpeechInput");
	});

	it("已有的后台任务句柄保持不变，不重复启动", () => {
		const existing = {
			stopPresetAutoSync: () => {},
			stopWorktreeAutoCleanup: () => {},
			stopWorkingCopyCleanup: () => {},
		};
		const { handles, run } = setup(existing);

		run();

		for (const name of [
			"startPresetModelsAutoSync",
			"startDesktopWorktreeAutoCleanup",
			"getDesktopWorkingCopies",
			"startWorkingCopyCleanup",
		]) {
			expect(eventNames()).not.toContain(name);
		}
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
		fake.failures.set("ensureAppMonitorInitialized", errors.appMonitor);
		fake.failures.set("syncAppshotGesture", errors.appshot);
		fake.failures.set("reloadKnowledgePoller", errors.knowledge);
		fake.failures.set("imHost.bootstrap", errors.imHost);
		fake.failures.set("initializeManagedRuntimeAndCli", errors.runtime);
		const { run } = setup();

		run();
		await vi.advanceTimersByTimeAsync(500);

		expect(fake.events.filter(([kind]) => kind === "warn" || kind === "error")).toEqual([
			["warn", "app monitor background initialization failed", errors.appMonitor],
			["error", "failed to sync appshot gesture", errors.appshot],
			["error", "failed to start knowledge poller:", errors.knowledge],
			["error", "im-host bootstrap failed", errors.imHost],
			["error", "deferred startup initialization failed", errors.runtime],
		]);
		expect(eventNames().filter((name) => name === "initializeSandboxCapability")).toEqual([
			"initializeSandboxCapability",
		]);
	});
});
