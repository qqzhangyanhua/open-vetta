import { cn } from "@vetta-org/ui";
import { Button } from "@vetta-org/ui/button";
import type { JSX } from "react";
import { settingRowDividerClass } from "../settings/SettingChrome";
import { SegmentedControl } from "../shared/SegmentedControl";
import {
	SESSION_OVERVIEW_COLUMN as COLUMN,
	SessionOverviewEmpty,
	SessionOverviewLoading,
	SessionOverviewLoadingMore,
	SessionOverviewTabs,
	type SessionOverviewTabsView,
} from "./SessionOverviewChrome";
import type { SessionOverviewFilterView } from "./SessionOverviewPageView";

export interface CompletedSessionsPageViewLabels {
	readonly title: string;
	readonly subtitle: string;
	readonly resume: string;
	/** 「恢复」按钮的无障碍名：带上 Agent 和会话标题，一屏多个按钮才分得清。 */
	readonly resumeWith: (agent: string, title: string) => string;
	readonly showMore: string;
	readonly loading: string;
	readonly emptyTitle: string;
	readonly emptyHint: string;
}

export interface CompletedSessionRowView {
	readonly path: string;
	readonly title: string;
	/** 归属的 Agent。 */
	readonly agentLabel: string;
	/** 来源与最近活动时间；打不开时是原因。 */
	readonly detail: string;
	/** 打不开（无权限）的会话照常列出，但不可点。 */
	readonly disabled: boolean;
	/** 能交给归属的 Agent 接着做。 */
	readonly resumable: boolean;
}

export interface CompletedSessionsPageViewProps {
	readonly labels: CompletedSessionsPageViewLabels;
	readonly tabs: SessionOverviewTabsView;
	/** 按 Agent 筛选的选项；不到两个 Agent 时为空，不显示筛选。 */
	readonly filters: readonly SessionOverviewFilterView[];
	readonly activeFilter: string;
	readonly onFilterChange: (key: string) => void;
	readonly rows: readonly CompletedSessionRowView[];
	/** 当前筛选下还有没显示出来的会话。 */
	readonly hasMore: boolean;
	readonly onShowMore: () => void;
	/** 还有来源的会话在读取。 */
	readonly loading: boolean;
	readonly onOpenSession: (path: string) => void;
	readonly onResumeSession: (path: string) => void;
}

/**
 * 会话总览的「已完成」：跑完并看过的会话，最近活动的在前，可按 Agent 筛选。
 * 点一行只读查看、不启动会话，「恢复」交给它归属的 Agent 接着做。
 */
export function CompletedSessionsPageView({
	labels,
	tabs,
	filters,
	activeFilter,
	onFilterChange,
	rows,
	hasMore,
	onShowMore,
	loading,
	onOpenSession,
	onResumeSession,
}: CompletedSessionsPageViewProps): JSX.Element {
	return (
		<div className="flex h-full w-full flex-1 flex-col overflow-hidden">
			<div className="drag-region h-6 shrink-0" />
			<header className={cn(COLUMN, "shrink-0 pb-5")}>
				<h1 className="text-[26px] font-bold leading-tight tracking-tight text-foreground">{labels.title}</h1>
				<p className="mt-1 truncate text-[12px] text-muted-foreground/60">{labels.subtitle}</p>
			</header>
			<SessionOverviewTabs tabs={tabs} />
			{filters.length > 0 ? (
				<div className={cn(COLUMN, "shrink-0 overflow-x-auto pb-3")}>
					<SegmentedControl
						items={filters.map((filter) => ({ key: filter.key, label: filter.label, count: filter.count }))}
						value={activeFilter}
						onChange={onFilterChange}
					/>
				</div>
			) : null}
			<div className="min-h-0 flex-1 overflow-y-auto pb-8">
				<div className={cn(COLUMN, "flex min-h-full flex-col gap-3")}>
					{rows.length > 0 ? (
						<>
							<div className="flex flex-col overflow-hidden rounded-xl bg-accent/30">
								{rows.map((row) => (
									<CompletedRow
										key={row.path}
										row={row}
										labels={labels}
										onOpenSession={onOpenSession}
										onResumeSession={onResumeSession}
									/>
								))}
							</div>
							{hasMore ? (
								<Button type="button" variant="ghost" size="sm" className="self-center" onClick={onShowMore}>
									{labels.showMore}
								</Button>
							) : null}
							{loading ? <SessionOverviewLoadingMore text={labels.loading} /> : null}
						</>
					) : loading ? (
						<SessionOverviewLoading text={labels.loading} />
					) : (
						<SessionOverviewEmpty title={labels.emptyTitle} hint={labels.emptyHint} />
					)}
				</div>
			</div>
		</div>
	);
}

function CompletedRow({
	row,
	labels,
	onOpenSession,
	onResumeSession,
}: {
	readonly row: CompletedSessionRowView;
	readonly labels: CompletedSessionsPageViewLabels;
	readonly onOpenSession: (path: string) => void;
	readonly onResumeSession: (path: string) => void;
}): JSX.Element {
	return (
		<div
			className={cn(
				"group relative flex items-center gap-2 pr-2 transition-colors",
				row.disabled ? "opacity-60" : "hover:bg-accent/50",
				settingRowDividerClass,
			)}
		>
			<button
				type="button"
				disabled={row.disabled}
				onClick={() => onOpenSession(row.path)}
				className={cn(
					"flex min-w-0 flex-1 items-center gap-2.5 py-2.5 pl-3.5 text-left focus-visible:outline-1 focus-visible:outline-ring",
					row.disabled && "cursor-not-allowed",
				)}
			>
				<span aria-hidden="true" className="icon-[solar--chat-round-line-linear] size-3.5 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90 group-hover:text-foreground">
					{row.title}
				</span>
				<span className="max-w-[40%] shrink-0 truncate text-[11px] tabular-nums text-muted-foreground/50">
					{row.detail}
				</span>
			</button>
			<span className="max-w-32 shrink-0 truncate rounded-md bg-accent px-1.5 py-0.5 text-[11px] text-muted-foreground">
				{row.agentLabel}
			</span>
			{/* 恢复按钮占固定宽度，不能恢复的行也留着位置，Agent 标签才上下对齐。 */}
			<span className="flex w-20 shrink-0 justify-end">
				{row.resumable ? (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						aria-label={labels.resumeWith(row.agentLabel, row.title)}
						onClick={() => onResumeSession(row.path)}
					>
						<span aria-hidden="true" className="icon-[solar--play-linear] size-3" />
						{labels.resume}
					</Button>
				) : null}
			</span>
		</div>
	);
}
