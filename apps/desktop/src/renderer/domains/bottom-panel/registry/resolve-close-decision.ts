import type { BottomPanelCloseConfirm, BottomPanelCloseReason, BottomPanelWillClose } from "./types";

/** 贡献方超过这个时间还没给出裁决就按「需要确认」处理。 */
export const CLOSE_GUARD_TIMEOUT_MS = 3000;

export type CloseOutcome =
	| { readonly kind: "close" }
	| { readonly kind: "cancel" }
	| { readonly kind: "confirm"; readonly confirm: BottomPanelCloseConfirm };

export interface ResolveCloseDecisionInput {
	readonly guard: BottomPanelWillClose | undefined;
	readonly tabId: string;
	readonly reason: BottomPanelCloseReason;
	/** 超时/异常时使用的通用确认文案。 */
	readonly fallbackConfirm: BottomPanelCloseConfirm;
	readonly timeoutMs?: number;
	readonly delay?: (ms: number) => Promise<void>;
}

/**
 * 切会话与退出应用时**跳过**确认：那两条路径上挂一个能阻塞的对话框，
 * 会把用户卡在退不出去的状态里。钩子仍会被调用，让贡献方有机会收尾。
 */
function skipsConfirm(reason: BottomPanelCloseReason): boolean {
	return reason === "session-switch" || reason === "app-quit";
}

function defaultDelay(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

export async function resolveCloseDecision({
	guard,
	tabId,
	reason,
	fallbackConfirm,
	timeoutMs = CLOSE_GUARD_TIMEOUT_MS,
	delay = defaultDelay,
}: ResolveCloseDecisionInput): Promise<CloseOutcome> {
	if (!guard) return { kind: "close" };

	const TIMED_OUT = "vetta:close-guard-timeout" as const;
	let decision: Awaited<ReturnType<BottomPanelWillClose>> | typeof TIMED_OUT;
	try {
		decision = await Promise.race<Awaited<ReturnType<BottomPanelWillClose>> | typeof TIMED_OUT>([
			Promise.resolve(guard({ tabId, reason })),
			delay(timeoutMs).then(() => TIMED_OUT),
		]);
	} catch {
		// 钩子自己抛了：同样按需要确认处理，不静默关掉。
		return skipsConfirm(reason) ? { kind: "close" } : { kind: "confirm", confirm: fallbackConfirm };
	}

	if (skipsConfirm(reason)) return { kind: "close" };
	if (decision === TIMED_OUT) return { kind: "confirm", confirm: fallbackConfirm };
	if (decision === true) return { kind: "close" };
	if (decision === false) return { kind: "cancel" };
	return { kind: "confirm", confirm: decision };
}

export type BatchCloseOutcome =
	| { readonly kind: "noop" }
	| { readonly kind: "close"; readonly tabIds: readonly string[] }
	| {
			readonly kind: "confirm";
			readonly tabIds: readonly string[];
			readonly guardedTabIds: readonly string[];
			readonly confirm: BottomPanelCloseConfirm;
	  };

export interface ResolveBatchCloseDecisionInput {
	readonly tabIds: readonly string[];
	readonly guards: ReadonlyMap<string, BottomPanelWillClose>;
	readonly reason: BottomPanelCloseReason;
	readonly fallbackConfirm: BottomPanelCloseConfirm;
	readonly formatBatchConfirm: (counts: {
		readonly totalCount: number;
		readonly guardedCount: number;
	}) => BottomPanelCloseConfirm;
	readonly timeoutMs?: number;
	readonly delay?: (ms: number) => Promise<void>;
}

/**
 * 批量关闭裁决：并行询问所有目标标签的守卫，将需要确认的项合并成一次确认，
 * 避免一次批量关闭连弹多个对话框。只剩单个标签时沿用它自己的确认文案。
 */
export async function resolveBatchCloseDecision({
	tabIds,
	guards,
	reason,
	fallbackConfirm,
	formatBatchConfirm,
	timeoutMs,
	delay,
}: ResolveBatchCloseDecisionInput): Promise<BatchCloseOutcome> {
	const uniqueIds = Array.from(new Set(tabIds));
	if (uniqueIds.length === 0) return { kind: "noop" };

	const outcomes = await Promise.all(
		uniqueIds.map(async (tabId) => ({
			tabId,
			outcome: await resolveCloseDecision({
				guard: guards.get(tabId),
				tabId,
				reason,
				fallbackConfirm,
				timeoutMs,
				delay,
			}),
		})),
	);

	const closableIds: string[] = [];
	const guarded: Array<{ readonly tabId: string; readonly confirm: BottomPanelCloseConfirm }> = [];
	for (const entry of outcomes) {
		if (entry.outcome.kind === "cancel") continue;
		closableIds.push(entry.tabId);
		if (entry.outcome.kind === "confirm") {
			guarded.push({ tabId: entry.tabId, confirm: entry.outcome.confirm });
		}
	}

	if (closableIds.length === 0) return { kind: "noop" };
	if (guarded.length === 0) return { kind: "close", tabIds: closableIds };

	const singleGuarded = closableIds.length === 1 && guarded.length === 1 ? guarded[0] : undefined;
	const confirm = singleGuarded
		? singleGuarded.confirm
		: formatBatchConfirm({ totalCount: closableIds.length, guardedCount: guarded.length });

	return {
		kind: "confirm",
		tabIds: closableIds,
		guardedTabIds: guarded.map((entry) => entry.tabId),
		confirm,
	};
}
