import type {
	DesktopExternalInvocationEvent,
	DesktopExternalInvocationProgramStatus,
	DesktopExternalInvocationsApi,
} from "../preload/api-types/external-invocation.js";
import type { ExternalInvocationTranscript } from "./external-invocation-transcript.js";
import type { ExternalWorkingCopyLandResult, ExternalWorkingCopyReview } from "./external-working-copy.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

type ExternalInvocationStartRequest = Parameters<DesktopExternalInvocationsApi["start"]>[0];
type ExternalInvocationAgents = Awaited<ReturnType<DesktopExternalInvocationsApi["listAgents"]>>;
type ExternalInvocationOutput = Awaited<ReturnType<DesktopExternalInvocationsApi["readOutput"]>>;
type ExternalInvocationOrigins = Awaited<ReturnType<DesktopExternalInvocationsApi["origins"]>>;
type ExternalInvocationSessionAgents = Awaited<ReturnType<DesktopExternalInvocationsApi["sessionAgents"]>>;

/** 外部调用模块的完整类型化 IPC 合同（ADR-0198）：preload 与 main 统一由此取通道。 */
export const EXTERNAL_INVOCATION_CHANNELS = {
	LIST_AGENTS: invokeChannel<[], ExternalInvocationAgents>("external-invocation:list-agents"),
	START: invokeChannel<[request: ExternalInvocationStartRequest], { invocationId: string }>(
		"external-invocation:start",
	),
	ATTACH: invokeChannel<[sessionId: string], void>("external-invocation:attach"),
	DETACH: invokeChannel<[sessionId: string], void>("external-invocation:detach"),
	WATCH_RUNNING: invokeChannel<[], void>("external-invocation:watch-running"),
	WATCH_PROGRAM_STATUSES: invokeChannel<[], void>("external-invocation:watch-program-statuses"),
	WRITE_INPUT: invokeChannel<[invocationId: string, data: string], void>("external-invocation:write-input"),
	RESIZE: invokeChannel<[invocationId: string, cols: number, rows: number], void>("external-invocation:resize"),
	STOP: invokeChannel<[invocationId: string], void>("external-invocation:stop"),
	READ_OUTPUT: invokeChannel<[sessionId: string, invocationId: string], ExternalInvocationOutput>(
		"external-invocation:read-output",
	),
	RECORDED_DIRECTORY: invokeChannel<[cwd: string], boolean>("external-invocation:recorded-directory"),
	ORIGINS: invokeChannel<[], ExternalInvocationOrigins>("external-invocation:origins"),
	SESSION_AGENTS: invokeChannel<[], ExternalInvocationSessionAgents>("external-invocation:session-agents"),
	REVIEW_WORKING_COPY: invokeChannel<[invocationId: string], ExternalWorkingCopyReview>(
		"external-invocation:review-working-copy",
	),
	LAND_WORKING_COPY: invokeChannel<[invocationId: string], ExternalWorkingCopyLandResult>(
		"external-invocation:land-working-copy",
	),
	DISCARD_WORKING_COPY: invokeChannel<[invocationId: string], void>("external-invocation:discard-working-copy"),
	RESTORE_WORKING_COPY: invokeChannel<[invocationId: string], void>("external-invocation:restore-working-copy"),
	TRANSCRIPT: invokeChannel<[sessionId: string, invocationId: string], ExternalInvocationTranscript>(
		"external-invocation:transcript",
	),
	EVENT: eventChannel<[update: DesktopExternalInvocationEvent]>("external-invocation:event"),
	RUNNING: eventChannel<[sessionIds: readonly string[]]>("external-invocation:running"),
	PROGRAM_STATUSES: eventChannel<[statuses: readonly DesktopExternalInvocationProgramStatus[]]>(
		"external-invocation:program-statuses",
	),
} as const;
