import { stopAllOpenMarketplaceMcpRuntimes } from "./abilities/open-marketplace/open-marketplace-mcp-runtime-host.js";
import { shutdownAppMonitor } from "./app-monitor/app-monitor-service.js";
import { shutdownBatchTaskExecutor } from "./batch-tasks/batch-task-executor.js";
import { shutdownBrowserAutomationService } from "./browser-automation/index.js";
import { stopDesktopHangWatchdog } from "./hang-watchdog/host.js";
import { getImHost } from "./im-host/index.js";
import { externalInvocationService } from "./ipc/external-invocation.js";
import { disposeAllRemoteDirectoryWatchers } from "./ipc/fs.js";
import { disposeAllTerminals } from "./ipc/terminal.js";
import { shutdownKnowledgePoller } from "./knowledge/poller.js";
import { stopAllPluginSpawns } from "./plugins/command-spawner.js";
import { stopAllPluginDevWatches } from "./plugins/plugin-dev-watch.js";
import { createQuitStepRunner } from "./quit-cleanup.js";
import { shutdownDesktopRemoteAccess } from "./remote-control/desktop-remote-access-instance.js";
import { stopDesktopRemoteDesktopHost } from "./remote-control/desktop-remote-desktop-host.js";
import { beginSharedRuntimeShutdown, disposeSharedRuntime } from "./runtime.js";
import { shutdownScheduler } from "./scheduler/scheduler.js";
import { disposeSshPortForwardService } from "./ssh/port-forward-service.js";
import { disposeSshRuntime } from "./ssh/ssh-runtime.js";
import type { MainLog, MainProcessHandles } from "./startup/types.js";
import { stopAllUiohookConsumers } from "./uiohook-gestures.js";

/**
 * 主进程的退出清理表，由 main.ts 注册给 quit-cleanup 模块。顺序与并发分组是刻意安排的，逐行写在这里。
 *
 * 先发起 Knowledge 中止，再等待本地 RPC 关闭。进行中的 `knowledge.manage`
 * Action 会因 Session abort 自然结束，避免 server.close() 等待活动请求而与
 * Knowledge shutdown 形成环形等待。
 */
export async function runMainQuitCleanup({
	handles,
	log,
	ensureAppMonitorInitialized,
}: {
	handles: MainProcessHandles;
	log: MainLog;
	ensureAppMonitorInitialized: () => Promise<void>;
}): Promise<void> {
	log.info("quit cleanup started");
	// 每一步（包括以后新增的）都经过 step：某一步失败只记日志，不跳过后面的步骤。
	const step = createQuitStepRunner(log);
	// 远程 SSH 监听、端口转发巡检与连接最先同步中止：既不让本地 ssh / helper / 转发子进程
	// 残留，也立刻解除可能卡在 SSH I/O 或口令等待上的远程访问、会话创建与 disposeSharedRuntime。
	step.run("remote directory watchers", disposeAllRemoteDirectoryWatchers);
	step.run("ssh port forwarding", disposeSshPortForwardService);
	step.run("ssh runtime", disposeSshRuntime);
	await step.runAsync("remote access", shutdownDesktopRemoteAccess);
	await step.runAsync("remote desktop host", stopDesktopRemoteDesktopHost);
	step.run("begin shared runtime shutdown", beginSharedRuntimeShutdown);
	const knowledgeShutdown = step.runAsync("knowledge poller", shutdownKnowledgePoller);
	step.run("scheduler ipc", () => {
		handles.teardownSchedulerIpc?.();
		handles.teardownSchedulerIpc = undefined;
	});
	step.run("batch tasks ipc", () => {
		handles.teardownBatchTasksIpc?.();
		handles.teardownBatchTasksIpc = undefined;
	});
	step.run("worktree auto cleanup", () => {
		handles.stopWorktreeAutoCleanup?.();
		handles.stopWorktreeAutoCleanup = undefined;
	});
	step.run("working copy cleanup", () => {
		handles.stopWorkingCopyCleanup?.();
		handles.stopWorkingCopyCleanup = undefined;
	});
	step.run("preset auto sync", () => {
		handles.stopPresetAutoSync?.();
		handles.stopPresetAutoSync = undefined;
	});

	// 退出前注销全部全局键盘监听消费者（appshot 双键同按）。
	// 必须等它完成：uiohook worker 要自己跑完 uIOhook.stop()，否则进程退出时
	// uiohook-napi 的 env cleanup hook 会 SIGTRAP（macOS「意外退出」弹窗）。
	const uiohookShutdown = step.runAsync("uiohook consumers", stopAllUiohookConsumers);

	// 停掉插件开发会话和插件命令拉起的长驻进程。
	step.run("plugin dev watches", stopAllPluginDevWatches);
	step.run("plugin spawns", stopAllPluginSpawns);

	// 终端里跑着的东西同样是我们拉起来的进程，退出时必须收掉：不收的话用户看到应用关了、
	// 面板没了，dev server 还占着端口在后台跑。同步、且排在所有 await 之前——后面任何
	// 一步卡住，都不该连累到「关掉我启动的进程」这件事。
	step.run("terminals", disposeAllTerminals);
	step.run("external invocation", () => externalInvocationService().shutdown());

	await Promise.all([
		step.runAsync("scheduler", shutdownScheduler),
		step.runAsync("batch task executor", shutdownBatchTaskExecutor),
		step.runAsync("browser automation", shutdownBrowserAutomationService),
		step.runAsync("marketplace mcp runtimes", stopAllOpenMarketplaceMcpRuntimes),
		knowledgeShutdown,
		uiohookShutdown,
	]);

	await step.runAsync("im-host", async () => {
		const host = getImHost();
		if (host.getStatus().sidecarPid) await host.shutdownForQuit();
	});
	// 退出前统一释放共享 RuntimeHost 持有的所有 session 文件锁，
	// 避免 .lock 残留，下次启动还要靠 stale-detection 才能回收。
	await step.runAsync("local rpc server", () => handles.localRpcServer?.close());
	handles.localRpcServer = undefined;
	await step.runAsync("shared runtime", disposeSharedRuntime);
	await step.runAsync("app monitor", async () => {
		await ensureAppMonitorInitialized();
		await shutdownAppMonitor();
	});
	step.run("hang watchdog", stopDesktopHangWatchdog);
	log.info("quit cleanup finished");
}
