import { cn } from "@vetta-org/ui";
import type { JSX } from "react";
import { SegmentedControl } from "../shared/SegmentedControl";

/** 会话总览各页签共用的内容列：标题、切换、筛选与列表左右对齐。 */
export const SESSION_OVERVIEW_COLUMN = "mx-auto w-full max-w-4xl px-8";

export type SessionOverviewTab = "active" | "completed";

export interface SessionOverviewTabsView {
	readonly items: readonly { readonly key: SessionOverviewTab; readonly label: string }[];
	readonly value: SessionOverviewTab;
	readonly onChange: (tab: SessionOverviewTab) => void;
}

/** 「进行中 / 已完成」切换：在标题下面、筛选上面。 */
export function SessionOverviewTabs({ tabs }: { readonly tabs: SessionOverviewTabsView }): JSX.Element {
	return (
		<div className={cn(SESSION_OVERVIEW_COLUMN, "shrink-0 pb-3")}>
			<SegmentedControl
				items={tabs.items.map(({ key, label }) => ({ key, label }))}
				value={tabs.value}
				onChange={tabs.onChange}
			/>
		</div>
	);
}

export function SessionOverviewLoading({ text }: { readonly text: string }): JSX.Element {
	return (
		<div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
			<span
				aria-hidden="true"
				className="icon-[solar--refresh-linear] size-5 animate-spin text-muted-foreground/60 motion-reduce:animate-none"
			/>
			<p className="text-[12px] text-muted-foreground/70">{text}</p>
		</div>
	);
}

export function SessionOverviewLoadingMore({ text }: { readonly text: string }): JSX.Element {
	return (
		<p role="status" className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground/60">
			<span aria-hidden="true" className="icon-[solar--refresh-linear] size-3 animate-spin motion-reduce:animate-none" />
			{text}
		</p>
	);
}

export function SessionOverviewEmpty({ title, hint }: { readonly title: string; readonly hint: string }): JSX.Element {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
			<span aria-hidden="true" className="icon-[solar--chat-round-line-linear] size-9 text-muted-foreground/40" />
			<p className="text-[14px] font-medium text-foreground">{title}</p>
			<p className="max-w-xs text-[12px] text-muted-foreground/60">{hint}</p>
		</div>
	);
}
