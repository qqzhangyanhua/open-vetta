import { detectPortsInOutput } from "@domains/activity-panel/services/detect-ports-in-output";
import type { LocalAdvertisedUrl } from "@preload/api-types/local-ports";
import type { PortForward } from "@preload/api-types/ssh";
import type { BackgroundTask, ContextUsageData } from "@shared/store/atoms";
import type { TodoItem } from "@shared/store/todo-atoms";
import { formatTokens } from "../../services/context-ring-details";

export interface WorkspaceStatusContextSummary {
	readonly percent: number;
	readonly percentLabel: string;
	readonly critical: boolean;
	readonly compacting: boolean;
	readonly tokensLabel: string | null;
	readonly windowLabel: string | null;
}

export interface WorkspaceStatusTodoSummary {
	readonly done: number;
	readonly total: number;
}

export interface WorkspaceStatusBarSummary {
	readonly portCount: number;
	readonly runningTaskCount: number;
	readonly todos: WorkspaceStatusTodoSummary | null;
	readonly context: WorkspaceStatusContextSummary | null;
	readonly hasAnySignal: boolean;
}

export interface BuildWorkspaceStatusBarInput {
	readonly surface: "conversation" | "external-terminal";
	readonly advertisedUrls: readonly LocalAdvertisedUrl[];
	readonly sshForwards: readonly PortForward[];
	readonly backgroundTasks: readonly BackgroundTask[];
	readonly activeSubagentCount: number;
	readonly todoItems: readonly TodoItem[];
	readonly contextUsage: ContextUsageData | null;
	readonly isCompacting: boolean;
}

function countActivePorts(
	advertisedUrls: readonly LocalAdvertisedUrl[],
	sshForwards: readonly PortForward[],
	backgroundTasks: readonly BackgroundTask[],
): number {
	const ports = new Set<number>();
	for (const url of advertisedUrls) {
		if (Number.isInteger(url.port) && url.port > 0) ports.add(url.port);
	}
	for (const forward of sshForwards) {
		if (forward.status === "active" && Number.isInteger(forward.remotePort) && forward.remotePort > 0) {
			ports.add(forward.remotePort);
		}
	}
	for (const task of backgroundTasks) {
		if (task.status !== "running") continue;
		for (const port of detectPortsInOutput(task.tail ?? "")) {
			ports.add(port);
		}
	}
	return ports.size;
}

function summarizeContext(
	surface: "conversation" | "external-terminal",
	usage: ContextUsageData | null,
	isCompacting: boolean,
): WorkspaceStatusContextSummary | null {
	if (surface !== "conversation") return null;
	if (isCompacting) {
		return {
			percent: usage?.percent ?? 0,
			percentLabel: "…",
			critical: false,
			compacting: true,
			tokensLabel: null,
			windowLabel: usage?.contextWindow ? formatTokens(usage.contextWindow) : null,
		};
	}
	if (!usage || !usage.contextWindow || usage.contextWindow <= 0) return null;
	const hasActualTokens = typeof usage.contextTokens === "number" && Number.isFinite(usage.contextTokens);
	if (!hasActualTokens && usage.percent === null) return null;

	const tokens = hasActualTokens
		? usage.contextTokens!
		: Math.round(((usage.percent ?? 0) * usage.contextWindow) / 100);
	const rawPercent = hasActualTokens ? (tokens / usage.contextWindow) * 100 : (usage.percent ?? 0);
	const clamped = Math.min(100, Math.max(0, rawPercent));
	const percentLabel = `${clamped < 10 ? clamped.toFixed(1) : Math.round(clamped)}%`;

	return {
		percent: clamped,
		percentLabel,
		critical: rawPercent > 90,
		compacting: false,
		tokensLabel: formatTokens(tokens),
		windowLabel: formatTokens(usage.contextWindow),
	};
}

/** 聚合当前工作区的实时状态信号（端口、后台任务、待办进度、上下文占比）。 */
export function buildWorkspaceStatusBarSummary(input: BuildWorkspaceStatusBarInput): WorkspaceStatusBarSummary {
	const portCount = countActivePorts(input.advertisedUrls, input.sshForwards, input.backgroundTasks);
	const runningBashCount = input.backgroundTasks.filter((task) => task.status === "running").length;
	const runningTaskCount = runningBashCount + Math.max(0, input.activeSubagentCount);

	const totalTodos = input.todoItems.length;
	const doneTodos = input.todoItems.filter((item) => item.status === "done").length;
	const todos = totalTodos > 0 ? { done: doneTodos, total: totalTodos } : null;

	const context = summarizeContext(input.surface, input.contextUsage, input.isCompacting);
	const hasAnySignal = portCount > 0 || runningTaskCount > 0 || todos !== null || context !== null;

	return {
		portCount,
		runningTaskCount,
		todos,
		context,
		hasAnySignal,
	};
}
