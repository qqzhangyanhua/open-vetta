/** 渲染端 webContents 里这里用到的那部分。 */
export interface RendererTarget {
	isDestroyed(): boolean;
	send(channel: string, payload: unknown): void;
}

/**
 * 给渲染端发一条消息。渲染端已销毁、或 send 抛错时返回 false，不往外抛；否则返回 true。
 * true 不等于送达：渲染进程崩溃或重载期间发送失败，Electron 37 不抛错，只打日志并丢掉这条消息。
 * 丢一条增量不影响最终状态：渲染端重载后靠快照接口收敛。
 */
export function sendToRenderer(target: RendererTarget, channel: string, payload: unknown): boolean {
	if (target.isDestroyed()) return false;
	try {
		target.send(channel, payload);
		return true;
	} catch {
		return false;
	}
}

interface InteractionRequest {
	readonly requestId: string;
	readonly sessionId: string;
}

export interface RendererInteractionRequestsOptions<TRequest extends InteractionRequest, TResult> {
	readonly target: RendererTarget;
	/** 请求发往渲染端的 channel。 */
	readonly channel: string;
	/** 中断、渲染端不在、请求没送到或整体取消时交出的结果。 */
	readonly cancelled: TResult;
	/** 请求已送到渲染端。 */
	readonly onPresented?: (request: TRequest) => void;
	/** 已送到渲染端的请求结算之后（结果已交出）；没送到的请求不会走到这里。 */
	readonly onSettled?: (request: TRequest) => void;
}

interface PendingRequest<TRequest, TResult> {
	readonly request: TRequest;
	readonly settle: (result: TResult) => void;
}

/**
 * 主进程发给渲染端、阻塞等渲染端答复的一类交互请求（例如提问、MCP 询问、沙箱授权）。
 *
 * 负责按 requestId 登记、中断、只结算一次和清理登记与中断监听；调用时信号已中断、渲染端已销毁或请求没送到，
 * 都直接交出取消结果，不抛错。
 */
export class RendererInteractionRequests<TRequest extends InteractionRequest, TResult> {
	private readonly pending = new Map<string, PendingRequest<TRequest, TResult>>();

	constructor(private readonly options: RendererInteractionRequestsOptions<TRequest, TResult>) {}

	/** 发起一次交互并等它结算；签名与各 broker 的 interactive handler 一致。 */
	readonly request = (request: TRequest, signal?: AbortSignal): Promise<TResult> => {
		const { target, channel, cancelled, onPresented, onSettled } = this.options;
		if (signal?.aborted || target.isDestroyed()) return Promise.resolve(cancelled);
		return new Promise<TResult>((resolve) => {
			let settled = false;
			let presented = false;
			const settle = (result: TResult): void => {
				if (settled) return;
				settled = true;
				if (this.pending.get(request.requestId)?.settle === settle) this.pending.delete(request.requestId);
				signal?.removeEventListener("abort", onAbort);
				// 先交出结果再收尾：收尾副作用出错时，调用方也不会一直挂着。
				resolve(result);
				if (presented) onSettled?.(request);
			};
			const onAbort = (): void => settle(cancelled);
			this.pending.set(request.requestId, { request, settle });
			signal?.addEventListener("abort", onAbort, { once: true });
			if (!sendToRenderer(target, channel, request)) {
				settle(cancelled);
				return;
			}
			presented = true;
			onPresented?.(request);
		});
	};

	/** 渲染端的答复；未知或已结算的 requestId 不做任何事。 */
	respond(requestId: string, result: TResult): void {
		this.pending.get(requestId)?.settle(result);
	}

	/** 仍在等渲染端答复的请求，按到达顺序；渲染端重载后用它恢复。 */
	listRequests(): TRequest[] {
		return [...this.pending.values()].map((entry) => entry.request);
	}

	/** 渲染端离开或窗口拆除：没有人能再答复，按到达顺序全部交出取消结果。 */
	cancelAll(): void {
		for (const entry of [...this.pending.values()]) entry.settle(this.options.cancelled);
	}
}
