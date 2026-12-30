import {
	isProgramStatusKind,
	isProgramStatusState,
	type ProgramStatusKind,
	type ProgramStatusState,
	programStatusStateCarriesProgress,
} from "./protocol.js";
import type { ProgramStatusRecord } from "./records.js";

/**
 * 外部 CLI 程序通过 OSC 7501 上报的实时状态快照（纯内存态，不落盘）。
 */
export interface ProgramStatusFacet {
	readonly state: ProgramStatusState;
	/** 仅在 `state === "blocked"` 时存在：区分审批、提问或登录态失效。 */
	readonly kind?: ProgramStatusKind;
	/** 0–100，仅在 `working` / `blocked` 时存在。 */
	readonly progress?: number;
	/** 已清洗不可见格式符并限制长度的单行实时短语。 */
	readonly message?: string;
	readonly app?: string;
	readonly title?: string;
	/** 主进程读取到该上报时的时间戳（ms）。 */
	readonly observedAt: number;
}

const PROGRAM_STATUS_MESSAGE_MAX_LENGTH = 400;

// 按规范安全建议剥离双向控制符与零宽字符，防止终端外 UI 文案被伪装。
const INVISIBLE_FORMATTING_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function sliceWithoutSplittingSurrogate(text: string, maxCodeUnits: number): string {
	if (text.length <= maxCodeUnits) return text;
	if (maxCodeUnits <= 0) return "";
	const lastCode = text.charCodeAt(maxCodeUnits - 1);
	if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
		return text.slice(0, maxCodeUnits - 1);
	}
	return text.slice(0, maxCodeUnits);
}

/** 将外部程序提供的展示文案清洗并截断为安全单行文本，空文本返回 undefined。 */
export function programStatusDisplayText(text: string | undefined): string | undefined {
	const cleaned = text?.replace(INVISIBLE_FORMATTING_RE, "").trim();
	if (!cleaned) return undefined;
	if (cleaned.length <= PROGRAM_STATUS_MESSAGE_MAX_LENGTH) return cleaned;
	return `${sliceWithoutSplittingSurrogate(cleaned, PROGRAM_STATUS_MESSAGE_MAX_LENGTH - 1)}…`;
}

export function programStatusFacetFromRecord(record: ProgramStatusRecord, observedAt: number): ProgramStatusFacet {
	const message = programStatusDisplayText(record.msg);
	const title = programStatusDisplayText(record.title);
	return {
		state: record.state,
		...(record.kind !== undefined ? { kind: record.kind } : {}),
		...(record.progress !== undefined ? { progress: record.progress } : {}),
		...(message !== undefined ? { message } : {}),
		...(record.app !== undefined ? { app: record.app } : {}),
		...(title !== undefined ? { title } : {}),
		observedAt,
	};
}

/** 忽略 observedAt，判断两条 Facet 的业务内容是否一致。 */
export function programStatusFacetsEqual(
	a: ProgramStatusFacet | null | undefined,
	b: ProgramStatusFacet | null | undefined,
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.state === b.state &&
		a.kind === b.kind &&
		a.progress === b.progress &&
		a.message === b.message &&
		a.app === b.app &&
		a.title === b.title
	);
}

/** 校验来自 IPC 或外部边界的未知值，畸形输入整条丢弃。 */
export function normalizeProgramStatusFacet(value: unknown): ProgramStatusFacet | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const obj = Object.fromEntries(Object.entries(value));
	const state = obj.state;
	if (!isProgramStatusState(state) || typeof obj.observedAt !== "number" || !Number.isFinite(obj.observedAt)) {
		return undefined;
	}
	const kind = state === "blocked" && isProgramStatusKind(obj.kind) ? obj.kind : undefined;
	const progress =
		programStatusStateCarriesProgress(state) &&
		typeof obj.progress === "number" &&
		Number.isInteger(obj.progress) &&
		obj.progress >= 0 &&
		obj.progress <= 100
			? obj.progress
			: undefined;
	const message = typeof obj.message === "string" ? programStatusDisplayText(obj.message) : undefined;
	const title = typeof obj.title === "string" ? programStatusDisplayText(obj.title) : undefined;
	const app = typeof obj.app === "string" && obj.app.trim().length > 0 ? obj.app.trim() : undefined;
	return {
		state,
		...(kind !== undefined ? { kind } : {}),
		...(progress !== undefined ? { progress } : {}),
		...(message !== undefined ? { message } : {}),
		...(app !== undefined ? { app } : {}),
		...(title !== undefined ? { title } : {}),
		observedAt: obj.observedAt,
	};
}

const FACET_PRIORITY: Readonly<Record<ProgramStatusState, number>> = {
	blocked: 0,
	working: 1,
	error: 2,
	done: 3,
	idle: 4,
};

/**
 * 同一会话并行跑多个外部调用时，选出最需要用户关注的那条状态：
 * blocked > working > error > done > idle；同优先级取更新更晚的一条。
 */
export function selectHigherPriorityProgramStatusFacet(
	current: ProgramStatusFacet | undefined,
	candidate: ProgramStatusFacet,
): ProgramStatusFacet {
	if (!current) return candidate;
	const currentRank = FACET_PRIORITY[current.state];
	const candidateRank = FACET_PRIORITY[candidate.state];
	if (candidateRank < currentRank) return candidate;
	if (candidateRank > currentRank) return current;
	return candidate.observedAt >= current.observedAt ? candidate : current;
}
