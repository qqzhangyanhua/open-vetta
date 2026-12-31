import type { CodingAgentQuestionResult } from "@vetta/coding-agent/function-extensions";
import { isMcpJsonValue, type McpJsonObject } from "@vetta/runtime-mcp";
import type { WebContents } from "electron";
import type { DesktopMcpAppResourceRead, DesktopMcpAppToolCall } from "../../shared/mcp-app.js";
import type { DesktopMcpElicitationResponse, DesktopMcpElicitationValue } from "../../shared/mcp-interaction.js";

export function assertNonEmptyString(value: unknown, fieldName: string): asserts value is string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`Invalid ${fieldName}`);
	}
}

export function assertExecutionMode(value: unknown): void {
	if (value === undefined) return;
	if (value !== "sandbox" && value !== "full-access") {
		throw new Error("Invalid executionMode");
	}
}

export function assertSessionKind(value: unknown): asserts value is "conversation" | "other" {
	if (value !== "conversation" && value !== "other") {
		throw new Error("Invalid session kind");
	}
}

/** Sanitize the renderer's ask_user_question reply into the Coding Agent product result. */
export function normalizeQuestionResult(value: unknown): CodingAgentQuestionResult {
	if (typeof value !== "object" || value === null) return { cancelled: true, answers: [] };
	const v = value as Record<string, unknown>;
	if (v.cancelled === true || !Array.isArray(v.answers)) return { cancelled: true, answers: [] };
	const answers = (v.answers as Array<Record<string, unknown>>)
		.filter((a) => a && typeof a.question === "string" && Array.isArray(a.answers))
		.map((a) => ({
			question: a.question as string,
			answers: (a.answers as unknown[]).filter((x): x is string => typeof x === "string"),
		}));
	return { cancelled: false, answers };
}

export function normalizeMcpElicitationResponse(value: unknown): DesktopMcpElicitationResponse {
	if (!value || typeof value !== "object") return { action: "cancel" };
	const record = value as Record<string, unknown>;
	if (record.action !== "accept" && record.action !== "decline" && record.action !== "cancel") {
		return { action: "cancel" };
	}
	if (record.action !== "accept") return { action: record.action };
	if (!record.content || typeof record.content !== "object" || Array.isArray(record.content)) {
		return { action: "accept" };
	}
	const content: Record<string, DesktopMcpElicitationValue> = {};
	for (const [key, field] of Object.entries(record.content)) {
		if (
			typeof field === "string" ||
			typeof field === "number" ||
			typeof field === "boolean" ||
			(Array.isArray(field) && field.every((item) => typeof item === "string"))
		) {
			content[key] = field as DesktopMcpElicitationValue;
		}
	}
	return { action: "accept", content };
}

export function normalizeMcpAppToolCall(
	value: unknown,
): DesktopMcpAppToolCall & { readonly arguments?: McpJsonObject } {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid MCP App tool call");
	const record = value as Record<string, unknown>;
	assertNonEmptyString(record.surfaceId, "MCP App surface id");
	assertNonEmptyString(record.name, "MCP App tool name");
	if (record.surfaceId.length > 128 || record.name.length > 256)
		throw new Error("MCP App tool call identifiers are too long");
	if (record.arguments !== undefined && (!isMcpJsonValue(record.arguments) || Array.isArray(record.arguments))) {
		throw new Error("Invalid MCP App tool arguments");
	}
	if (
		record.arguments !== undefined &&
		new TextEncoder().encode(JSON.stringify(record.arguments)).byteLength > 256_000
	) {
		throw new Error("MCP App tool arguments exceed the host limit");
	}
	return {
		surfaceId: record.surfaceId,
		name: record.name,
		...(record.arguments === undefined ? {} : { arguments: record.arguments as McpJsonObject }),
	};
}

export function normalizeMcpAppResourceRead(value: unknown): DesktopMcpAppResourceRead {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid MCP App resource read");
	const record = value as Record<string, unknown>;
	assertNonEmptyString(record.surfaceId, "MCP App surface id");
	assertNonEmptyString(record.uri, "MCP App resource URI");
	if (record.surfaceId.length > 128 || record.uri.length > 2048)
		throw new Error("MCP App resource request is too long");
	if (!record.uri.startsWith("ui://")) throw new Error("MCP App resource URI must use ui://");
	return { surfaceId: record.surfaceId, uri: record.uri };
}

export function assertMcpAppSender(sender: WebContents, expected: WebContents): void {
	if (sender !== expected || sender.isDestroyed()) throw new Error("Untrusted MCP App IPC sender");
}
