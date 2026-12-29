import { parse as partialParse } from "partial-json";

/**
 * Attempts to parse potentially incomplete JSON during streaming.
 * Always returns a valid object, even if the JSON is incomplete.
 *
 * @param partialJson The partial JSON string from streaming
 * @returns Parsed object or empty object if parsing fails
 */
export function parseStreamingJson<T = any>(partialJson: string | undefined): T {
	if (!partialJson) {
		return {} as T;
	}
	const end = lastNonWhitespaceIndex(partialJson);
	if (end < 0) {
		return {} as T;
	}

	// Only attempt strict JSON.parse when the buffer closes with `}` or `]`; otherwise
	// streaming prefixes would throw thousands of SyntaxError exceptions per tool call.
	const lastCode = partialJson.charCodeAt(end);
	if (lastCode === 0x7d || lastCode === 0x5d) {
		try {
			return JSON.parse(partialJson) as T;
		} catch {
			// Fall through to partial-json recovery.
		}
	}

	try {
		const result = partialParse(partialJson);
		return (result ?? {}) as T;
	} catch {
		return {} as T;
	}
}

function lastNonWhitespaceIndex(text: string): number {
	for (let index = text.length - 1; index >= 0; index -= 1) {
		const code = text.charCodeAt(index);
		if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
			return index;
		}
	}
	return -1;
}

const STREAMING_ALWAYS_PARSE_LIMIT = 1024;
const STREAMING_LARGE_REPARSE_STRIDE = 8192;

/**
 * Incremental streaming JSON tracker that avoids O(L^2) full-prefix reparsing during large
 * tool-call arguments (e.g. 40KB `write`/`edit` payloads) while still reparsing immediately
 * whenever a top-level property finishes so downstream consumers see completed keys on the
 * exact chunk they close.
 */
export class StreamingToolArgsParser {
	private inString = false;
	private escaped = false;
	private depth = 0;
	private lastParsedLength = 0;
	private value: Record<string, unknown> = {};

	push(partialJson: string, delta: string): Record<string, unknown> {
		let topLevelBoundary = false;
		for (let index = 0; index < delta.length; index += 1) {
			const code = delta.charCodeAt(index);
			if (this.inString) {
				if (this.escaped) {
					this.escaped = false;
				} else if (code === 0x5c) {
					this.escaped = true;
				} else if (code === 0x22) {
					this.inString = false;
				}
				continue;
			}
			if (code === 0x22) {
				this.inString = true;
			} else if (code === 0x7b || code === 0x5b) {
				this.depth += 1;
			} else if (code === 0x7d || code === 0x5d) {
				this.depth = Math.max(0, this.depth - 1);
				if (this.depth <= 1) topLevelBoundary = true;
			} else if (code === 0x2c && this.depth === 1) {
				topLevelBoundary = true;
			}
		}

		const shouldParse =
			partialJson.length <= STREAMING_ALWAYS_PARSE_LIMIT ||
			topLevelBoundary ||
			partialJson.length - this.lastParsedLength >= STREAMING_LARGE_REPARSE_STRIDE;

		if (shouldParse) {
			this.lastParsedLength = partialJson.length;
			this.value = parseStreamingJson(partialJson);
		}
		return this.value;
	}

	reset(initial?: Record<string, unknown>): void {
		this.inString = false;
		this.escaped = false;
		this.depth = 0;
		this.lastParsedLength = 0;
		this.value = initial ?? {};
	}
}

const streamingParsers = new WeakMap<object, StreamingToolArgsParser>();

/**
 * Stateful per-block streaming tool argument parser backed by WeakMap so providers avoid
 * attaching private fields to emitted ToolCall blocks while eliminating O(L^2) full-prefix parsing.
 */
export function parseStreamingToolArguments(
	owner: object,
	partialJson: string,
	delta: string,
): Record<string, unknown> {
	let parser = streamingParsers.get(owner);
	if (!parser) {
		parser = new StreamingToolArgsParser();
		streamingParsers.set(owner, parser);
	}
	return parser.push(partialJson, delta);
}

export type ToolArgumentsParse =
	| { readonly ok: true; readonly value: Record<string, unknown> }
	| { readonly ok: false };

/** 最终化工具参数：只接受完整 JSON 对象；空串视为无参数 `{}`。不做任何修补。 */
export function parseToolArgumentsStrict(raw: string | undefined): ToolArgumentsParse {
	if (raw === undefined || raw.trim() === "") return { ok: true, value: {} };
	try {
		const value: unknown = JSON.parse(raw);
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? { ok: true, value: value as Record<string, unknown> }
			: { ok: false };
	} catch {
		return { ok: false };
	}
}
