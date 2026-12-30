import type { IpcMainInvokeEvent } from "electron";
import { ipcMain } from "electron";
import type { IpcHandlerArgs, IpcInvokeChannel, IpcInvokeResult } from "../../shared/ipc-contract.js";

/**
 * 按合同注册 invoke 处理器（ADR-0198）：channel 必须来自合同，返回值必须满足合同，
 * 参数一律按 `unknown` 接收、由处理器显式校验。返回的函数注销这个处理器。
 */
export function handleIpc<C extends IpcInvokeChannel>(
	channel: C,
	handler: (event: IpcMainInvokeEvent, ...args: IpcHandlerArgs<C>) => IpcInvokeResult<C> | Promise<IpcInvokeResult<C>>,
): () => void {
	ipcMain.handle(channel, handler);
	return () => ipcMain.removeHandler(channel);
}

/** 把多个注销函数合成一个，按传入顺序依次执行。 */
export function composeDisposers(...disposers: Array<() => void>): () => void {
	return () => {
		for (const dispose of disposers) dispose();
	};
}
