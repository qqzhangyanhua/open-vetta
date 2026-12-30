export const TERMINAL_DAEMON_PROTOCOL_VERSION = 1;

/** 单帧上限 16 MiB，覆盖 4 MiB 回放缓冲区及 JSON 开销，同时防止异常帧耗尽内存。 */
export const MAX_DAEMON_FRAME_BYTES = 16 * 1024 * 1024;

export const FRAME_KIND = {
	REQUEST: 0x01,
	RESPONSE: 0x02,
	EVENT: 0x03,
	DATA_WRITE: 0x04,
	DATA_OUTPUT: 0x05,
} as const;

export type FrameKind = (typeof FRAME_KIND)[keyof typeof FRAME_KIND];

export type DaemonOp = "hello" | "openOrAttach" | "resize" | "detach" | "dispose" | "foreground" | "list" | "shutdown";

export interface DaemonRequestMessage {
	readonly id: number;
	readonly op: DaemonOp;
	readonly params?: Record<string, unknown>;
}

export type DaemonResponseMessage =
	| {
			readonly id: number;
			readonly ok: true;
			readonly result?: unknown;
	  }
	| {
			readonly id: number;
			readonly ok: false;
			readonly error: {
				readonly code: string;
				readonly message: string;
			};
	  };

export type DaemonEventMessage =
	| {
			readonly event: "exit";
			readonly sessionId: string;
			readonly exitCode: number | null;
			readonly signal?: number;
	  }
	| {
			readonly event: "foreground";
			readonly sessionId: string;
			readonly foregroundProcess: string | null;
	  };

export interface DaemonSessionSummary {
	readonly sessionId: string;
	readonly sessionKey: string | null;
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	readonly attached: boolean;
	readonly exited: boolean;
	readonly exitCode: number | null;
	readonly signal?: number;
	readonly foregroundProcess: string | null;
	readonly createdAt: number;
}

export interface DaemonHelloResult {
	readonly daemonPid: number;
	readonly protocolVersion: number;
	readonly startedAt: number;
	readonly sessions: readonly DaemonSessionSummary[];
}

export interface DaemonOpenOrAttachParams {
	readonly sessionKey?: string;
	readonly file: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly cols: number;
	readonly rows: number;
	readonly env: Readonly<Record<string, string>>;
}

export interface DaemonOpenOrAttachResult {
	readonly sessionId: string;
	readonly sessionKey: string | null;
	readonly reattached: boolean;
	readonly replay: string;
	readonly replayTruncated: boolean;
	readonly exited: boolean;
	readonly exitCode: number | null;
	readonly signal?: number;
	readonly foregroundProcess: string | null;
}

export type DecodedFrame =
	| { readonly kind: typeof FRAME_KIND.REQUEST; readonly message: DaemonRequestMessage }
	| { readonly kind: typeof FRAME_KIND.RESPONSE; readonly message: DaemonResponseMessage }
	| { readonly kind: typeof FRAME_KIND.EVENT; readonly message: DaemonEventMessage }
	| { readonly kind: typeof FRAME_KIND.DATA_WRITE; readonly sessionId: string; readonly data: string }
	| { readonly kind: typeof FRAME_KIND.DATA_OUTPUT; readonly sessionId: string; readonly data: string };

const HEADER_BYTES = 5;

export function encodeFrame(kind: FrameKind, payload: Buffer): Buffer {
	if (payload.length > MAX_DAEMON_FRAME_BYTES) {
		throw new Error(`Frame payload too large: ${payload.length} bytes`);
	}
	const frame = Buffer.allocUnsafe(HEADER_BYTES + payload.length);
	frame.writeUInt32BE(payload.length, 0);
	frame.writeUInt8(kind, 4);
	payload.copy(frame, HEADER_BYTES);
	return frame;
}

export function encodeJsonFrame(
	kind: typeof FRAME_KIND.REQUEST | typeof FRAME_KIND.RESPONSE | typeof FRAME_KIND.EVENT,
	message: unknown,
): Buffer {
	return encodeFrame(kind, Buffer.from(JSON.stringify(message), "utf8"));
}

export function encodeDataFrame(
	kind: typeof FRAME_KIND.DATA_WRITE | typeof FRAME_KIND.DATA_OUTPUT,
	sessionId: string,
	data: string,
): Buffer {
	const idBuf = Buffer.from(sessionId, "utf8");
	const dataBuf = Buffer.from(data, "utf8");
	const payload = Buffer.allocUnsafe(4 + idBuf.length + dataBuf.length);
	payload.writeUInt32BE(idBuf.length, 0);
	idBuf.copy(payload, 4);
	dataBuf.copy(payload, 4 + idBuf.length);
	return encodeFrame(kind, payload);
}

function decodeDataPayload(payload: Buffer): { readonly sessionId: string; readonly data: string } {
	if (payload.length < 4) throw new Error("Truncated data frame payload");
	const idLen = payload.readUInt32BE(0);
	if (4 + idLen > payload.length) throw new Error("Invalid sessionId length in data frame");
	const sessionId = payload.subarray(4, 4 + idLen).toString("utf8");
	const data = payload.subarray(4 + idLen).toString("utf8");
	return { sessionId, data };
}

/**
 * 流式定长帧解码器：兼容任意分包与粘包，遇到超长或未知帧类型立即抛错。
 */
export class DaemonFrameDecoder {
	private buffer: Buffer = Buffer.alloc(0);

	push(chunk: Buffer): DecodedFrame[] {
		if (chunk.length === 0) return [];
		this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
		const frames: DecodedFrame[] = [];

		while (this.buffer.length >= HEADER_BYTES) {
			const payloadLen = this.buffer.readUInt32BE(0);
			if (payloadLen > MAX_DAEMON_FRAME_BYTES) {
				this.buffer = Buffer.alloc(0);
				throw new Error(`Daemon frame exceeds max size (${payloadLen} > ${MAX_DAEMON_FRAME_BYTES})`);
			}
			const totalLen = HEADER_BYTES + payloadLen;
			if (this.buffer.length < totalLen) break;

			const kind = this.buffer.readUInt8(4);
			const payload = this.buffer.subarray(HEADER_BYTES, totalLen);
			this.buffer = this.buffer.subarray(totalLen);

			if (kind === FRAME_KIND.DATA_WRITE || kind === FRAME_KIND.DATA_OUTPUT) {
				const decoded = decodeDataPayload(payload);
				frames.push({ kind, ...decoded });
				continue;
			}
			if (kind === FRAME_KIND.REQUEST || kind === FRAME_KIND.RESPONSE || kind === FRAME_KIND.EVENT) {
				const parsed: unknown = JSON.parse(payload.toString("utf8"));
				if (kind === FRAME_KIND.REQUEST) {
					frames.push({ kind, message: parsed as DaemonRequestMessage });
				} else if (kind === FRAME_KIND.RESPONSE) {
					frames.push({ kind, message: parsed as DaemonResponseMessage });
				} else {
					frames.push({ kind, message: parsed as DaemonEventMessage });
				}
				continue;
			}
			throw new Error(`Unknown daemon frame kind: 0x${kind.toString(16)}`);
		}

		return frames;
	}

	reset(): void {
		this.buffer = Buffer.alloc(0);
	}
}
