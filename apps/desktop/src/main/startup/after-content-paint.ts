import type { BrowserWindow } from "electron";
import { prewarmDesktopApplicationMcp } from "../agent-runtime/composition.js";
import type { RendererPaintResult } from "../app-lifecycle.js";
import { getImHost } from "../im-host/index.js";
import { cleanupOldImageCaches } from "../image-cache/image-cache-service.js";
import { syncAppshotGesture } from "../ipc/appshot.js";
import { reloadKnowledgePoller } from "../knowledge/poller.js";
import { startPresetModelsAutoSync } from "../models/presets/sync.js";
import { startPetIdleGuard } from "../pet/pet-idle-guard.js";
import { initializePetWindow } from "../pet-window.js";
import type { RuntimeManager } from "../runtimes/manager.js";
import { initializeSandboxCapability } from "../sandbox/capability.js";
import { createTray } from "../tray-manager.js";
import { runUpgradeE2e, updaterService } from "../updater.js";
import { getDesktopWorkingCopies } from "../working-copies/desktop-working-copies.js";
import { startWorkingCopyCleanup } from "../working-copies/working-copy-cleanup.js";
import { startDesktopWorktreeAutoCleanup } from "../worktrees/worktree-auto-cleanup-host.js";
import { registerProtocolClient } from "./launch-requests.js";
import { initializeManagedRuntimeAndCli } from "./managed-runtime.js";
import type { MainLog, MainProcessHandles } from "./types.js";

export interface AfterContentPaintDeps {
	mainWindow: BrowserWindow;
	rendererBootStartedAt: number;
	handles: MainProcessHandles;
	log: MainLog;
	isCliMode: boolean;
	appRoot: string;
	devMainEntryPath: string;
	packagedCliAppPath: string;
	runtimeManager: Pick<RuntimeManager, "initialize" | "applyEnv">;
	syncWindowsTaskbarIdentity: () => void;
	ensureAppMonitorInitialized: () => Promise<void>;
}

// sandbox 会在首次请求 sandbox mode 时按需探测；主动预热放到真实内容绘制后，
// 避免与 renderer 首屏和会话恢复竞争。
async function initializeSandbox(log: MainLog): Promise<void> {
	const sandboxProbeStartedAt = Date.now();
	const capability = await initializeSandboxCapability();
	log.info("sandbox startup probe", capability, { durationMs: Date.now() - sandboxProbeStartedAt });
}

/** 首屏真实内容绘制后才启动的工作：都不在冷启动关键路径上，顺序即启动顺序。 */
export function runAfterRendererContentPaint(
	contentPaintResult: RendererPaintResult,
	{
		mainWindow,
		rendererBootStartedAt,
		handles,
		log,
		isCliMode,
		appRoot,
		devMainEntryPath,
		packagedCliAppPath,
		runtimeManager,
		syncWindowsTaskbarIdentity,
		ensureAppMonitorInitialized,
	}: AfterContentPaintDeps,
): void {
	if (mainWindow.isDestroyed()) return;
	log.info("renderer content frame visible", {
		durationMs: Date.now() - rendererBootStartedAt,
		result: contentPaintResult,
	});

	// 协议注册、任务栏快捷方式同步、系统托盘与图片缓存清理均放到首屏内容绘制后，
	// 避免在 cold start 关键路径上产生注册表/文件系统 I/O 与原生 UI 创建开销。
	registerProtocolClient({ isCliMode, devMainEntryPath });
	syncWindowsTaskbarIdentity();
	createTray();
	void cleanupOldImageCaches();

	// 共享 runtime 懒初始化 + 应用级 MCP 预热 + 外部 CLI 预热放在首屏内容绘制后，避免阻塞 markReady()。
	handles.ipcTeardown?.warmSessionRuntime();
	handles.ipcTeardown?.warmExternalInvocations();
	void prewarmDesktopApplicationMcp();

	// 预设服务商模型列表每 12 小时自动同步一次，延后到首屏内容绘制后启动。
	if (!handles.stopPresetAutoSync) {
		handles.stopPresetAutoSync = startPresetModelsAutoSync();
	}

	// 按「设置 → 存储」里的规则自动清理 Vetta 建的 worktree（#165）；首次在启动两分钟后。
	handles.stopWorktreeAutoCleanup ??= startDesktopWorktreeAutoCleanup();
	// 蜂群工蜂的工作副本同样只增不减：删掉长期没用、又没有未落地改动的。
	handles.stopWorkingCopyCleanup ??= startWorkingCopyCleanup(getDesktopWorkingCopies());

	// 语音识别宿主（Windows 上加载 sherpa-onnx DLL + Zipformer 权重）延迟到冷启动安静期再预热；
	// 若用户在此之前主动点击语音输入，start() 会按需立即初始化。
	const speechPreloadTimer = setTimeout(() => {
		if (mainWindow.isDestroyed()) return;
		void handles.ipcTeardown?.preloadSpeechInput();
	}, 8_000);
	speechPreloadTimer.unref?.();

	// App Monitor 是纯旁路能力：迁移和历史统计读取不得阻塞 renderer 或业务 IPC。
	void ensureAppMonitorInitialized().catch((error: unknown) => {
		log.warn("app monitor background initialization failed", error);
	});

	const deferredStartupTimer = setTimeout(() => {
		void Promise.all([
			initializeManagedRuntimeAndCli({
				runtimeManager,
				appRoot,
				devMainEntryPath,
				packagedCliAppPath,
				log,
			}),
			initializeSandbox(log),
		]).catch((error: unknown) => {
			log.error("deferred startup initialization failed", error);
		});
	}, 500);
	deferredStartupTimer.unref?.();

	initializePetWindow();
	startPetIdleGuard();
	// Appshot：据配置启停「双键同按」手势监听。
	void syncAppshotGesture().catch((err) => {
		log.error("failed to sync appshot gesture", err);
	});

	// 启动 Updater：绑定主窗口并在打包环境后台检查一次
	updaterService.setMainWindow(mainWindow);
	void updaterService.onAppReady();
	void runUpgradeE2e();

	void reloadKnowledgePoller().catch((err) => {
		log.error("failed to start knowledge poller:", err);
	});

	// Bootstrap IM bridge subsystem (im-gateway sidecar). Errors during
	// bootstrap are non-fatal — IM is an opt-in feature and the rest of
	// the desktop-app must keep working.
	void getImHost()
		.bootstrap()
		.catch((err: unknown) => {
			log.error("im-host bootstrap failed", err);
		});
}
