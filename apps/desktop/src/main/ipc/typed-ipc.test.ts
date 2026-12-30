import type { IpcRenderer, IpcRendererEvent } from "electron";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { invokeIpc, onIpc } from "../../preload/apis/helper.js";
import type {
	IpcEventArgs,
	IpcEventTarget,
	IpcHandlerArgs,
	IpcInvokeArgs,
	IpcInvokeResult,
} from "../../shared/ipc-contract.js";
import { eventChannel, invokeChannel, sendIpc } from "../../shared/ipc-contract.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: IpcRendererEvent, ...args: unknown[]) => void;

const bridge = vi.hoisted(() => ({ handlers: new Map<string, MainHandler>() }));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (bridge.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			bridge.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			bridge.handlers.delete(channel);
		},
	},
}));

const DEMO = {
	RENAME: invokeChannel<[id: string, name?: string], { id: string; name: string }>("test:rename"),
	PING: invokeChannel<[], void>("test:ping"),
	CHANGED: eventChannel("test:changed"),
	PROGRESS: eventChannel<[progress: { percent: number }]>("test:progress"),
} as const;

/** 合同的两端：renderer 侧的 IpcRenderer 调到 fake ipcMain，main 侧的推送目标回到同一组监听。 */
function connect(): {
	readonly ipc: IpcRenderer;
	readonly webContents: IpcEventTarget;
	readonly listenerCount: () => number;
} {
	const listeners = new Map<string, Set<IpcListener>>();
	const webContents: IpcEventTarget = {
		send: (channel, ...args) => {
			for (const listener of listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
		},
	};
	const ipc = {
		invoke: async (channel: string, ...args: unknown[]) => {
			const handler = bridge.handlers.get(channel);
			if (!handler) throw new Error(`No handler registered for '${channel}'`);
			return handler({ sender: webContents }, ...args);
		},
		on: (channel: string, listener: IpcListener) => {
			listeners.set(channel, (listeners.get(channel) ?? new Set<IpcListener>()).add(listener));
		},
		removeListener: (channel: string, listener: IpcListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;
	return {
		ipc,
		webContents,
		listenerCount: () => [...listeners.values()].reduce((count, set) => count + set.size, 0),
	};
}

describe("typed IPC contract", () => {
	afterEach(() => {
		bridge.handlers.clear();
	});

	it("invokes a contract channel end to end and its disposer removes the handler", async () => {
		const { ipc } = connect();
		const dispose = handleIpc(DEMO.RENAME, (_event, id, name) => {
			expectTypeOf(id).toBeUnknown();
			expectTypeOf(name).toBeUnknown();
			if (typeof id !== "string") throw new Error("id must be a string");
			return { id, name: typeof name === "string" ? name : id };
		});

		const renamed = invokeIpc(ipc, DEMO.RENAME, "a1", "Alpha");
		expectTypeOf(renamed).toEqualTypeOf<Promise<{ id: string; name: string }>>();
		expect(await renamed).toEqual({ id: "a1", name: "Alpha" });
		expect(await invokeIpc(ipc, DEMO.RENAME, "b2")).toEqual({ id: "b2", name: "b2" });

		dispose();
		expect(bridge.handlers.has(DEMO.RENAME)).toBe(false);
		await expect(invokeIpc(ipc, DEMO.RENAME, "a1")).rejects.toThrow("No handler registered for 'test:rename'");
	});

	it("composes disposers so one teardown removes every registered channel", () => {
		const order: string[] = [];
		const teardown = composeDisposers(
			() => order.push("unsubscribe"),
			handleIpc(DEMO.RENAME, (_event, id) => ({ id: String(id), name: "" })),
			handleIpc(DEMO.PING, () => undefined),
			() => order.push("last"),
		);
		expect([...bridge.handlers.keys()]).toEqual([DEMO.RENAME, DEMO.PING]);

		teardown();
		expect(bridge.handlers.size).toBe(0);
		expect(order).toEqual(["unsubscribe", "last"]);
		// ipcMain.handle 对已注册的 channel 会抛错，注销干净才能重新注册。
		expect(() => handleIpc(DEMO.PING, () => undefined)()).not.toThrow();
	});

	it("delivers pushes with exactly the payload main sent", () => {
		const { ipc, webContents, listenerCount } = connect();
		const progress: Array<{ percent: number }> = [];
		const changed: unknown[][] = [];
		const stopProgress = onIpc(ipc, DEMO.PROGRESS, (payload) => {
			expectTypeOf(payload).toEqualTypeOf<{ percent: number }>();
			progress.push(payload);
		});
		const stopChanged = onIpc(ipc, DEMO.CHANGED, (...args) => changed.push(args));

		sendIpc(webContents, DEMO.PROGRESS, { percent: 40 });
		sendIpc(webContents, DEMO.CHANGED);
		expect(progress).toEqual([{ percent: 40 }]);
		expect(changed).toEqual([[]]);

		stopProgress();
		stopChanged();
		expect(listenerCount()).toBe(0);
		sendIpc(webContents, DEMO.PROGRESS, { percent: 80 });
		expect(progress).toEqual([{ percent: 40 }]);
	});

	it("derives argument, result and payload types from the channel alone", () => {
		expectTypeOf<IpcInvokeArgs<typeof DEMO.RENAME>>().toEqualTypeOf<[id: string, name?: string]>();
		expectTypeOf<IpcInvokeResult<typeof DEMO.RENAME>>().toEqualTypeOf<{ id: string; name: string }>();
		expectTypeOf<IpcHandlerArgs<typeof DEMO.RENAME>>().toEqualTypeOf<[id: unknown, name?: unknown]>();
		expectTypeOf<IpcEventArgs<typeof DEMO.CHANGED>>().toEqualTypeOf<[]>();
		expectTypeOf<IpcEventArgs<typeof DEMO.PROGRESS>>().toEqualTypeOf<[progress: { percent: number }]>();
		// 运行时仍是原来的通道名，未迁移的 `ipc.invoke(CONST)` 照常编译；反过来裸字符串不是合同通道。
		expect(DEMO.RENAME).toBe("test:rename");
		expectTypeOf(DEMO.RENAME).toExtend<string>();
		expectTypeOf<string>().not.toExtend<typeof DEMO.RENAME>();
		expectTypeOf<typeof DEMO.CHANGED>().not.toExtend<typeof DEMO.PING>();
		expectTypeOf(verifyRendererStaysInsideTheContract).toBeFunction();
		expectTypeOf(verifyMainStaysInsideTheContract).toBeFunction();
	});
});

/** 只做编译期检查，不会执行：每个 `@ts-expect-error` 都锁住一种越出合同的写法。 */
function verifyRendererStaysInsideTheContract(ipc: IpcRenderer): void {
	// @ts-expect-error 裸字符串不在合同里。
	void invokeIpc(ipc, "test:rename", "a1");
	// @ts-expect-error event 通道不能用来 invoke。
	void invokeIpc(ipc, DEMO.CHANGED);
	// @ts-expect-error 实参必须满足合同。
	void invokeIpc(ipc, DEMO.RENAME, 1);
	// @ts-expect-error 必填实参不能漏传。
	void invokeIpc(ipc, DEMO.RENAME);
	// @ts-expect-error 返回值类型来自合同，调用方不能改写。
	const renamed: Promise<number> = invokeIpc(ipc, DEMO.RENAME, "a1");
	// @ts-expect-error invoke 通道不能订阅。
	onIpc(ipc, DEMO.PING, () => undefined);
	// @ts-expect-error 载荷类型来自合同。
	onIpc(ipc, DEMO.PROGRESS, (payload: { percent: string }) => void payload);
	void renamed;
}

/** 只做编译期检查，不会执行。 */
function verifyMainStaysInsideTheContract(target: IpcEventTarget): void {
	// @ts-expect-error 裸字符串不在合同里。
	handleIpc("test:rename", () => ({ id: "a1", name: "Alpha" }));
	// @ts-expect-error event 通道不能注册 invoke 处理器。
	handleIpc(DEMO.CHANGED, () => undefined);
	// @ts-expect-error 返回值必须满足合同。
	handleIpc(DEMO.RENAME, () => ({ id: "a1" }));
	// @ts-expect-error 异步返回值同样受合同约束。
	handleIpc(DEMO.RENAME, async () => 42);
	// @ts-expect-error 参数按 unknown 接收并显式校验，不能直接标注成合同类型。
	handleIpc(DEMO.RENAME, (_event, id: string) => ({ id, name: id }));
	// @ts-expect-error 处理器不能声明合同之外的参数。
	handleIpc(DEMO.PING, (_event, extra: unknown) => void extra);
	// @ts-expect-error 有载荷的事件不能漏发载荷。
	sendIpc(target, DEMO.PROGRESS);
	// @ts-expect-error 载荷必须满足合同。
	sendIpc(target, DEMO.PROGRESS, { percent: "half" });
	// @ts-expect-error 无载荷事件不能夹带载荷。
	sendIpc(target, DEMO.CHANGED, { percent: 1 });
	// @ts-expect-error invoke 通道不能用来推送。
	sendIpc(target, DEMO.PING, undefined);
}
