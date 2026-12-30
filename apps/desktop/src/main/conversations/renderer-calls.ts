import type { RendererTarget } from "./renderer-interaction-requests.js";

/** 调用期间占住渲染端的租约；拿不到时带上原因。 */
export type RendererCallLease = { readonly ok: true; release(): void } | { readonly ok: false; readonly error: Error };

export interface RendererCall<T> {
	/** 调用方生成：回包靠它对上调用，调用方的日志也要用。 */
	readonly requestId: string;
	readonly signal?: AbortSignal;
	/** 请求体，发出时并入 requestId；确认没有中断之后才取，抛错即 reject。 */
	payload(): object;
	/** 中断时的结局：返回值即结果，抛错即 reject。 */
	aborted(reason: unknown): T;
	/** 读渲染端的回包：返回值即结果，抛错即 reject。 */
	read(response: unknown): T;
	/** 发出前取租约，结算时归还；租约作废时以 fail 收到的错误 reject。 */
	lease?(fail: (error: Error) => void): RendererCallLease;
}

/**
 * 主进程调用渲染端里的处理函数、等它回包的一类请求（例如插件的工具与 hook）。
 *
 * 负责按 requestId 登记、发送、中断和只结算一次，结算时撤掉登记与中断监听、归还租约。结局由调用方决定：
 * 中断与回包各自返回结果或抛错；取请求体、取租约或发送失败时以该错误 reject。
 */
export class RendererCalls {
	private readonly pending = new Map<string, (response: unknown) => void>();

	constructor(
		private readonly target: Pick<RendererTarget, "send">,
		private readonly channel: string,
	) {}

	call<T>(call: RendererCall<T>): Promise<T> {
		const { requestId, signal } = call;
		return new Promise<T>((resolve, reject) => {
			let settled = false;
			let lease: { release(): void } | undefined;
			const settle = (outcome: () => T): void => {
				if (settled) return;
				settled = true;
				if (this.pending.get(requestId) === respond) this.pending.delete(requestId);
				signal?.removeEventListener("abort", onAbort);
				lease?.release();
				try {
					resolve(outcome());
				} catch (error) {
					reject(error);
				}
			};
			const fail = (error: Error): void =>
				settle(() => {
					throw error;
				});
			const respond = (response: unknown): void => settle(() => call.read(response));
			const onAbort = (): void => settle(() => call.aborted(signal?.reason));

			if (signal?.aborted) {
				onAbort();
				return;
			}
			try {
				const payload = { ...call.payload(), requestId };
				const acquired = call.lease?.(fail);
				if (acquired?.ok === false) {
					fail(acquired.error);
					return;
				}
				lease = acquired;
				signal?.addEventListener("abort", onAbort, { once: true });
				this.pending.set(requestId, respond);
				this.target.send(this.channel, payload);
			} catch (error) {
				fail(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	/** 渲染端的回包；未知或已结算的 requestId 不做任何事。 */
	respond(requestId: string, response: unknown): void {
		this.pending.get(requestId)?.(response);
	}

	/** 这个 requestId 还在等回包。 */
	isPending(requestId: string): boolean {
		return this.pending.has(requestId);
	}

	/** 渲染端离开或窗口拆除：不会再有人回包，按到达顺序把同一份回包交给所有等待中的调用。 */
	respondAll(response: unknown): void {
		for (const respond of [...this.pending.values()]) respond(response);
	}
}
