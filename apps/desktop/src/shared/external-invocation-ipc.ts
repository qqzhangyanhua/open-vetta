import type { ExternalInvocationTranscript } from "./external-invocation-transcript.js";
import type { ExternalWorkingCopyLandResult, ExternalWorkingCopyReview } from "./external-working-copy.js";
import { invokeChannel } from "./ipc-contract.js";

/**
 * 外部调用模块新增通道的类型化 IPC 合同（ADR-0198）：preload 与 main 统一由此取通道。
 * 旧通道后续按模块迁移时再整体收口。
 */
export const EXTERNAL_INVOCATION_TYPED_CHANNELS = {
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
} as const;
