import { type ProgramStatusFacet, programStatusFacetsEqual } from "../../shared/program-status/index.js";
import type { ExternalInvocationService } from "./service.js";

/**
 * 一次委派怎么结束的。交互式终端答完一轮后仍开着（ADR-0128），所以对方报告「这一轮做完」就算结束；
 * 进程退出、启动失败、被停止（用户关掉终端或 penguin 被停）同样结束。
 */
export type ExternalDelegationEnd =
	| { readonly kind: "turn-finished" }
	| { readonly kind: "turn-failed"; readonly message: string | null }
	| { readonly kind: "exited" }
	| { readonly kind: "failed"; readonly reason: string }
	| { readonly kind: "stopped" };

export type ExternalDelegationService = Pick<
	ExternalInvocationService,
	"start" | "subscribe" | "subscribeProgramStatuses" | "stop"
>;

export interface ExternalDelegationRequest {
	readonly sessionId: string;
	readonly cwd: string;
	readonly agentId: string;
	readonly task: string;
	readonly toolCallId: string;
	/** 在会话目录的一份工作副本里运行（ADR-0200）。 */
	readonly isolated?: boolean;
	readonly signal: AbortSignal;
	/** 对方报告的状态变了（null：还没报告或已清除），用来更新工具卡片上的阶段。 */
	readonly onActivity?: (activity: ProgramStatusFacet | null) => void;
}

/**
 * 在新终端里把任务交给外部代理，等到这一轮结束。
 * 只有先报告过 working，之后的 done / idle / error 才算这一轮结束：有的 CLI 启动时先报 idle，那时还没开始干活。
 * 不支持 OSC 7501 的代理报告不了「这一轮做完」，只能等进程退出或被停止，所以调用方只该把会报告状态的代理交出来。
 */
export async function runExternalDelegation(
	service: ExternalDelegationService,
	request: ExternalDelegationRequest,
): Promise<{
	readonly invocationId: string;
	readonly end: ExternalDelegationEnd;
	readonly workingCopy?: { readonly id: string; readonly cwd: string };
}> {
	request.signal.throwIfAborted();
	let invocationId: string | null = null;
	let sawWorking = false;
	let reported: ProgramStatusFacet | null = null;
	let finish: (end: ExternalDelegationEnd) => void = () => {};
	const ended = new Promise<ExternalDelegationEnd>((resolve) => {
		finish = resolve;
	});
	// subscribe 会同步重放这个会话已有调用的状态，那些都不是这一次的。
	let armed = false;
	const offEvents = service.subscribe(
		request.sessionId,
		(event) => {
			if (!armed || event.type === "output" || event.type === "truncated" || event.type === "program-status") return;
			if (event.delegation?.toolCallId !== request.toolCallId) return;
			// running 在进程拉起之前发出，start 还没返回就能认出这一次的调用。
			invocationId ??= event.invocationId;
			if (event.invocationId !== invocationId) return;
			if (event.type === "completed") finish({ kind: "exited" });
			else if (event.type === "failed") finish({ kind: "failed", reason: event.reason });
			else if (event.type === "interrupted") finish({ kind: "stopped" });
		},
		{ replayOutput: false },
	);
	armed = true;
	const offStatus = service.subscribeProgramStatuses((snapshots) => {
		if (!invocationId) return;
		const mine = snapshots.find((snapshot) => snapshot.invocationId === invocationId);
		const facet = mine?.facet ?? null;
		if (programStatusFacetsEqual(reported, facet)) return;
		reported = facet;
		request.onActivity?.(facet);
		if (!facet) return;
		if (facet.state === "working") {
			sawWorking = true;
			return;
		}
		if (!sawWorking) return;
		if (facet.state === "done" || facet.state === "idle") finish({ kind: "turn-finished" });
		else if (facet.state === "error") finish({ kind: "turn-failed", message: facet.message ?? null });
	});
	const onAbort = (): void => {
		if (invocationId) service.stop(invocationId);
		finish({ kind: "stopped" });
	};
	request.signal.addEventListener("abort", onAbort, { once: true });
	try {
		const started = await service.start({
			sessionId: request.sessionId,
			cwd: request.cwd,
			prompt: request.task,
			agentId: request.agentId,
			delegation: { toolCallId: request.toolCallId },
			...(request.isolated ? { isolated: true } : {}),
		});
		invocationId ??= started.invocationId;
		// 开工作副本时还没有调用 id，那时的中止停不到它；start 返回后补停一次。
		if (request.signal.aborted) service.stop(started.invocationId);
		const end = await ended;
		return {
			invocationId: started.invocationId,
			end,
			...(started.workingCopy ? { workingCopy: started.workingCopy } : {}),
		};
	} finally {
		request.signal.removeEventListener("abort", onAbort);
		offEvents();
		offStatus();
	}
}
