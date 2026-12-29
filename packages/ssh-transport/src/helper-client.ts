import type { SshProcessChannel } from "./process-runner.js";

/**
 * 与远端 helper（`apps/ssh-helper`）对话的客户端。
 *
 * 协议是行分隔 JSON：请求 `{id, method, params}`，响应 `{id, result | error}`，通知没有 `id`。
 * 协议版本是语义化版本号而不是构建哈希（ADR-0124）：远端可能还留着旧版本 helper 起的
 * 任务，新客户端必须仍能连上去接管它们。
 */
export const HELPER_PROTOCOL_VERSION = "1.1.0";

/** helper 明确回答了「不行」。与「问不到」（通道断了）是两种失败。 */
export class SshHelperError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "SshHelperError";
	}
}

/** 通道已经关闭：请求可能已经执行，也可能没有，结果不可知。 */
export class SshHelperClosedError extends Error {
	readonly verdict = "unverifiable" as const;

	constructor(message: string) {
		super(message);
		this.name = "SshHelperClosedError";
	}
}

/** 单次 helper RPC 调用被调用方主动取消或超时。 */
export class SshHelperCallAbortedError extends Error {
	readonly verdict = "unverifiable" as const;

	constructor(
		message: string,
		readonly reason: "aborted" | "timeout",
	) {
		super(message);
		this.name = "SshHelperCallAbortedError";
	}
}

export interface SshHelperCallOptions {
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
}

export interface SshHelperHello {
	readonly protocolVersion: string;
	readonly os: string;
	readonly arch: string;
	readonly home: string;
}

interface Pending {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly cleanup: () => void;
}

type NotificationListener = (params: unknown) => void;

export class SshHelperClient {
	private nextId = 1;
	private readonly pendingChunks: Uint8Array[] = [];
	private pendingBytes = 0;
	private closed: Error | undefined;
	private readonly pending = new Map<number, Pending>();
	private readonly listeners = new Map<string, Set<NotificationListener>>();
	private readonly decoder = new TextDecoder();
	private readonly closeListeners = new Set<() => void>();

	private constructor(private readonly channel: SshProcessChannel) {
		void channel.exited.then(({ exitCode, stderr }) => {
			const detail = stderr.trim();
			this.fail(
				new SshHelperClosedError(
					`The remote helper exited (code ${exitCode ?? "signal"})${detail ? `: ${detail}` : "."}`,
				),
			);
		});
	}

	/**
	 * 接到一条已经打开的通道上。`open` 的调用方把通道的 stdout 交给返回的 `feed`。
	 * 拆成两步是因为通道在创建时就要拿到 stdout 回调，而客户端又需要通道来写请求。
	 */
	static attach(open: (feed: (chunk: Uint8Array) => void) => SshProcessChannel): SshHelperClient {
		let client: SshHelperClient | undefined;
		const early: Uint8Array[] = [];
		const channel = open((chunk) => {
			if (client) client.feed(chunk);
			else early.push(chunk);
		});
		client = new SshHelperClient(channel);
		for (const chunk of early) client.feed(chunk);
		return client;
	}

	get isClosed(): boolean {
		return this.closed !== undefined;
	}

	get pendingCount(): number {
		return this.pending.size;
	}

	call<Result>(method: string, params?: unknown, options?: SshHelperCallOptions): Promise<Result> {
		if (this.closed) return Promise.reject(this.closed);
		if (options?.signal?.aborted) {
			return Promise.reject(new SshHelperCallAbortedError(`Helper call "${method}" was cancelled.`, "aborted"));
		}
		const id = this.nextId++;
		return new Promise<Result>((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const onAbort = (): void => {
				const entry = this.pending.get(id);
				if (!entry) return;
				this.pending.delete(id);
				entry.cleanup();
				reject(new SshHelperCallAbortedError(`Helper call "${method}" was cancelled.`, "aborted"));
			};
			const cleanup = (): void => {
				if (timer !== undefined) {
					clearTimeout(timer);
					timer = undefined;
				}
				options?.signal?.removeEventListener("abort", onAbort);
			};
			if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
				timer = setTimeout(() => {
					const entry = this.pending.get(id);
					if (!entry) return;
					this.pending.delete(id);
					entry.cleanup();
					reject(new SshHelperCallAbortedError(`Helper call "${method}" timed out.`, "timeout"));
				}, options.timeoutMs);
				timer.unref?.();
			}
			options?.signal?.addEventListener("abort", onAbort, { once: true });
			this.pending.set(id, {
				resolve: resolve as (value: unknown) => void,
				reject,
				cleanup,
			});
			try {
				this.channel.write(new TextEncoder().encode(`${JSON.stringify({ id, method, params })}\n`));
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				this.fail(new SshHelperClosedError(`Failed to write to remote helper: ${detail}`));
			}
		});
	}

	/** 轻量探活；遇到尚未支持 `ping` 的旧版 helper（ENOSYS）自动回落到只读 `hello`。 */
	async ping(options?: SshHelperCallOptions): Promise<void> {
		try {
			await this.call<{ ok?: boolean }>("ping", undefined, options);
		} catch (error) {
			if (error instanceof SshHelperError && error.code === "ENOSYS") {
				await this.call<SshHelperHello>("hello", undefined, options);
				return;
			}
			throw error;
		}
	}

	/** 订阅通知；返回取消订阅的函数。 */
	on(method: string, listener: NotificationListener): () => void {
		let set = this.listeners.get(method);
		if (!set) {
			set = new Set();
			this.listeners.set(method, set);
		}
		set.add(listener);
		return () => set.delete(listener);
	}

	onClose(listener: () => void): () => void {
		if (this.closed) {
			listener();
			return () => {};
		}
		this.closeListeners.add(listener);
		return () => this.closeListeners.delete(listener);
	}

	/**
	 * 关掉 helper 连接。
	 *
	 * 默认关掉 stdin 让 helper 礼貌收尾退出；退出应用时传入 `kill: true` 直接结束本地
	 * ssh 进程，避免网络缓慢或断开时拖慢退出。远端已脱离会话的后台任务不受影响。
	 */
	close(options?: { readonly kill?: boolean }): void {
		if (options?.kill === true) this.channel.kill();
		else this.channel.end();
		this.fail(new SshHelperClosedError("The remote helper connection was closed."));
	}

	private feed(chunk: Uint8Array): void {
		let start = 0;
		let newline = chunk.indexOf(0x0a, start);
		while (newline !== -1) {
			const tail = chunk.subarray(start, newline);
			let line: string;
			if (this.pendingBytes === 0) {
				line = this.decoder.decode(tail);
			} else {
				const combined = new Uint8Array(this.pendingBytes + tail.length);
				let offset = 0;
				for (let index = 0; index < this.pendingChunks.length; index += 1) {
					const part = this.pendingChunks[index]!;
					combined.set(part, offset);
					offset += part.length;
				}
				combined.set(tail, offset);
				this.pendingChunks.length = 0;
				this.pendingBytes = 0;
				line = this.decoder.decode(combined);
			}
			if (line.trim().length > 0) this.dispatch(line);
			start = newline + 1;
			newline = chunk.indexOf(0x0a, start);
		}
		if (start < chunk.length) {
			const remaining = start === 0 ? chunk : chunk.subarray(start);
			this.pendingChunks.push(remaining);
			this.pendingBytes += remaining.length;
		}
	}

	private dispatch(line: string): void {
		let message: {
			id?: number;
			result?: unknown;
			error?: { code?: string; message?: string };
			method?: string;
			params?: unknown;
		};
		try {
			message = JSON.parse(line);
		} catch {
			// 登录横幅之类混进 stdout 的杂讯：不是协议帧，丢掉即可。
			return;
		}
		if (typeof message.id === "number") {
			const pending = this.pending.get(message.id);
			if (!pending) return;
			this.pending.delete(message.id);
			pending.cleanup();
			if (message.error) {
				pending.reject(new SshHelperError(message.error.code ?? "EIO", message.error.message ?? "helper error"));
			} else {
				pending.resolve(message.result);
			}
			return;
		}
		// 不认识的通知直接忽略：新版本 helper 可以多推消息而不破坏旧客户端。
		if (typeof message.method === "string") {
			for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
		}
	}

	private fail(error: Error): void {
		if (this.closed) return;
		this.closed = error;
		this.pendingChunks.length = 0;
		this.pendingBytes = 0;
		for (const pending of this.pending.values()) {
			pending.cleanup();
			pending.reject(error);
		}
		this.pending.clear();
		for (const listener of this.closeListeners) listener();
		this.closeListeners.clear();
	}
}

/** 主版本一致即可互通：次版本只增不改，客户端忽略不认识的东西。 */
export function isCompatibleHelperVersion(remoteVersion: string, localVersion = HELPER_PROTOCOL_VERSION): boolean {
	const major = (version: string): string => version.split(".")[0] ?? "";
	return major(remoteVersion) !== "" && major(remoteVersion) === major(localVersion);
}
