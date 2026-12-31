export const EXTERNAL_INVOCATION_CUSTOM_TYPE = "vetta.external_invocation";

export type ExternalInvocationStatus = "queued" | "running" | "completed" | "failed" | "interrupted";
export type ExternalInvocationInterruptReason = "user" | "app-exit" | "cancelled";

export interface ExternalInvocationRecord {
	readonly invocationId: string;
	readonly agentId: string;
	readonly agentLabel?: string;
	readonly prompt: string;
	readonly status: ExternalInvocationStatus;
	readonly exitCode: number | null;
	readonly failureReason: string | null;
	readonly interruptReason?: ExternalInvocationInterruptReason | null;
	readonly discardedBytes: number;
	/** The call ran in its own working copy of the session directory (ADR-0200). */
	readonly workingCopyId?: string;
}

export function parseExternalInvocationRecord(data: unknown): ExternalInvocationRecord | undefined {
	if (!isRecord(data)) return undefined;
	const invocationId = data.invocationId;
	const agentId = data.agentId;
	const agentLabel =
		typeof data.agentLabel === "string" && data.agentLabel.trim().length > 0 ? data.agentLabel.trim() : undefined;
	const prompt = data.prompt;
	const status = data.status;
	if (typeof invocationId !== "string" || invocationId.length === 0) return undefined;
	if (typeof agentId !== "string" || agentId.length === 0) return undefined;
	if (typeof prompt !== "string") return undefined;
	if (
		status !== "queued" &&
		status !== "running" &&
		status !== "completed" &&
		status !== "failed" &&
		status !== "interrupted"
	) {
		return undefined;
	}
	const exitCode = data.exitCode;
	if (exitCode !== null && exitCode !== undefined && typeof exitCode !== "number") return undefined;
	const failureReason = data.failureReason;
	if (failureReason !== null && failureReason !== undefined && typeof failureReason !== "string") return undefined;
	const discardedBytes = data.discardedBytes;
	const interruptReason = data.interruptReason;
	const workingCopyId = data.workingCopyId;
	return {
		invocationId,
		agentId,
		...(agentLabel ? { agentLabel } : {}),
		prompt,
		status,
		exitCode: typeof exitCode === "number" ? exitCode : null,
		failureReason: typeof failureReason === "string" ? failureReason : null,
		...(interruptReason === "user" || interruptReason === "app-exit" || interruptReason === "cancelled"
			? { interruptReason }
			: {}),
		discardedBytes: typeof discardedBytes === "number" && discardedBytes >= 0 ? discardedBytes : 0,
		...(typeof workingCopyId === "string" && workingCopyId.length > 0 ? { workingCopyId } : {}),
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
