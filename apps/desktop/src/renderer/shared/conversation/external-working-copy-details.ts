/** 委派在独立工作副本里运行过（ADR-0200）：工具卡片据此显示审阅区。 */
export interface ExternalWorkingCopyUiDetails {
	readonly invocationId: string;
	readonly agentId: string;
}

/** 从委派工具结果的 details 里取出这次调用；没在副本里运行的委派、别的工具都返回 undefined。 */
export function parseExternalWorkingCopyDetails(
	details: Record<string, unknown>,
): ExternalWorkingCopyUiDetails | undefined {
	const delegation = details.externalDelegation;
	if (typeof delegation !== "object" || delegation === null) return undefined;
	const { invocationId, agentId, workingCopyId } = delegation as Record<string, unknown>;
	return typeof invocationId === "string" && typeof agentId === "string" && typeof workingCopyId === "string"
		? { invocationId, agentId }
		: undefined;
}
