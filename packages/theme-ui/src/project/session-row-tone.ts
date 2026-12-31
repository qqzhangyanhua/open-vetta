import { cn } from "@vetta-org/ui/utils";

export interface SessionRowVisualToneInput {
	readonly active: boolean;
	readonly completed: boolean;
	readonly running: boolean;
	readonly waiting: boolean;
}

/**
 * 已完成/已归档历史会话的弱化判定：只要会话仍在运行或等待用户处理，
 * 无论处于哪个列表区域都不得去色降权。
 */
export function isMutedCompletedSession({
	completed,
	running,
	waiting,
}: Omit<SessionRowVisualToneInput, "active">): boolean {
	return completed && !running && !waiting;
}

/**
 * 行首 Agent 品牌图标的视觉权重：
 * - 进行中 / 正在对话中：保持全彩与高对比前景色，彩色与单色品牌图标都能一眼跳出；
 * - 已完成 / 已归档：统一去色并降透明，悬停或只读选中时适度提亮但仍保留去色语义。
 */
export function sessionAgentIconToneClass({ active, completed, running, waiting }: SessionRowVisualToneInput): string {
	const mutedCompleted = isMutedCompletedSession({ completed, running, waiting });
	if (mutedCompleted) {
		return cn(
			"text-foreground grayscale transition-opacity",
			active ? "opacity-75" : "opacity-45 group-hover/session-row:opacity-75",
		);
	}
	return "text-foreground";
}

/**
 * 会话行标题的文字权重：选中态加粗、进行中保持主前景、已完成退到次要前景并在悬停时回亮。
 */
export function sessionTitleToneClass({ active, completed, running, waiting }: SessionRowVisualToneInput): string {
	if (active) return "font-semibold text-foreground";
	if (isMutedCompletedSession({ completed, running, waiting })) {
		return "text-muted-foreground group-hover/session-row:text-foreground/90";
	}
	return "text-foreground";
}
