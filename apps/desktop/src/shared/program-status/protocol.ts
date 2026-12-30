// Program Status Protocol (OSC 7501) wire grammar:
// https://www.superlogical.com/rex/docs/build/program-status

export const PROGRAM_STATUS_OSC_PREFIX = "\x1b]7501;";

export const PROGRAM_STATUS_STATES = ["idle", "working", "done", "blocked", "error"] as const;
export type ProgramStatusState = (typeof PROGRAM_STATUS_STATES)[number];

export const PROGRAM_STATUS_KINDS = ["permission", "question", "auth"] as const;
export type ProgramStatusKind = (typeof PROGRAM_STATUS_KINDS)[number];

/**
 * 回复给支持 OSC 7501 探针（`ESC ] 7501 ; ? ST`）的 CLI 程序的唯一字节序列，
 * 显式声明宿主支持的 states 与 kinds。
 */
export const PROGRAM_STATUS_QUERY_REPLY = `${PROGRAM_STATUS_OSC_PREFIX}?:states=${PROGRAM_STATUS_STATES.join(",")}:kinds=${PROGRAM_STATUS_KINDS.join(",")}\x1b\\`;

/** 协议限制整条序列不超过 4096 字节；`ESC ] 7501 ;` 与 `ESC \\` 占去 9 字节。 */
export const PROGRAM_STATUS_MAX_BODY_BYTES = 4087;
const MAX_KEY_BYTES = 16;
const MAX_MSG_ENCODED = 2732;
const MAX_MSG_DECODED = 2048;
const MAX_TITLE_ENCODED = 256;
const MAX_TITLE_DECODED = 192;
const MAX_ID_LENGTH = 128;
const MAX_ID_DEPTH = 8;
const MAX_APP_BYTES = 32;

export interface ProgramStatusReport {
	/** null 表示根记录（进程自身），非空表示子记录（如子代理）。 */
	readonly id: string | null;
	readonly state: ProgramStatusState | "clear";
	readonly kind?: ProgramStatusKind;
	readonly progress?: number;
	readonly app?: string;
	readonly title?: string;
	readonly msg?: string;
}

export type ProgramStatusMessage =
	| { readonly type: "query" }
	| { readonly type: "report"; readonly report: ProgramStatusReport };

const KEY_RE = /^[a-z]+$/;
const VALUE_RE = /^[A-Za-z0-9_.,+/=-]*$/;
const SEGMENT_RE = /^[A-Za-z0-9_.+-]{1,32}$/;
const APP_RE = /^[A-Za-z0-9_.+-]+$/;
const PROGRESS_RE = /^0*(\d{1,3})$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function isUtf8ByteLengthWithinLimit(value: string, maxBytes: number): boolean {
	// 每个 UTF-16 code unit 最多编为 3 个 UTF-8 字节，先用廉价上界快速放行。
	if (value.length * 3 <= maxBytes) return true;
	if (value.length > maxBytes) return false;
	return utf8Encoder.encode(value).byteLength <= maxBytes;
}

export function isProgramStatusState(value: unknown): value is ProgramStatusState {
	return PROGRAM_STATUS_STATES.some((state) => state === value);
}

export function isProgramStatusKind(value: unknown): value is ProgramStatusKind {
	return PROGRAM_STATUS_KINDS.some((kind) => kind === value);
}

/** 审批与提问属于当前轮次；登录态失效等 auth 阻塞可跨越轮次存在。 */
export function isTurnScopedProgramStatusKind(kind: ProgramStatusKind | undefined): boolean {
	return kind === "permission" || kind === "question";
}

/** 仅 working / blocked 允许携带 progress 百分比。 */
export function programStatusStateCarriesProgress(state: ProgramStatusState | "clear"): boolean {
	return state === "working" || state === "blocked";
}

/** done / error 在程序返回 shell 提示符（OSC 133;A）后仍保留结果。 */
export function programStatusStateOutlivesProgram(state: ProgramStatusState): boolean {
	return state === "done" || state === "error";
}

export function isProgramStatusQueryBody(body: string): boolean {
	return body.trim() === "?";
}

function isValidId(id: string): boolean {
	if (id.length === 0 || id.length > MAX_ID_LENGTH) return false;
	const segments = id.split("/");
	return segments.length <= MAX_ID_DEPTH && segments.every((segment) => SEGMENT_RE.test(segment));
}

function decodeBase64Text(encoded: string, maxDecodedBytes: number): string | null {
	if (!BASE64_RE.test(encoded)) return null;
	const unpadded = encoded.replace(/=+$/, "");
	if (unpadded.length % 4 === 1) return null;
	let binary: string;
	try {
		binary = atob(unpadded + "=".repeat((4 - (unpadded.length % 4)) % 4));
	} catch {
		return null;
	}
	if (binary.length > maxDecodedBytes) return null;
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	let text: string;
	try {
		text = utf8Decoder.decode(bytes);
	} catch {
		return null;
	}
	return CONTROL_RE.test(text) ? null : text;
}

/**
 * 解析位于 `OSC 7501;` 与终止符之间的正文。
 * 返回 null 表示按规范整条丢弃（缺 state、非法 id、超长字段、非法 base64 或含控制字符）。
 */
export function parseProgramStatusBody(body: string): ProgramStatusMessage | null {
	if (!isUtf8ByteLengthWithinLimit(body, PROGRAM_STATUS_MAX_BODY_BYTES)) {
		return null;
	}
	if (isProgramStatusQueryBody(body)) {
		return { type: "query" };
	}

	const pairs = new Map<string, string>();
	const texts: Partial<Record<"msg" | "title", string>> = {};

	for (const pair of body.split(":")) {
		const equals = pair.indexOf("=");
		if (equals === -1) continue;
		const key = pair.slice(0, equals).trim();
		const value = pair.slice(equals + 1).trim();

		// 按规范在跳过语法前先验超限，避免后续同名字段把前一个超限字段洗白。
		if (
			!isUtf8ByteLengthWithinLimit(key, MAX_KEY_BYTES) ||
			(key === "app" && !isUtf8ByteLengthWithinLimit(value, MAX_APP_BYTES)) ||
			(key === "msg" && !isUtf8ByteLengthWithinLimit(value, MAX_MSG_ENCODED)) ||
			(key === "title" && !isUtf8ByteLengthWithinLimit(value, MAX_TITLE_ENCODED)) ||
			(key === "id" && !isValidId(value))
		) {
			return null;
		}
		if (!KEY_RE.test(key) || !VALUE_RE.test(value)) {
			continue;
		}
		if (key === "msg" || key === "title") {
			const decoded = decodeBase64Text(value, key === "msg" ? MAX_MSG_DECODED : MAX_TITLE_DECODED);
			if (decoded === null) return null;
			texts[key] = decoded;
			continue;
		}
		pairs.set(key, value);
	}

	const state = pairs.get("state");
	if (state === undefined || (state !== "clear" && !isProgramStatusState(state))) {
		return null;
	}

	const rawId = pairs.get("id");
	const kindRaw = pairs.get("kind");
	const kind = state === "blocked" && kindRaw !== undefined && isProgramStatusKind(kindRaw) ? kindRaw : undefined;

	const progressDigits = PROGRESS_RE.exec(pairs.get("progress") ?? "")?.[1];
	let progress: number | undefined;
	if (programStatusStateCarriesProgress(state) && progressDigits !== undefined) {
		const value = Number.parseInt(progressDigits, 10);
		if (value <= 100) progress = value;
	}

	const appRaw = pairs.get("app");
	const app = appRaw !== undefined && APP_RE.test(appRaw) ? appRaw : undefined;

	const report: ProgramStatusReport = {
		id: rawId ?? null,
		state,
		...(kind !== undefined ? { kind } : {}),
		...(progress !== undefined ? { progress } : {}),
		...(app !== undefined ? { app } : {}),
		...(texts.title ? { title: texts.title } : {}),
		...(texts.msg ? { msg: texts.msg } : {}),
	};
	return { type: "report", report };
}
