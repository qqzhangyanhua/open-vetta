import { cn } from "@vetta-org/ui/utils";
import type { JSX } from "react";

export interface SessionFoldTriggerProps {
	/** 被收起内容的 id，供 aria-controls。 */
	contentId: string;
	/** 收起的会话条数。 */
	count: number;
	label: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** 缩进与圆角跟随所在列表：项目组的会话行比「对话」多一列图标。 */
	className?: string;
}

/** 会话列表底部收起一批会话的开关行，行高、字号与「展开更多」一致。 */
export function SessionFoldTrigger({
	contentId,
	count,
	label,
	open,
	onOpenChange,
	className,
}: SessionFoldTriggerProps): JSX.Element {
	return (
		<button
			type="button"
			aria-expanded={open}
			aria-controls={contentId}
			onClick={() => onOpenChange(!open)}
			className={cn(
				"flex w-full items-center gap-1 rounded-md px-2.5 py-[6px] text-left text-[12px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground",
				className,
			)}
		>
			<span
				aria-hidden="true"
				className={cn(
					open ? "icon-[solar--alt-arrow-down-linear]" : "icon-[solar--alt-arrow-right-linear]",
					"h-3.5 w-3.5 shrink-0",
				)}
			/>
			<span className="min-w-0 truncate">{label}</span>{" "}
			<span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/60">{count}</span>
		</button>
	);
}
