import {
	type ProgramStatusKind,
	type ProgramStatusReport,
	type ProgramStatusState,
	programStatusStateOutlivesProgram,
} from "./protocol.js";

export interface ProgramStatusRecord {
	/** null 表示根记录（进程自身）。 */
	readonly id: string | null;
	readonly state: ProgramStatusState;
	readonly kind?: ProgramStatusKind;
	readonly progress?: number;
	/** 自身 app，或向上继承的最近祖先 app。 */
	readonly app?: string;
	readonly title?: string;
	readonly msg?: string;
}

/** 规范上限：超过后按 LRU 淘汰最久未更新的记录，防止失控程序撑爆内存。 */
export const PROGRAM_STATUS_MAX_RECORDS = 256;

const ROOT_KEY = "";

function isAtOrBeneath(id: string, ancestor: string): boolean {
	return id === ancestor || id.startsWith(`${ancestor}/`);
}

/** 单条终端上的 OSC 7501 记录集合；所有变更方法返回是否实际发生改动。 */
export class ProgramStatusRecordSet {
	private readonly records = new Map<string, Omit<ProgramStatusRecord, "app"> & { ownApp?: string }>();

	apply(report: ProgramStatusReport): boolean {
		const key = report.id ?? ROOT_KEY;
		if (report.state === "clear") {
			if (report.id === null) {
				return this.reset();
			}
			let changed = false;
			for (const existing of [...this.records.keys()]) {
				if (existing !== ROOT_KEY && isAtOrBeneath(existing, key)) {
					this.records.delete(existing);
					changed = true;
				}
			}
			return changed;
		}

		this.records.delete(key);
		if (this.records.size >= PROGRAM_STATUS_MAX_RECORDS) {
			const oldest = this.records.keys().next().value;
			if (oldest !== undefined) {
				this.records.delete(oldest);
			}
		}
		this.records.set(key, {
			id: report.id,
			state: report.state,
			...(report.kind !== undefined ? { kind: report.kind } : {}),
			...(report.progress !== undefined ? { progress: report.progress } : {}),
			...(report.app !== undefined ? { ownApp: report.app } : {}),
			...(report.title !== undefined ? { title: report.title } : {}),
			...(report.msg !== undefined ? { msg: report.msg } : {}),
		});
		return true;
	}

	/** 收到 OSC 133;A（回到提示符）：清除非 done/error 的活跃记录。 */
	endProgram(): boolean {
		let changed = false;
		for (const [key, record] of [...this.records]) {
			if (!programStatusStateOutlivesProgram(record.state)) {
				this.records.delete(key);
				changed = true;
			}
		}
		return changed;
	}

	/** 收到 RIS（`ESC c`）或根级 `state=clear`：清空所有记录。 */
	reset(): boolean {
		const changed = this.records.size > 0;
		this.records.clear();
		return changed;
	}

	root(): ProgramStatusRecord | undefined {
		return this.resolve(ROOT_KEY);
	}

	/** 所有非根记录，按更新时间从旧到新排列。 */
	descendants(): ProgramStatusRecord[] {
		const result: ProgramStatusRecord[] = [];
		for (const key of this.records.keys()) {
			if (key === ROOT_KEY) continue;
			const record = this.resolve(key);
			if (record) result.push(record);
		}
		return result;
	}

	private resolve(key: string): ProgramStatusRecord | undefined {
		const stored = this.records.get(key);
		if (!stored) return undefined;
		const { ownApp, ...record } = stored;
		const app = ownApp ?? this.inheritedApp(key);
		return app !== undefined ? { ...record, app } : record;
	}

	private inheritedApp(key: string): string | undefined {
		let cursor = key;
		while (cursor !== ROOT_KEY) {
			const slash = cursor.lastIndexOf("/");
			cursor = slash === -1 ? ROOT_KEY : cursor.slice(0, slash);
			const app = this.records.get(cursor)?.ownApp;
			if (app !== undefined) return app;
		}
		return undefined;
	}
}

/**
 * 为单条终端选出对外展示与提醒所用的生效记录：
 * - 根记录处于 `blocked` 时直接使用根记录；
 * - 否则若根记录活跃或不存在，且存在处于 `blocked` 的子代理记录（排除 OpenCode，它用子 id 报同主机别的根会话），
 *   则把最近更新的阻塞子记录冒泡上来，确保子代理卡在审批/提问时也能及时提醒用户；
 * - 其余情况沿用根记录（若无根记录且有正在 `working` 的子记录，则回退该子记录）。
 */
export function selectEffectiveProgramStatusRecord(records: ProgramStatusRecordSet): ProgramStatusRecord | undefined {
	const root = records.root();
	if (root?.state === "blocked") return root;

	// OpenCode 用非空 id 标识同主机上的其他平级会话，而非本会话的子代理。
	const descendants = root?.app === "opencode" ? [] : records.descendants();
	for (let index = descendants.length - 1; index >= 0; index -= 1) {
		const child = descendants[index];
		if (child?.state === "blocked") return child;
	}
	if (root) return root;
	for (let index = descendants.length - 1; index >= 0; index -= 1) {
		const child = descendants[index];
		if (child?.state === "working") return child;
	}
	return descendants.at(-1);
}
