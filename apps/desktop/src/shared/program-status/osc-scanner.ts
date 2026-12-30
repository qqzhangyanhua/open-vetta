import {
	PROGRAM_STATUS_MAX_BODY_BYTES,
	PROGRAM_STATUS_OSC_PREFIX,
	type ProgramStatusMessage,
	parseProgramStatusBody,
} from "./protocol.js";

/**
 * PTY 输出流中与 OSC 7501 记录生命周期相关的事件，按字节序排列。
 */
export type ProgramStatusStreamEvent =
	| (ProgramStatusMessage & { readonly offset: number })
	| { readonly type: "prompt-start"; readonly offset: number }
	| { readonly type: "full-reset"; readonly offset: number };

const PROMPT_START_MARKER = "\x1b]133;A";
const FULL_RESET_MARKER = "\x1bc";
const MARKERS = [PROGRAM_STATUS_OSC_PREFIX, PROMPT_START_MARKER, FULL_RESET_MARKER] as const;
const MAX_BODY_LENGTH = PROGRAM_STATUS_MAX_BODY_BYTES;
const MAX_PROMPT_START_OPTIONS_LENGTH = 512;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

/** 把短 slice 拷贝成独立字符串，避免截断缓冲钉住大块 PTY chunk 内存，且保持零 Node 专有依赖。 */
function detachSlice(value: string): string {
	return value.length === 0 ? "" : utf8Decoder.decode(utf8Encoder.encode(value));
}

function markerPrefixCarry(data: string): string {
	const lastEsc = data.lastIndexOf("\x1b");
	if (lastEsc === -1 || data.length - lastEsc >= PROGRAM_STATUS_OSC_PREFIX.length) {
		return "";
	}
	const suffix = data.slice(lastEsc);
	return MARKERS.some((marker) => marker.length > suffix.length && marker.startsWith(suffix))
		? detachSlice(suffix)
		: "";
}

interface OscFrameEnd {
	readonly index: number;
	readonly length: number;
	readonly aborted?: true;
}

/** 扫描 [from, limit) 范围内的 OSC 终止符（BEL、ST、非 ST ESC，或 CAN/SUB 中止）。 */
function findOscTerminator(data: string, from: number, limit: number): OscFrameEnd | null {
	const end = Math.min(limit, data.length);
	for (let index = from; index < end; index += 1) {
		const code = data.charCodeAt(index);
		if (code === 0x07) {
			return { index, length: 1 };
		}
		if (code === 0x18 || code === 0x1a) {
			return { index, length: 1, aborted: true };
		}
		if (code === 0x1b && index + 1 < data.length) {
			return { index, length: data.charCodeAt(index + 1) === 0x5c ? 2 : 0 };
		}
	}
	return null;
}

/**
 * 面向单条 PTY 输出流的有状态 OSC 7501 扫描器。
 * 支持任意 chunk 边界切分，且绝不改写原始 PTY 字节流。
 */
export function createProgramStatusOscScanner(): (data: string) => ProgramStatusStreamEvent[] {
	let pending = "";

	return (data) => {
		if (pending.length === 0 && !data.includes("\x1b")) {
			return [];
		}
		if (
			pending.length === 0 &&
			!data.includes(PROGRAM_STATUS_OSC_PREFIX) &&
			!data.includes(PROMPT_START_MARKER) &&
			!data.includes(FULL_RESET_MARKER)
		) {
			pending = markerPrefixCarry(data);
			return [];
		}

		const carried = pending.length;
		const combined = pending + data;
		pending = "";
		const events: ProgramStatusStreamEvent[] = [];
		const offsetOf = (end: number): number => Math.max(0, end - carried);
		let cursor = 0;

		while (cursor < combined.length) {
			const esc = combined.indexOf("\x1b", cursor);
			if (esc === -1) break;

			if (combined.startsWith(FULL_RESET_MARKER, esc)) {
				cursor = esc + FULL_RESET_MARKER.length;
				events.push({ type: "full-reset", offset: offsetOf(cursor) });
				continue;
			}

			if (combined.startsWith(PROMPT_START_MARKER, esc)) {
				const afterMark = esc + PROMPT_START_MARKER.length;
				const next = combined.charCodeAt(afterMark);
				// `133;AB` 是别的标记；必须是 BEL、ESC 或 `;` 参数才算 prompt-start。
				const isPromptStart = next === 0x07 || next === 0x1b || next === 0x3b;
				const terminator = isPromptStart
					? findOscTerminator(combined, afterMark, afterMark + MAX_PROMPT_START_OPTIONS_LENGTH)
					: null;
				if (terminator !== null) {
					cursor = terminator.index + terminator.length;
					if (!terminator.aborted) {
						events.push({ type: "prompt-start", offset: offsetOf(cursor) });
					}
					continue;
				}
				if (
					(Number.isNaN(next) || isPromptStart) &&
					combined.length - afterMark < MAX_PROMPT_START_OPTIONS_LENGTH
				) {
					pending = detachSlice(combined.slice(esc));
					break;
				}
				cursor = afterMark;
				continue;
			}

			if (!combined.startsWith(PROGRAM_STATUS_OSC_PREFIX, esc)) {
				if (combined.length - esc < PROGRAM_STATUS_OSC_PREFIX.length) {
					pending = markerPrefixCarry(combined.slice(esc));
					if (pending.length > 0) break;
				}
				cursor = esc + 1;
				continue;
			}

			const bodyStart = esc + PROGRAM_STATUS_OSC_PREFIX.length;
			const terminator = findOscTerminator(combined, bodyStart, bodyStart + MAX_BODY_LENGTH + 1);
			if (terminator === null) {
				// 末尾单 ESC 可能是已达上限正文的 ST 起始字节，允许多留 1 字符等待下个 chunk 的 `\`。
				const retainable = MAX_BODY_LENGTH + (combined.endsWith("\x1b") ? 1 : 0);
				if (combined.length - bodyStart <= retainable) {
					pending = detachSlice(combined.slice(esc));
					break;
				}
				cursor = bodyStart;
				continue;
			}

			cursor = terminator.index + terminator.length;
			const message = terminator.aborted
				? null
				: parseProgramStatusBody(combined.slice(bodyStart, terminator.index));
			if (message) {
				events.push({ ...message, offset: offsetOf(cursor) });
			}
		}

		return events;
	};
}
