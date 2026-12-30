export interface TerminalBackendInitialReplay {
	readonly data: string;
	readonly truncated: boolean;
	readonly reattached: boolean;
	readonly exited?: TerminalExitEvent;
}

/**
 * 一个已经跑起来的伪终端。本地由脱离式终端守护进程或 node-pty 提供，远程由 SSH helper 提供，
 * 会话层只依赖这个接口，不关心命令到底在哪台机器上执行。
 */
export interface TerminalBackend {
	/** 为 true 时由独立守护进程托管，渲染重载或桌面端重启时支持 detach 不断连。 */
	readonly persistent?: boolean;
	/** 从守护进程重连时带回的尾部输出缓冲与状态。 */
	readonly initialReplay?: TerminalBackendInitialReplay;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	/**
	 * 前台进程名。**不可观察时返回 undefined**，不要用启动 shell 名冒充——
	 * 关闭确认会读它，猜错的方向是「用户以为没东西在跑」。
	 */
	foregroundProcess(): string | undefined;
	/** 仅断开当前控制端订阅，不结束远端/守护进程中的 PTY。 */
	detach?(): void;
	kill(): void;
	onData(listener: (chunk: string) => void): () => void;
	onExit(listener: (event: TerminalExitEvent) => void): () => void;
}

export interface TerminalExitEvent {
	readonly exitCode: number | null;
	readonly signal?: number;
}

export interface OpenTerminalBackendOptions {
	/** 本地绝对路径，或 `ssh://<hostId>/<path>`；由 service 解析后分发到对应 backend。 */
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	/** 跨重连稳定会话键（如底部面板 tabId），供守护进程无损接管既有 PTY。 */
	readonly sessionKey?: string;
	/** 用户在设置里指定的 shell，缺省由各 backend 自行解析。 */
	readonly shellPath?: string;
}

export interface TerminalBackendFactory {
	open(options: OpenTerminalBackendOptions): Promise<TerminalBackend>;
}
