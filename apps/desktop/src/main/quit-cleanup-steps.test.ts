import { beforeEach, describe, expect, it, vi } from "vitest";
import { runMainQuitCleanup } from "./quit-cleanup-steps.js";
import type { MainLog, MainProcessHandles } from "./startup/types.js";

const fake = vi.hoisted(() => {
	const events: string[] = [];
	const state = { fail: false };
	// 同步步骤：被调用即记一笔；fail 模式下随后抛错。
	const syncStep = (name: string) => () => {
		events.push(name);
		if (state.fail) throw new Error(`${name} failed`);
	};
	// 异步步骤：调用时记 start，下一个宏任务才记 end，由此看出哪些步骤被等待、哪些并发。
	const asyncStep = (name: string) => () => {
		events.push(`${name} start`);
		return new Promise<void>((resolve, reject) => {
			setTimeout(() => {
				events.push(`${name} end`);
				if (state.fail) reject(new Error(`${name} failed`));
				else resolve();
			}, 0);
		});
	};
	return { events, state, syncStep, asyncStep, imHostStatus: { sidecarPid: 4242 as number | undefined } };
});

vi.mock("./abilities/open-marketplace/open-marketplace-mcp-runtime-host.js", () => ({
	stopAllOpenMarketplaceMcpRuntimes: fake.asyncStep("stopAllOpenMarketplaceMcpRuntimes"),
}));
vi.mock("./app-monitor/app-monitor-service.js", () => ({ shutdownAppMonitor: fake.asyncStep("shutdownAppMonitor") }));
vi.mock("./batch-tasks/batch-task-executor.js", () => ({
	shutdownBatchTaskExecutor: fake.asyncStep("shutdownBatchTaskExecutor"),
}));
vi.mock("./browser-automation/index.js", () => ({
	shutdownBrowserAutomationService: fake.asyncStep("shutdownBrowserAutomationService"),
}));
vi.mock("./hang-watchdog/host.js", () => ({ stopDesktopHangWatchdog: fake.syncStep("stopDesktopHangWatchdog") }));
vi.mock("./im-host/index.js", () => ({
	getImHost: () => ({
		getStatus: () => fake.imHostStatus,
		shutdownForQuit: fake.asyncStep("imHost.shutdownForQuit"),
	}),
}));
vi.mock("./ipc/external-invocation.js", () => ({
	externalInvocationService: () => ({ shutdown: fake.syncStep("externalInvocation.shutdown") }),
}));
vi.mock("./ipc/fs.js", () => ({
	disposeAllRemoteDirectoryWatchers: fake.syncStep("disposeAllRemoteDirectoryWatchers"),
}));
vi.mock("./ipc/terminal.js", () => ({ disposeAllTerminals: fake.syncStep("disposeAllTerminals") }));
vi.mock("./knowledge/poller.js", () => ({ shutdownKnowledgePoller: fake.asyncStep("shutdownKnowledgePoller") }));
vi.mock("./plugins/command-spawner.js", () => ({ stopAllPluginSpawns: fake.syncStep("stopAllPluginSpawns") }));
vi.mock("./plugins/plugin-dev-watch.js", () => ({ stopAllPluginDevWatches: fake.syncStep("stopAllPluginDevWatches") }));
vi.mock("./remote-control/desktop-remote-access-instance.js", () => ({
	shutdownDesktopRemoteAccess: fake.asyncStep("shutdownDesktopRemoteAccess"),
}));
vi.mock("./remote-control/desktop-remote-desktop-host.js", () => ({
	stopDesktopRemoteDesktopHost: fake.asyncStep("stopDesktopRemoteDesktopHost"),
}));
vi.mock("./runtime.js", () => ({
	beginSharedRuntimeShutdown: fake.syncStep("beginSharedRuntimeShutdown"),
	disposeSharedRuntime: fake.asyncStep("disposeSharedRuntime"),
}));
vi.mock("./scheduler/scheduler.js", () => ({ shutdownScheduler: fake.asyncStep("shutdownScheduler") }));
vi.mock("./ssh/port-forward-service.js", () => ({
	disposeSshPortForwardService: fake.syncStep("disposeSshPortForwardService"),
}));
vi.mock("./ssh/ssh-runtime.js", () => ({ disposeSshRuntime: fake.syncStep("disposeSshRuntime") }));
vi.mock("./uiohook-gestures.js", () => ({ stopAllUiohookConsumers: fake.asyncStep("stopAllUiohookConsumers") }));

function createHandles(): MainProcessHandles {
	return {
		teardownSchedulerIpc: fake.syncStep("teardownSchedulerIpc"),
		teardownBatchTasksIpc: fake.syncStep("teardownBatchTasksIpc"),
		stopPresetAutoSync: fake.syncStep("stopPresetAutoSync"),
		stopWorktreeAutoCleanup: fake.syncStep("stopWorktreeAutoCleanup"),
		stopWorkingCopyCleanup: fake.syncStep("stopWorkingCopyCleanup"),
		localRpcServer: {
			endpoint: { transport: "http", url: "http://127.0.0.1:1", token: "token" },
			close: fake.asyncStep("localRpcServer.close"),
		},
	};
}

function createLog() {
	const errors: string[] = [];
	const log: MainLog = {
		info: (message) => fake.events.push(`log ${String(message)}`),
		warn: vi.fn(),
		error: (message) => errors.push(String(message)),
	};
	return { log, errors };
}

beforeEach(() => {
	fake.events.length = 0;
	fake.state.fail = false;
	fake.imHostStatus.sidecarPid = 4242;
});

describe("runMainQuitCleanup", () => {
	it("按既定顺序收尾：先同步收掉进程，再并发等一组 shutdown，最后依次关 IM、本地 RPC、共享 runtime 与 App Monitor", async () => {
		const handles = createHandles();
		const { log, errors } = createLog();

		await runMainQuitCleanup({
			handles,
			log,
			ensureAppMonitorInitialized: fake.asyncStep("ensureAppMonitorInitialized"),
		});

		expect(fake.events).toEqual([
			"log quit cleanup started",
			"disposeAllRemoteDirectoryWatchers",
			"disposeSshPortForwardService",
			"disposeSshRuntime",
			"shutdownDesktopRemoteAccess start",
			"shutdownDesktopRemoteAccess end",
			"stopDesktopRemoteDesktopHost start",
			"stopDesktopRemoteDesktopHost end",
			"beginSharedRuntimeShutdown",
			"shutdownKnowledgePoller start",
			"teardownSchedulerIpc",
			"teardownBatchTasksIpc",
			"stopWorktreeAutoCleanup",
			"stopWorkingCopyCleanup",
			"stopPresetAutoSync",
			"stopAllUiohookConsumers start",
			"stopAllPluginDevWatches",
			"stopAllPluginSpawns",
			"disposeAllTerminals",
			"externalInvocation.shutdown",
			"shutdownScheduler start",
			"shutdownBatchTaskExecutor start",
			"shutdownBrowserAutomationService start",
			"stopAllOpenMarketplaceMcpRuntimes start",
			"shutdownKnowledgePoller end",
			"stopAllUiohookConsumers end",
			"shutdownScheduler end",
			"shutdownBatchTaskExecutor end",
			"shutdownBrowserAutomationService end",
			"stopAllOpenMarketplaceMcpRuntimes end",
			"imHost.shutdownForQuit start",
			"imHost.shutdownForQuit end",
			"localRpcServer.close start",
			"localRpcServer.close end",
			"disposeSharedRuntime start",
			"disposeSharedRuntime end",
			"ensureAppMonitorInitialized start",
			"ensureAppMonitorInitialized end",
			"shutdownAppMonitor start",
			"shutdownAppMonitor end",
			"stopDesktopHangWatchdog",
			"log quit cleanup finished",
		]);
		expect(errors).toEqual([]);
		expect(handles).toEqual({
			teardownSchedulerIpc: undefined,
			teardownBatchTasksIpc: undefined,
			stopPresetAutoSync: undefined,
			stopWorktreeAutoCleanup: undefined,
			stopWorkingCopyCleanup: undefined,
			localRpcServer: undefined,
		});
	});

	it("IM sidecar 没在跑时不调用 shutdownForQuit", async () => {
		fake.imHostStatus.sidecarPid = undefined;
		const { log } = createLog();

		await runMainQuitCleanup({
			handles: createHandles(),
			log,
			ensureAppMonitorInitialized: fake.asyncStep("ensureAppMonitorInitialized"),
		});

		expect(fake.events).not.toContain("imHost.shutdownForQuit start");
		expect(fake.events.at(-1)).toBe("log quit cleanup finished");
	});

	it("每一步都失败时逐步记下步骤名并继续，后面的步骤一个不漏", async () => {
		fake.state.fail = true;
		const { log, errors } = createLog();

		await runMainQuitCleanup({
			handles: createHandles(),
			log,
			ensureAppMonitorInitialized: fake.asyncStep("ensureAppMonitorInitialized"),
		});

		expect(errors).toEqual(
			[
				"remote directory watchers",
				"ssh port forwarding",
				"ssh runtime",
				"remote access",
				"remote desktop host",
				"begin shared runtime shutdown",
				"scheduler ipc",
				"batch tasks ipc",
				"worktree auto cleanup",
				"working copy cleanup",
				"preset auto sync",
				"plugin dev watches",
				"plugin spawns",
				"terminals",
				"external invocation",
				"knowledge poller",
				"uiohook consumers",
				"scheduler",
				"batch task executor",
				"browser automation",
				"marketplace mcp runtimes",
				"im-host",
				"local rpc server",
				"shared runtime",
				"app monitor",
				"hang watchdog",
			].map((name) => `quit cleanup step failed: ${name}`),
		);
		// App Monitor 初始化失败时不再调用 shutdownAppMonitor，其余步骤照常执行到最后。
		expect(fake.events).not.toContain("shutdownAppMonitor start");
		expect(fake.events.at(-1)).toBe("log quit cleanup finished");
	});
});
