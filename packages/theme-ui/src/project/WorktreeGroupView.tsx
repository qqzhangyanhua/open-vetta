import { cn } from "@vetta-org/ui/utils";
import { useId, type JSX, type ReactNode } from "react";
import { RunningPulseDot } from "../sidebar/RunningPulseDot";
import { WaitingPulseBadge } from "../sidebar/WaitingPulseBadge";

export interface WorktreeGroupViewProps {
	readonly label: string;
	readonly cwd: string;
	readonly count: number;
	readonly isMain: boolean;
	readonly expanded: boolean;
	readonly hasRunning?: boolean;
	readonly hasWaiting?: boolean;
	readonly onToggle: () => void;
	readonly children: ReactNode;
}

/**
 * 侧栏项目组内的 Worktree 子分组：
 * 缩进在项目行之下、会话行之上，折叠时保留运行/等待指示与会话计数。
 */
export function WorktreeGroupView({
	label,
	cwd,
	count,
	isMain,
	expanded,
	hasRunning = false,
	hasWaiting = false,
	onToggle,
	children,
}: WorktreeGroupViewProps): JSX.Element {
	const contentId = useId();

	return (
		<div data-worktree-group={cwd} data-worktree-main={isMain ? "true" : undefined} className="space-y-px">
			<button
				type="button"
				aria-expanded={expanded}
				aria-controls={contentId}
				title={cwd}
				onClick={onToggle}
				className="flex w-full items-center gap-1.5 rounded-md py-[5px] pl-[22px] pr-2.5 text-left text-[12px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
			>
				<span
					aria-hidden="true"
					className={cn(
						expanded ? "icon-[solar--alt-arrow-down-linear]" : "icon-[solar--alt-arrow-right-linear]",
						"h-3 w-3 shrink-0 opacity-70",
					)}
				/>
				<span
					aria-hidden="true"
					data-worktree-status={!expanded ? (hasWaiting ? "waiting" : hasRunning ? "running" : undefined) : undefined}
					className="relative flex shrink-0 items-center justify-center"
				>
					<span
						className={cn(
							isMain ? "icon-[solar--home-2-linear]" : "icon-[mdi--source-branch]",
							"h-3.5 w-3.5 shrink-0",
							isMain ? "text-foreground/75" : "text-muted-foreground/80",
						)}
					/>
					{!expanded && (hasWaiting ? <WaitingPulseBadge /> : hasRunning ? <RunningPulseDot /> : null)}
				</span>
				<span className={cn("min-w-0 flex-1 truncate", isMain && "font-medium text-foreground/85")}>
					{label}
				</span>
				<span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/60">{count}</span>
			</button>
			<div id={contentId} hidden={!expanded} className="space-y-px">
				{expanded ? children : null}
			</div>
		</div>
	);
}
