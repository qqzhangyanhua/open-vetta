import type { IpcTeardown } from "../ipc/index.js";
import type { DesktopLocalRpcServerHandle } from "../local-rpc/server.js";

/** 启动步骤用到的主进程 logger 形状；main.ts 经参数传入 `getAppLogger("main")`。 */
export interface MainLog {
	info(...args: unknown[]): void;
	warn(...args: unknown[]): void;
	error(...args: unknown[]): void;
}

/**
 * 主进程启动过程中产生、窗口关闭与退出清理时要收掉的句柄。
 * 只有 main.ts 创建这一份记录；需要读写它的启动步骤经参数拿到同一个对象。
 */
export interface MainProcessHandles {
	ipcTeardown?: IpcTeardown;
	teardownSchedulerIpc?: () => void;
	teardownBatchTasksIpc?: () => void;
	stopPresetAutoSync?: () => void;
	stopWorktreeAutoCleanup?: () => void;
	stopWorkingCopyCleanup?: () => void;
	localRpcServer?: DesktopLocalRpcServerHandle;
	appMonitorInitializationPromise?: Promise<void>;
}
