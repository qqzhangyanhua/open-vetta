import { generateDiffString } from "@vetta/runtime-node/coding";
import type { WorkingCopyChange, WorkingCopyFile, WorkingCopyPort } from "@vetta/runtime-node/working-copy";
import type {
	ExternalWorkingCopyFile,
	ExternalWorkingCopyLandResult,
	ExternalWorkingCopyReview,
} from "../../shared/external-working-copy.js";

/** 单个文件的 diff 超过这么多字就只列文件名，卡片上一屏看不完的改动去编辑器里看。 */
const FILE_DIFF_MAX_CHARS = 60_000;
/** 一次审阅传给渲染端的 diff 总量上限，超出后的文件只列文件名。 */
const REVIEW_DIFF_MAX_CHARS = 400_000;

/** 外部调用的副本 id（ADR-0200）。与蜂群工蜂、子代理的副本共用一个存放处，靠前缀分开。 */
export function externalWorkingCopyId(invocationId: string): string {
	return `external-${invocationId}`;
}

/** 副本现在的样子：还开着就列出相对基准改了的文件和 diff。 */
export async function reviewExternalWorkingCopy(
	copies: Pick<WorkingCopyPort, "get" | "changes">,
	invocationId: string,
): Promise<ExternalWorkingCopyReview> {
	const id = externalWorkingCopyId(invocationId);
	const copy = await copies.get(id);
	if (!copy) return { state: "gone" };
	if (copy.status === "discarded") return { state: "discarded" };
	let budget = REVIEW_DIFF_MAX_CHARS;
	const files = (await copies.changes(id)).map((change) => {
		const file = reviewFile(change, budget);
		budget -= file.diff?.length ?? 0;
		return file;
	});
	return { state: "open", files };
}

/** 先把项目的最新改动同步进副本，没有冲突再写回项目目录（ADR-0181 的落地）。 */
export async function landExternalWorkingCopy(
	copies: Pick<WorkingCopyPort, "land">,
	invocationId: string,
): Promise<ExternalWorkingCopyLandResult> {
	const result = await copies.land(externalWorkingCopyId(invocationId));
	if (result.status === "conflicted") {
		return { status: "conflicted", files: result.conflicts.map((conflict) => conflict.path) };
	}
	return { status: result.status, files: result.files };
}

/** 丢弃副本前先停掉还开着的终端：副本没了，对方接着干也落不了地。 */
export async function discardExternalWorkingCopy(
	deps: { readonly copies: Pick<WorkingCopyPort, "discard">; stop(invocationId: string): void },
	invocationId: string,
): Promise<void> {
	deps.stop(invocationId);
	await deps.copies.discard(externalWorkingCopyId(invocationId));
}

/** 恢复已丢弃的副本，把快照里的改动放回副本路径以便继续审阅或合入（ADR-0200）。 */
export async function restoreExternalWorkingCopy(
	copies: Pick<WorkingCopyPort, "restore">,
	invocationId: string,
): Promise<void> {
	await copies.restore(externalWorkingCopyId(invocationId));
}

function reviewFile(change: WorkingCopyChange, budget: number): ExternalWorkingCopyFile {
	const kind = change.before === null ? "added" : change.after === null ? "deleted" : "modified";
	const base = { path: change.path, change: kind } as const;
	if (isBinary(change.before) || isBinary(change.after)) return { ...base, diff: null, omitted: "binary" };
	const { diff } = generateDiffString(textOf(change.before), textOf(change.after));
	if (diff.length > Math.min(FILE_DIFF_MAX_CHARS, budget)) return { ...base, diff: null, omitted: "too-large" };
	return { ...base, diff, omitted: null };
}

function textOf(file: WorkingCopyFile | null): string {
	return file ? file.content.toString("utf8") : "";
}

/** 与 git 判断二进制的办法一致：前 8000 字节里有 NUL。 */
function isBinary(file: WorkingCopyFile | null): boolean {
	return file?.content.subarray(0, 8000).includes(0) === true;
}
