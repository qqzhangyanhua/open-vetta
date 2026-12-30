/**
 * 桌面端类型化 IPC 合同（ADR-0198）。
 *
 * 每个通道只声明一次：运行时它仍是原来的通道名字符串，类型上额外带着
 * renderer → main 的实参元组和返回值（invoke），或 main → renderer 的推送实参元组（event）。
 * preload 的 `invokeIpc` / `onIpc`、main 的 `handleIpc` 和这里的 `sendIpc` 只接受合同里的通道，
 * 参数与返回值都从通道推导：裸字符串、把 event 当 invoke 用、返回值与合同不符都编译不过。
 */

declare const contract: unique symbol;

/** renderer → main 的请求通道：`Args` 是渲染端实参元组，`Result` 是 main 处理器的返回值。 */
export type IpcInvokeChannel<Args extends unknown[] = unknown[], Result = unknown> = string & {
	readonly [contract]: { readonly kind: "invoke"; readonly args: Args; readonly result: Result };
};

/** main → renderer 的推送通道：`Args` 是 main 发出、渲染端处理器收到的实参元组，`[]` 表示不带载荷。 */
export type IpcEventChannel<Args extends unknown[] = unknown[]> = string & {
	readonly [contract]: { readonly kind: "event"; readonly args: Args };
};

export type IpcInvokeArgs<C extends IpcInvokeChannel> = C[typeof contract]["args"];
export type IpcInvokeResult<C extends IpcInvokeChannel> = C[typeof contract]["result"];
export type IpcEventArgs<C extends IpcEventChannel> = C[typeof contract]["args"];

type UnknownArgs<Args extends unknown[]> = { [K in keyof Args]: unknown };

/**
 * main 处理器收到的参数：个数、标签和可选性与合同一致，类型一律是 `unknown`。
 * 渲染端和插件都可能传来任意值，处理器必须显式校验后再交给业务服务。
 */
export type IpcHandlerArgs<C extends IpcInvokeChannel> = UnknownArgs<IpcInvokeArgs<C>>;

export function invokeChannel<Args extends unknown[], Result>(name: string): IpcInvokeChannel<Args, Result> {
	return name as IpcInvokeChannel<Args, Result>;
}

export function eventChannel<Args extends unknown[] = []>(name: string): IpcEventChannel<Args> {
	return name as IpcEventChannel<Args>;
}

/** 推送目标的最小形状，`WebContents` 满足它；不依赖 electron，业务模块里的广播也能直接用。 */
export interface IpcEventTarget {
	send(channel: string, ...args: unknown[]): void;
}

export function sendIpc<C extends IpcEventChannel>(target: IpcEventTarget, channel: C, ...args: IpcEventArgs<C>): void {
	target.send(channel, ...args);
}
