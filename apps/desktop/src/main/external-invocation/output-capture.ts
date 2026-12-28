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
	private head = Buffer.alloc(0);
	private tail = Buffer.alloc(0);
	private discardedBytes = 0;
	private readonly headLen: number;

	constructor(private readonly limit = EXTERNAL_INVOCATION_OUTPUT_LIMIT_BYTES) {
		this.headLen = Math.floor(limit / 2);
	}

	push(chunk: string | Uint8Array): void {
		let rest = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		if (rest.length === 0) return;
		if (this.head.length < this.headLen) {
			const need = this.headLen - this.head.length;
			const take = rest.subarray(0, need);
			this.head = Buffer.concat([this.head, take]);
			rest = rest.subarray(take.length);
		}
		if (rest.length === 0) return;
		this.tail = Buffer.concat([this.tail, rest]);
		const overflow = this.head.length + this.tail.length - this.limit;
		if (overflow > 0) {
			this.tail = this.tail.subarray(overflow);
			this.discardedBytes += overflow;
		}
	}

	snapshot(): CapturedExternalOutput {
		return {
			body: Buffer.concat([this.head, this.tail]),
			discardedBytes: this.discardedBytes,
		};
	}

	/** 截断时把头尾拆开，方便回放时在中间插入说明。未截断时正文全在 head。 */
	parts(): { head: string; tail: string; discardedBytes: number; headBytes: number } {
		if (this.discardedBytes === 0) {
			const body = Buffer.concat([this.head, this.tail]);
			return {
				head: body.toString("utf8"),
				tail: "",
				discardedBytes: 0,
				headBytes: body.length,
			};
		}
		return {
			head: this.head.toString("utf8"),
			tail: this.tail.toString("utf8"),
			discardedBytes: this.discardedBytes,
			headBytes: this.head.length,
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
