/**
 * 退出前的优雅清理（IM sidecar、运行时文件锁、本地 RPC、全局键盘监听…）。
 *
 * 单独成模块而不是留在 main.ts 的 `before-quit` 里，是因为**更新安装必须先跑完
 * 清理、再把终止时机交给 Squirrel.Mac**：
 *
 * `before-quit` 的实现是 `preventDefault()` → 异步清理 → `app.exit(0)`。硬 exit
 * 会在 Squirrel 的 `relaunchToInstallUpdate` 异步链（写状态 → 校验更新包 → 经
 * launchd 拉起 ShipIt → 终止 app）走到「拉起 ShipIt」之前就打死进程，实测整个
 * 清理只用 41ms，ShipIt 从未被 spawn，用户看到「点了重启，应用关了，但还是旧
 * 版本」。原生 Electron 没有这个 handler，所以标准更新流程是能work的。
 *
 * 因此更新路径调用 {@link runQuitCleanup} 自行完成清理，此后 `before-quit` 直通
 * （不 preventDefault、不 exit），进程的终止时机由 Squirrel 决定。
 *
 * 「应用正在退出」标记也放在这里：托盘退出、`before-quit` 与更新安装三条退出路径
 * 都要先置位它，主窗口 close 守卫读它。
 */

export type QuitCleanup = () => Promise<void>;

/** 普通退出时等待优雅清理的上限；超时后强制退出，避免外部资源卡死导致进程长期滞留。 */
export const DEFAULT_QUIT_CLEANUP_TIMEOUT_MS = 5_000;

export interface BeforeQuitDependencies {
	readonly preventDefault: () => void;
	/** 清理开始前立即隐藏所有可见窗口，让用户点击托盘退出后窗口与托盘图标同步消失。 */
	readonly hideWindows: () => void;
	readonly exit: (code: number) => void;
	readonly timeoutMs?: number;
	readonly onTimeout?: (timeoutMs: number) => void;
	/** 清理 reject 时上报；之后照常 exit(0)——窗口已经隐藏，不退出进程就会一直留在后台。 */
	readonly onCleanupError?: (error: unknown) => void;
}

/** 写步骤失败日志所需的最小 logger 形状；quit-cleanup-steps.ts 直接传主进程 logger。 */
export interface QuitStepLog {
	error(message: string, error: unknown): void;
}

export interface QuitStepRunner {
	/** 同步步骤：当场执行完，抛错只记日志。 */
	run(name: string, step: () => void): void;
	/** 异步步骤：调用时即开始执行；返回的 Promise 不会 reject，可以先发起、稍后再和别的步骤一起等。 */
	runAsync(name: string, step: () => unknown): Promise<void>;
}

/**
 * 退出清理的每一步都经过它：某一步失败只记日志（带步骤名），不打断后面的步骤——
 * 否则前面一步抛错，终端里拉起的进程、session 文件锁、IM sidecar 都会漏收。
 * 顺序与并发分组仍由调用方逐行写明：那份顺序是刻意安排的，不交给各模块自注册。
 */
export function createQuitStepRunner(log: QuitStepLog): QuitStepRunner {
	const reportFailure = (name: string, error: unknown) => log.error(`quit cleanup step failed: ${name}`, error);
	return {
		run(name, step) {
			try {
				step();
			} catch (error) {
				reportFailure(name, error);
			}
		},
		async runAsync(name, step) {
			try {
				await step();
			} catch (error) {
				reportFailure(name, error);
			}
		},
	};
}

let cleanup: QuitCleanup | undefined;
let started = false;
let quitting = false;

/**
 * 标记应用正在退出。主窗口 close 守卫只有看到它才放行关闭，否则把关闭改成隐藏；
 * Squirrel.Mac 走 NSApp terminate 语义，任一窗口拦下 close 都会取消整个终止流程。
 */
export function markAppQuitting(): void {
	quitting = true;
}

export function isAppQuitting(): boolean {
	return quitting;
}

/** main.ts 在启动时注册真正的清理实现。 */
export function setQuitCleanup(fn: QuitCleanup): void {
	cleanup = fn;
}

/** 清理是否已经开始（或完成）。`before-quit` 据此决定是否还要接管退出流程。 */
export function isQuitCleanupStarted(): boolean {
	return started;
}

/** 幂等：重复调用只会执行一次。 */
export async function runQuitCleanup(): Promise<void> {
	if (started) return;
	started = true;
	await cleanup?.();
}

/**
 * `before-quit` 的统一编排：先立即隐藏窗口，再在有界时间内跑完退出清理并退出进程；
 * 清理超时或 reject 都照常退出。
 *
 * 如果清理已由更新安装路径提前启动，必须直通（不 preventDefault、不隐藏、不 exit），
 * 把进程终止时机交回 Squirrel.Mac。
 */
export async function executeBeforeQuit(dependencies: BeforeQuitDependencies): Promise<void> {
	if (isQuitCleanupStarted()) return;
	markAppQuitting();
	dependencies.preventDefault();
	dependencies.hideWindows();

	const timeoutMs = dependencies.timeoutMs ?? DEFAULT_QUIT_CLEANUP_TIMEOUT_MS;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let timedOut = false;
	try {
		await Promise.race([
			runQuitCleanup(),
			new Promise<void>((resolve) => {
				timer = setTimeout(() => {
					timedOut = true;
					resolve();
				}, timeoutMs);
				timer.unref?.();
			}),
		]);
	} catch (error) {
		dependencies.onCleanupError?.(error);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
	if (timedOut) dependencies.onTimeout?.(timeoutMs);
	dependencies.exit(0);
}

/** 仅供测试重置模块级状态。 */
export function resetQuitCleanupForTest(): void {
	cleanup = undefined;
	started = false;
	quitting = false;
}
