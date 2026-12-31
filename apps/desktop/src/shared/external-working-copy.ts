/** 外部调用在独立工作副本里运行（ADR-0200）：主进程与渲染端共用的审阅数据。 */

/** 开不出副本的原因，与工作副本服务（ADR-0181）的 `use-claims` 一致。 */
export const EXTERNAL_WORKING_COPY_UNAVAILABLE_REASONS = [
	"no-cheap-clone",
	"git-unavailable",
	"unborn-repository",
	"copies-inside-directory",
] as const;

export type ExternalWorkingCopyUnavailableReason = (typeof EXTERNAL_WORKING_COPY_UNAVAILABLE_REASONS)[number];

const UNAVAILABLE_PREFIX = "external-working-copy-unavailable:";

/** 开不出副本时的报错文字。IPC 只传得过错误文字，渲染端靠它认出原因再翻译。 */
export function externalWorkingCopyUnavailableMessage(reason: ExternalWorkingCopyUnavailableReason): string {
	return `${UNAVAILABLE_PREFIX}${reason}`;
}

/** 从发送失败的错误里认出「开不出副本」及其原因；不是这类错误返回 null。 */
export function readExternalWorkingCopyUnavailable(error: unknown): ExternalWorkingCopyUnavailableReason | null {
	const message = error instanceof Error ? error.message : String(error);
	return (
		EXTERNAL_WORKING_COPY_UNAVAILABLE_REASONS.find((reason) => message.includes(`${UNAVAILABLE_PREFIX}${reason}`)) ??
		null
	);
}

/** 副本里改了的一个文件。`diff` 与 edit 工具的 diff 同一格式；二进制或太大时为 null，由 `omitted` 说明。 */
export interface ExternalWorkingCopyFile {
	readonly path: string;
	readonly change: "added" | "modified" | "deleted";
	readonly diff: string | null;
	readonly omitted: "binary" | "too-large" | null;
}

export type ExternalWorkingCopyReview =
	| { readonly state: "open"; readonly files: readonly ExternalWorkingCopyFile[] }
	/** 用户丢弃了副本。 */
	| { readonly state: "discarded" }
	/** 副本已不存在（被定时清理，或从没开成）。 */
	| { readonly state: "gone" };

export type ExternalWorkingCopyLandResult =
	/** 已写进项目目录，未提交。没有改动时 `files` 为空。 */
	| { readonly status: "landed"; readonly files: readonly string[] }
	/** 项目里这些文件在同步和写回之间被改了，什么也没写，可以再合入一次。 */
	| { readonly status: "retry"; readonly files: readonly string[] }
	/** 与项目里的改动冲突，什么也没写；冲突标记留在副本里。 */
	| { readonly status: "conflicted"; readonly files: readonly string[] };
