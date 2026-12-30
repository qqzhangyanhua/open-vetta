import type { JSX } from "react";
import { Button } from "@vetta-org/ui";

export interface KnowledgeLoadErrorViewProps {
	readonly message: string;
	readonly retryLabel: string;
	readonly onRetry: () => void;
}

/** 目录读取失败：一行错误加重试，占住内容区，不再一直停在骨架。 */
export function KnowledgeLoadErrorView({ message, retryLabel, onRetry }: KnowledgeLoadErrorViewProps): JSX.Element {
	return (
		<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-8 py-10 text-center">
			<span aria-hidden className="icon-[solar--folder-error-linear] h-7 w-7 text-muted-foreground/40" />
			<p role="alert" className="text-[13px] text-destructive">
				{message}
			</p>
			<Button variant="outline" onClick={onRetry}>
				{retryLabel}
			</Button>
		</div>
	);
}
