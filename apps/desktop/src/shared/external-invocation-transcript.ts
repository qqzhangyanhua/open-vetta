/**
 * 一次外部调用的会话记录在哪（ADR-0201），终端标签页切到对话视图时用。
 * - found：认出了这次调用自己的会话文件。
 * - waiting：调用还在跑，对方还没写出带这次任务的会话。
 * - unavailable：读不到（对方的会话格式不支持、没交代任务、或者跑完了也没找到），只能看终端。
 */
export type ExternalInvocationTranscript =
	| { readonly state: "found"; readonly path: string }
	| { readonly state: "waiting" }
	| { readonly state: "unavailable" };
