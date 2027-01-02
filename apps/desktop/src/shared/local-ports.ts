import { eventChannel, invokeChannel } from "./ipc-contract.js";

export type LocalPortProtocol = "http" | "https" | "unknown";

export type LocalPortHostKind = "loopback" | "private-ip" | "public-ip" | "custom";

export type LocalPortAttribution = "cwd" | "command" | "output" | "other";

export type LocalPortSourceKind = "terminal" | "external-invocation" | "background-task";

/** 终端或外部 CLI 智能体 PTY 输出中嗅探到的本地服务地址。 */
export interface LocalAdvertisedUrl {
	/** 可直接访问的完整地址（通配绑定如 0.0.0.0 / :: 会规整为 localhost）。 */
	readonly url: string;
	readonly origin: string;
	readonly host: string;
	readonly hostKind: LocalPortHostKind;
	readonly protocol: "http" | "https";
	readonly port: number;
	readonly cwd: string;
	readonly sourceId: string;
	readonly sourceKind: LocalPortSourceKind;
	readonly sourceLabel?: string;
	readonly lastSeenAt: number;
}

/** 本机扫描到的单个监听端口（已结合项目/Worktree 归属与终端嗅探 URL）。 */
export interface LocalListeningPort {
	readonly port: number;
	readonly address: string;
	readonly connectHost: string;
	readonly protocol: LocalPortProtocol;
	readonly pid?: number;
	readonly processName?: string;
	readonly command?: string;
	readonly cwd?: string;
	readonly startedAt?: number;
	/** 特权端口（<1024）或 Vetta 自身进程，不允许从界面终止。 */
	readonly sensitive?: boolean;
	/** 相对当前查询目录（项目或 Worktree）的归属方式。 */
	readonly attribution: LocalPortAttribution;
	/** 终端/外部调用输出中嗅探到的完整可点击预览地址。 */
	readonly advertisedUrl?: string;
	readonly advertisedSourceKind?: LocalPortSourceKind;
	readonly advertisedSourceLabel?: string;
}

export type LocalPortScannerTool = "lsof" | "procfs" | "netstat" | "none";

export interface LocalPortScanResult {
	readonly tool: LocalPortScannerTool;
	readonly ports: readonly LocalListeningPort[];
}

export interface TerminateLocalProcessRequest {
	readonly pid: number;
	readonly force?: boolean;
}

export interface TerminateLocalProcessResult {
	readonly exited: boolean;
}

/** 本机端口扫描与终端 URL 嗅探模块的 IPC 合同（ADR-0198）。 */
export const LOCAL_PORTS_CHANNELS = {
	scan: invokeChannel<[cwd: string], LocalPortScanResult>("local-ports:scan"),
	listAdvertised: invokeChannel<[cwd?: string], readonly LocalAdvertisedUrl[]>("local-ports:list-advertised"),
	watchAdvertised: invokeChannel<[], void>("local-ports:watch-advertised"),
	advertisedChanged: eventChannel("local-ports:advertised-changed"),
	terminateProcess: invokeChannel<[request: TerminateLocalProcessRequest], TerminateLocalProcessResult>(
		"local-ports:terminate-process",
	),
} as const;
