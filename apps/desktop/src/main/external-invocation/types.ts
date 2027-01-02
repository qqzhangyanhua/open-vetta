import type { EXTERNAL_INVOCATION_CUSTOM_TYPE } from "@vetta/runtime-core/conversation";
import type { WorkingCopyPort } from "@vetta/runtime-node/working-copy";
import type { ProgramStatusFacet } from "../../shared/program-status/index.js";
import type { ExternalInvocationOrigin } from "./origins.js";
import type { ExtractPlainExternalOutputOptions } from "./output-capture.js";
import type { ExternalInvocationSessionAgent } from "./session-agents.js";

export interface ExternalInvocationProcess {
	onData(listener: (chunk: string) => void): () => void;
	onExit(listener: (event: { exitCode: number | null }) => void): () => void;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(): void;
}

export interface ExternalInvocationProcesses {
	start(options: {
		file: string;
		args: readonly string[];
		cwd: string;
		cols?: number;
		rows?: number;
		env?: Readonly<Record<string, string>>;
		unsetEnvKeys?: readonly string[];
	}): Promise<ExternalInvocationProcess>;
}

export interface ExternalInvocationLaunchEnvironment {
	readonly env?: Readonly<Record<string, string>>;
	readonly unsetEnvKeys?: readonly string[];
	/** 本次调用对应的外部会话根目录（如托管账号目录），供退出后定位与 `--resume` 使用。 */
	readonly sessionsRoot?: string | null;
}

export interface ExternalInvocationEntry {
	readonly sessionId: string;
	readonly entryId: string;
	readonly customType: typeof EXTERNAL_INVOCATION_CUSTOM_TYPE;
	readonly timestamp: string;
	readonly data: ExternalInvocationEntryData;
}

export interface ExternalInvocationEntryData {
	readonly invocationId: string;
	readonly agentId: string;
	readonly agentLabel?: string;
	readonly prompt: string;
	readonly cwd: string;
	readonly status: "queued" | "running" | "completed" | "failed" | "interrupted";
	readonly exitCode: number | null;
	readonly failureReason: string | null;
	readonly interruptReason: "user" | "app-exit" | "cancelled" | null;
	readonly discardedBytes: number;
	readonly outputPath: string;
	readonly startedAt: string;
	readonly endedAt: string | null;
	readonly externalSessionId: string | null;
	readonly ordinal: number;
	readonly delegation?: ExternalInvocationDelegation;
	/** 在自己的工作副本里运行（ADR-0200），`cwd` 是副本里的目录。 */
	readonly workingCopyId?: string;
}

/** penguin 用工具交出去的调用（ADR-0199）。用户自己「发给」的调用没有这一项。 */
export interface ExternalInvocationDelegation {
	readonly toolCallId: string;
}

export interface ExternalInvocationEntryStore {
	append(entry: ExternalInvocationEntry): Promise<void> | void;
	list(): readonly ExternalInvocationEntry[];
	forget(sessionId: string): void;
}

export interface ExternalInvocationProgramStatusSnapshot {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId: string;
	readonly facet: ProgramStatusFacet;
}

export type ExternalInvocationEvent =
	| {
			readonly type: "running";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly agentId: string;
			readonly prompt: string;
			readonly ordinal: number;
			readonly externalSessionId: string | null;
			readonly startedAt: string;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "queued";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly agentId: string;
			readonly prompt: string;
			readonly ordinal: number;
			readonly externalSessionId: string | null;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "completed";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly exitCode: 0;
			readonly discardedBytes: number;
			readonly externalSessionId: string | null;
			readonly ordinal: number;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "failed";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly exitCode: number | null;
			readonly reason: string;
			readonly discardedBytes: number;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "interrupted";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly reason: "user" | "app-exit" | "cancelled";
			readonly message: string;
			readonly agentId?: string;
			readonly prompt?: string;
			readonly delegation?: ExternalInvocationDelegation;
			readonly workingCopyId?: string;
	  }
	| {
			readonly type: "output";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly chunk: string;
	  }
	| {
			readonly type: "truncated";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly discardedBytes: number;
	  }
	| {
			readonly type: "program-status";
			readonly sessionId: string;
			readonly invocationId: string;
			readonly agentId: string;
			readonly facet: ProgramStatusFacet | null;
	  };

export interface ExternalInvocationService {
	start(request: {
		sessionId: string;
		cwd: string;
		prompt: string;
		agentId: string;
		referencedPaths?: readonly string[];
		externalSessionId?: string | null;
		newSession?: boolean;
		historyResume?: { readonly externalSessionId: string; readonly cwd: string; readonly title?: string };
		/** 委派总是开新终端：不复用、不排队、不续接，用户自己的调用也不会接到它上面。 */
		delegation?: ExternalInvocationDelegation;
		/** 给会话目录开一份工作副本，在副本里运行（ADR-0200）。同样总是开新终端。 */
		isolated?: boolean;
		cols?: number;
		rows?: number;
	}): Promise<{ invocationId: string; workingCopy?: { readonly id: string; readonly cwd: string } }>;
	subscribe(
		sessionId: string,
		listener: (event: ExternalInvocationEvent) => void,
		options?: { readonly replayOutput?: boolean },
	): () => void;
	subscribeRunning(listener: (sessionIds: readonly string[]) => void): () => void;
	subscribeProgramStatuses(
		listener: (statuses: readonly ExternalInvocationProgramStatusSnapshot[]) => void,
	): () => void;
	writeInput(invocationId: string, data: string): void;
	resize(invocationId: string, cols: number, rows: number): void;
	stop(invocationId: string): void;
	deleteSession(sessionId: string): Promise<void>;
	origins(): readonly ExternalInvocationOrigin[];
	sessionAgents(): readonly ExternalInvocationSessionAgent[];
	shutdown(): void;
	recover(): Promise<void>;
	readOutput(sessionId: string, invocationId: string): { head: string; tail: string; discardedBytes: number } | null;
	readPlainOutput(sessionId: string, invocationId: string, options?: ExtractPlainExternalOutputOptions): string | null;
	recordedDirectoryExists(cwd: string): boolean;
	isAgentRunning(agentId: string): boolean;
	/** 这个会话里一次调用记下的数据；没有这次调用时为 null。 */
	describe(sessionId: string, invocationId: string): ExternalInvocationEntryData | null;
}

export interface ExternalInvocationServiceDeps {
	processes: ExternalInvocationProcesses;
	entries: ExternalInvocationEntryStore;
	artifactDirectory(sessionId: string): string;
	clock: { now(): number };
	ids: { next(): string };
	outputLimitBytes?: number;
	outputFlushDebounceMs?: number;
	sessionsDirectory?(agentId: string): string | null;
	/** 带副本的调用在这里开副本（ADR-0200）；没有就不支持。 */
	workingCopies?: Pick<WorkingCopyPort, "open">;
	resolveLaunchEnvironment?(input: {
		readonly agentId: string;
		readonly cwd: string;
	}): Promise<ExternalInvocationLaunchEnvironment | null> | ExternalInvocationLaunchEnvironment | null;
	onStarted?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly agentLabel: string;
		readonly prompt: string;
		readonly cwd: string;
		readonly startedAt: string;
		readonly historyResumeTitle?: string;
		readonly delegation?: ExternalInvocationDelegation;
	}): void;
	onInput?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly cwd: string;
		readonly startedAt: string;
		readonly data: string;
		readonly delegation?: ExternalInvocationDelegation;
	}): void;
	onOutput?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly agentLabel: string;
		readonly cwd: string;
		readonly chunk: string;
	}): void;
	onExited?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly cwd: string;
		readonly startedAt: string;
		readonly externalSessionId: string | null;
		readonly delegation?: ExternalInvocationDelegation;
	}): void;
	onProgramStatus?(notice: {
		readonly sessionId: string;
		readonly invocationId: string;
		readonly agentId: string;
		readonly agentLabel: string;
		readonly cwd: string;
		readonly previous: ProgramStatusFacet | null;
		readonly current: ProgramStatusFacet | null;
	}): void;
	onSessionDeleted?(sessionId: string): void;
	/** 账本写不进去时，调用照常推进，只把原因交出去记日志。 */
	onEntryWriteFailed?(error: unknown): void;
}
