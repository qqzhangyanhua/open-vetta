/** penguin 把任务交给本机外部代理 CLI 的工具（ADR-0199）。 */
export const EXTERNAL_DELEGATION_TOOL_NAME = "delegate_to_external_agent";

/** 工具卡片上的阶段。主进程按对方报告的状态上报，渲染端翻成用户语言。 */
export const EXTERNAL_DELEGATION_PHASES = {
	starting: "external-delegation:starting",
	working: "external-delegation:working",
	permission: "external-delegation:permission",
	question: "external-delegation:question",
	auth: "external-delegation:auth",
	waiting: "external-delegation:waiting",
	readingReply: "external-delegation:reading-reply",
} as const;

export type ExternalDelegationOutcome = "turn-finished" | "turn-failed" | "exited" | "failed" | "stopped";

/** 工具结果的 details：哪一次调用、交给了谁、怎么结束的。 */
export interface ExternalDelegationDetails {
	readonly invocationId: string;
	readonly agentId: string;
	readonly outcome: ExternalDelegationOutcome;
	/** 在独立工作副本里运行时的副本 id（ADR-0200），工具卡片据此显示审阅区。 */
	readonly workingCopyId?: string;
}
