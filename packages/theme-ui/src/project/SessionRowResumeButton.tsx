import { Button } from "@vetta-org/ui/button";
import type { JSX } from "react";

export interface SessionRowResumeButtonProps {
	/** 按钮上的字。 */
	label: string;
	/** 可访问名称与悬停提示：交给谁接着做哪条会话。 */
	description: string;
	onResume: () => void;
}

/**
 * 会话行尾的「恢复」，放在会话行的 children 里。与「更多」一样平时收成 0 宽，悬停整行或聚焦时出现；
 * 不用 display:none，键盘仍能聚焦到它。
 */
export function SessionRowResumeButton({ label, description, onResume }: SessionRowResumeButtonProps): JSX.Element {
	return (
		<span className="flex w-0 shrink-0 items-center overflow-hidden opacity-0 focus-within:w-auto focus-within:opacity-100 group-hover/session-row:w-auto group-hover/session-row:opacity-100">
			<Button type="button" variant="ghost" size="xs" aria-label={description} title={description} onClick={onResume}>
				<span aria-hidden="true" className="icon-[solar--play-linear] size-3" />
				{label}
			</Button>
		</span>
	);
}
