import type { ExternalInvocationTranscript } from "../../shared/external-invocation-transcript.js";
import type { ExternalWorkingCopyLandResult, ExternalWorkingCopyReview } from "../../shared/external-working-copy.js";
import type { ProgramStatusFacet } from "../../shared/program-status/index.js";

export interface DesktopExternalInvocationProgramStatus {
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId: string;
	readonly facet: ProgramStatusFacet;
}

export interface DesktopExternalInvocationEvent {
	readonly type:
		| "running"
		| "queued"
		| "completed"
		| "failed"
		| "interrupted"
		| "output"
		| "truncated"
		| "program-status";
	readonly chunk?: string;
	readonly sessionId: string;
	readonly invocationId: string;
	readonly agentId?: string;
	readonly prompt?: string;
	readonly exitCode?: number | null;
	readonly reason?: "user" | "app-exit" | "cancelled" | string;
	readonly message?: string;
	readonly discardedBytes?: number;
	readonly ordinal?: number;
	readonly externalSessionId?: string | null;
	readonly startedAt?: string;
	readonly facet?: ProgramStatusFacet | null;
	/** penguin 用工具交出去的调用（ADR-0199）。 */
	readonly delegation?: { readonly toolCallId: string };
	/** 在独立工作副本里运行的调用（ADR-0200）。 */
	readonly workingCopyId?: string;
}

export interface DesktopExternalInvocationsApi {
	listAgents(): Promise<
		readonly { id: string; label: string; executable: string; processForm: "one-shot" | "interactive" }[]
	>;
	start(request: {
		sessionId: string;
		cwd: string;
		prompt: string;
		agentId: string;
		referencedPaths?: readonly string[];
		externalSessionId?: string | null;
		newSession?: boolean;
		historyResume?: { readonly externalSessionId: string; readonly cwd: string; readonly title?: string };
		/** 在会话目录的独立工作副本里运行（ADR-0200）。 */
		isolated?: boolean;
		cols?: number;
		rows?: number;
	}): Promise<{ invocationId: string }>;
	subscribe(sessionId: string, listener: (event: DesktopExternalInvocationEvent) => void): () => void;
	subscribeRunning(listener: (sessionIds: readonly string[]) => void): () => void;
	subscribeProgramStatuses?(
		listener: (statuses: readonly DesktopExternalInvocationProgramStatus[]) => void,
	): () => void;
	writeInput(invocationId: string, data: string): Promise<void>;
	resize(invocationId: string, cols: number, rows: number): Promise<void>;
	stop(invocationId: string): Promise<void>;
	readOutput(
		sessionId: string,
		invocationId: string,
	): Promise<{ head: string; tail: string; discardedBytes: number } | null>;
	recordedDirectoryExists(cwd: string): Promise<boolean>;
	origins(): Promise<readonly { externalSessionId: string; sessionId: string; invocationId: string }[]>;
	/** 每个 Vetta 会话最近一次外部调用的 Agent，以及它在该会话里最近记下的外部会话 id。 */
	sessionAgents(): Promise<readonly { sessionId: string; agentId: string; externalSessionId: string | null }[]>;
	/** 带副本的调用（ADR-0200）：副本相对开出时改了哪些文件。 */
	reviewWorkingCopy(invocationId: string): Promise<ExternalWorkingCopyReview>;
	/** 把副本里的改动写回项目目录，未提交。 */
	landWorkingCopy(invocationId: string): Promise<ExternalWorkingCopyLandResult>;
	/** 停掉还开着的终端，丢弃副本。 */
	discardWorkingCopy(invocationId: string): Promise<void>;
	/** 从快照恢复已丢弃的副本，以便重新审阅或合入。 */
	restoreWorkingCopy(invocationId: string): Promise<void>;
	/** 这次调用对方自己的会话文件在哪（ADR-0201），给终端标签页的对话视图只读跟随。 */
	transcript(sessionId: string, invocationId: string): Promise<ExternalInvocationTranscript>;
}
