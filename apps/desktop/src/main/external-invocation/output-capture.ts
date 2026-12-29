export const EXTERNAL_INVOCATION_OUTPUT_LIMIT_BYTES = 5 * 1024 * 1024;

export interface CapturedExternalOutput {
	readonly body: Buffer;
	readonly discardedBytes: number;
}

/**
 * 超出上限时保留开头一半和结尾一半，中间字节数记在 discardedBytes。
 * 未超出时正文就是全部输出。
 */
export class ExternalInvocationOutputCapture {
	private readonly headChunks: Buffer[] = [];
	private headBytes = 0;
	private readonly tailChunks: Buffer[] = [];
	private tailBytes = 0;
	private tailRing: Buffer | null = null;
	private tailWritePos = 0;
	private discardedBytes = 0;
	private readonly headLen: number;
	private readonly tailCap: number;

	constructor(limit = EXTERNAL_INVOCATION_OUTPUT_LIMIT_BYTES) {
		this.headLen = Math.floor(limit / 2);
		this.tailCap = Math.max(0, limit - this.headLen);
	}

	push(chunk: string | Uint8Array): void {
		let rest = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		if (rest.length === 0) return;
		if (this.headBytes < this.headLen) {
			const need = this.headLen - this.headBytes;
			const take = rest.length <= need ? rest : rest.subarray(0, need);
			this.headChunks.push(take);
			this.headBytes += take.length;
			rest = rest.length <= need ? Buffer.alloc(0) : rest.subarray(take.length);
		}
		if (rest.length === 0) return;
		if (this.tailCap === 0) {
			this.discardedBytes += rest.length;
			return;
		}
		if (this.tailRing === null) {
			if (this.tailBytes + rest.length <= this.tailCap) {
				this.tailChunks.push(rest);
				this.tailBytes += rest.length;
				return;
			}
			// Transition once to a fixed-size ring buffer so subsequent writes stay O(chunk.length).
			const ring = Buffer.allocUnsafe(this.tailCap);
			const total = this.tailBytes + rest.length;
			const overflow = total - this.tailCap;
			this.discardedBytes += overflow;
			if (rest.length >= this.tailCap) {
				rest.copy(ring, 0, rest.length - this.tailCap, rest.length);
			} else {
				let skip = overflow;
				let writeOffset = 0;
				for (const part of this.tailChunks) {
					if (skip >= part.length) {
						skip -= part.length;
						continue;
					}
					part.copy(ring, writeOffset, skip, part.length);
					writeOffset += part.length - skip;
					skip = 0;
				}
				rest.copy(ring, writeOffset, 0, rest.length);
			}
			this.tailChunks.length = 0;
			this.tailRing = ring;
			this.tailBytes = this.tailCap;
			this.tailWritePos = 0;
			return;
		}
		this.discardedBytes += rest.length;
		if (rest.length >= this.tailCap) {
			rest.copy(this.tailRing, 0, rest.length - this.tailCap, rest.length);
			this.tailWritePos = 0;
			return;
		}
		const first = Math.min(rest.length, this.tailCap - this.tailWritePos);
		rest.copy(this.tailRing, this.tailWritePos, 0, first);
		if (first < rest.length) {
			rest.copy(this.tailRing, 0, first, rest.length);
		}
		this.tailWritePos = (this.tailWritePos + rest.length) % this.tailCap;
	}

	/** O(1) metadata read for periodic disk flush without decoding or concatenating buffers. */
	stats(): { readonly discardedBytes: number; readonly headBytes: number } {
		return {
			discardedBytes: this.discardedBytes,
			headBytes: this.discardedBytes === 0 ? this.headBytes + this.tailBytes : this.headBytes,
		};
	}

	private materializeHead(): Buffer {
		if (this.headChunks.length === 0) return Buffer.alloc(0);
		if (this.headChunks.length === 1) return this.headChunks[0]!;
		const merged = Buffer.concat(this.headChunks, this.headBytes);
		this.headChunks.length = 0;
		this.headChunks.push(merged);
		return merged;
	}

	private materializeTail(): Buffer {
		if (this.tailRing !== null) {
			if (this.tailWritePos === 0) return Buffer.from(this.tailRing);
			const out = Buffer.allocUnsafe(this.tailCap);
			const rightLen = this.tailCap - this.tailWritePos;
			this.tailRing.copy(out, 0, this.tailWritePos, this.tailCap);
			this.tailRing.copy(out, rightLen, 0, this.tailWritePos);
			return out;
		}
		if (this.tailChunks.length === 0) return Buffer.alloc(0);
		if (this.tailChunks.length === 1) return this.tailChunks[0]!;
		const merged = Buffer.concat(this.tailChunks, this.tailBytes);
		this.tailChunks.length = 0;
		this.tailChunks.push(merged);
		return merged;
	}

	snapshot(): CapturedExternalOutput {
		const head = this.materializeHead();
		const tail = this.materializeTail();
		return {
			body:
				tail.length === 0
					? head
					: head.length === 0
						? tail
						: Buffer.concat([head, tail], head.length + tail.length),
			discardedBytes: this.discardedBytes,
		};
	}

	/** 截断时把头尾拆开，方便回放时在中间插入说明。未截断时正文全在 head。 */
	parts(): { head: string; tail: string; discardedBytes: number; headBytes: number } {
		if (this.discardedBytes === 0) {
			const body = this.snapshot().body;
			return {
				head: body.toString("utf8"),
				tail: "",
				discardedBytes: 0,
				headBytes: body.length,
			};
		}
		const head = this.materializeHead();
		const tail = this.materializeTail();
		return {
			head: head.toString("utf8"),
			tail: tail.toString("utf8"),
			discardedBytes: this.discardedBytes,
			headBytes: head.length,
		};
	}
}

export interface ExternalOutputParts {
	readonly head: string;
	readonly tail: string;
	readonly discardedBytes: number;
}

export interface ExtractPlainExternalOutputOptions {
	/** 供引用回对话时的最大字符数上限（默认 12,000；超出时优先保留尾部结论）。 */
	readonly maxChars?: number;
}

const DEFAULT_PLAIN_OUTPUT_MAX_CHARS = 12_000;
const OSC_SEQUENCE_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const CSI_SEQUENCE_RE = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const SINGLE_ESC_RE = /\u001b[@-Z\\-_]/g;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function cleanTerminalText(raw: string): string {
	const withoutAnsi = raw
		.replace(OSC_SEQUENCE_RE, "")
		.replace(CSI_SEQUENCE_RE, "")
		.replace(SINGLE_ESC_RE, "")
		.replace(/\r\n/g, "\n");
	return withoutAnsi
		.split("\n")
		.map((line) => {
			// 处理终端进度条的 `\r` 覆盖刷新：只保留最后一次非空覆写结果。
			if (!line.includes("\r")) return line;
			const segments = line.split("\r");
			for (let i = segments.length - 1; i >= 0; i -= 1) {
				if (segments[i]!.length > 0) return segments[i]!;
			}
			return "";
		})
		.join("\n")
		.replace(CONTROL_CHAR_RE, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/**
 * 将外部终端捕获的原始 PTY 输出清洗为纯文本，去除 ANSI/OSC 控制序列与 `\r` 刷新噪声，
 * 便于把外部智能体的最终结论或日志干净地引用回主对话上下文。
 */
export function extractPlainExternalOutput(
	parts: ExternalOutputParts,
	options: ExtractPlainExternalOutputOptions = {},
): string {
	const maxChars = options.maxChars ?? DEFAULT_PLAIN_OUTPUT_MAX_CHARS;
	const head = cleanTerminalText(parts.head);
	const tail = parts.discardedBytes > 0 ? cleanTerminalText(parts.tail) : "";
	let combined =
		parts.discardedBytes > 0
			? [head, `[... ${parts.discardedBytes} bytes omitted ...]`, tail].filter(Boolean).join("\n")
			: head;

	if (maxChars > 0 && combined.length > maxChars) {
		const prefix = "[... earlier output truncated ...]\n";
		if (maxChars <= prefix.length) return combined.slice(-maxChars);
		combined = `${prefix}${combined.slice(-(maxChars - prefix.length))}`;
	}
	return combined;
}
