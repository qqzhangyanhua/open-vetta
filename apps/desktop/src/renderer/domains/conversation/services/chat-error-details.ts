import type { ChatErrorDetails } from "@shared/store/atoms";

export function toChatErrorDetails(
	error:
		| {
				code?: unknown;
				origin?: unknown;
				retryable?: unknown;
				details?: unknown;
				provider?: unknown;
				modelId?: unknown;
		  }
		| null
		| undefined,
): ChatErrorDetails | undefined {
	const details = error?.details && typeof error.details === "object" ? error.details : undefined;
	const source = details && !Array.isArray(details) ? (details as Record<string, unknown>) : {};
	const result: ChatErrorDetails = {};
	if (typeof error?.code === "string" && error.code.trim()) result.code = error.code.trim();
	if (
		error?.origin === "runtime" ||
		error?.origin === "provider" ||
		error?.origin === "tool" ||
		error?.origin === "extension"
	) {
		result.origin = error.origin;
	}
	if (typeof error?.retryable === "boolean") result.retryable = error.retryable;
	if (typeof error?.provider === "string" && error.provider.trim()) result.provider = error.provider.trim();
	if (typeof error?.modelId === "string" && error.modelId.trim()) result.modelId = error.modelId.trim();
	if (typeof source.statusCode === "number" && Number.isFinite(source.statusCode))
		result.statusCode = source.statusCode;
	if (typeof source.provider === "string" && source.provider.trim()) result.provider = source.provider.trim();
	if (typeof source.modelId === "string" && source.modelId.trim()) result.modelId = source.modelId.trim();
	if (typeof source.requestId === "string" && source.requestId.trim()) result.requestId = source.requestId.trim();
	if (typeof source.providerCode === "string" && source.providerCode.trim())
		result.providerCode = source.providerCode.trim();
	if (
		source.phase === "resolve" ||
		source.phase === "request" ||
		source.phase === "response" ||
		source.phase === "stream" ||
		source.phase === "decode"
	) {
		result.phase = source.phase;
	}
	if (typeof source.retryAfterMs === "number" && Number.isFinite(source.retryAfterMs))
		result.retryAfterMs = source.retryAfterMs;
	return Object.keys(result).length > 0 ? result : undefined;
}
