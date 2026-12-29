import { cn } from "@vetta-org/ui";
import type { JSX } from "react";
import { settingRowDividerClass } from "../settings/SettingChrome";
import { SegmentedControl } from "../shared/SegmentedControl";
import { SessionStatusIcon } from "../sidebar/SessionStatusIcon";

export type SessionOverviewRowStatus = "running" | "waiting" | "unread";

export interface SessionOverviewPageViewLabels {
	readonly title: string;
	readonly subtitle: string;
	readonly active: string;
	readonly running: string;
	readonly waiting: string;
	readonly loading: string;
	readonly loadingMore: (count: number) => string;
	readonly emptyTitle: string;
	readonly emptyHint: string;
}

export interface SessionOverviewCountsView {
	readonly active: number;
	readonly running: number;
	readonly waiting: number;
}

export interface SessionOverviewRowView {
	readonly path: string;
	readonly title: string;
	readonly status: SessionOverviewRowStatus;
	readonly statusLabel: string;
	/** 最近活动时间；打不开时是原因。 */
	readonly detail: string;
	/** 打不开（无权限）的会话照常列出，但不可点。 */
	readonly disabled: boolean;
}

export interface SessionOverviewGroupView {
	readonly key: string;
	readonly label: string;
	readonly rows: readonly SessionOverviewRowView[];
}

export interface SessionOverviewFilterView {
	readonly key: string;
	readonly label: string;
	readonly count: number;
}

export interface SessionOverviewPageViewProps {
	readonly labels: SessionOverviewPageViewLabels;
	readonly counts: SessionOverviewCountsView;
	/** 按来源筛选的选项；不到两个来源时为空，不显示筛选。 */
	readonly filters: readonly SessionOverviewFilterView[];
	readonly activeFilter: string;
	readonly onFilterChange: (key: string) => void;
	readonly groups: readonly SessionOverviewGroupView[];
	/** 进行中但详情还在读取的会话数。 */
	readonly pendingCount: number;
	readonly onOpenSession: (path: string) => void;
}

const COLUMN = "mx-auto w-full max-w-4xl px-8";

const STATUS_TONE: Readonly<Record<SessionOverviewRowStatus, string>> = {
	waiting: "text-amber-600 dark:text-amber-400",
	running: "text-emerald-600 dark:text-emerald-400",
	unread: "text-muted-foreground",
};

/**
 * 会话总览：顶部是激活 / 在干 / 等你处理的计数，下面按来源分组列出进行中的会话，
 * 点一行直接打开。
 */
export function SessionOverviewPageView({
	labels,
	counts,
	filters,
	activeFilter,
	onFilterChange,
	groups,
	pendingCount,
	onOpenSession,
}: SessionOverviewPageViewProps): JSX.Element {
	return (
		<div className="flex h-full w-full flex-1 flex-col overflow-hidden">
			<div className="drag-region h-6 shrink-0" />
			<header className={cn(COLUMN, "flex shrink-0 flex-wrap items-end justify-between gap-x-8 gap-y-4 pb-5")}>
				<div className="min-w-0">
					<h1 className="text-[26px] font-bold leading-tight tracking-tight text-foreground">{labels.title}</h1>
					<p className="mt-1 truncate text-[12px] text-muted-foreground/60">{labels.subtitle}</p>
				</div>
				<dl className="flex shrink-0 items-end gap-8">
					<Stat label={labels.active} value={counts.active} />
					<Stat label={labels.running} value={counts.running} tone={counts.running > 0 ? STATUS_TONE.running : undefined} />
					<Stat label={labels.waiting} value={counts.waiting} tone={counts.waiting > 0 ? STATUS_TONE.waiting : undefined} />
				</dl>
			</header>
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
				<div className={cn(COLUMN, "flex min-h-full flex-col gap-6")}>
					{groups.length > 0 ? (
						<>
							{groups.map((group) => (
								<SessionGroup key={group.key} group={group} onOpenSession={onOpenSession} />
							))}
							{pendingCount > 0 ? <LoadingMore text={labels.loadingMore(pendingCount)} /> : null}
						</>
					) : pendingCount > 0 ? (
						<Loading text={labels.loading} />
					) : (
						<Empty title={labels.emptyTitle} hint={labels.emptyHint} />
					)}
				</div>
			</div>
		</div>
	);
}

function Stat({ label, value, tone }: { readonly label: string; readonly value: number; readonly tone?: string }): JSX.Element {
	return (
		<div className="flex flex-col gap-1.5">
			<dt className="text-[12px] text-muted-foreground/70">{label}</dt>
			<dd className={cn("text-[20px] font-semibold leading-none tabular-nums text-foreground", tone)}>{value}</dd>
		</div>
	);
}

function SessionGroup({
	group,
	onOpenSession,
}: {
	readonly group: SessionOverviewGroupView;
	readonly onOpenSession: (path: string) => void;
}): JSX.Element {
	return (
		<section aria-label={group.label} className="flex flex-col gap-2">
			<h2 className="flex min-w-0 items-center gap-2 px-1 text-[12px] font-medium text-muted-foreground/80">
				<span className="truncate">{group.label}</span>
				<span className="shrink-0 tabular-nums text-muted-foreground/50">{group.rows.length}</span>
			</h2>
			<div className="flex flex-col overflow-hidden rounded-xl bg-accent/30">
				{group.rows.map((row) => (
					<button
						key={row.path}
						type="button"
						disabled={row.disabled}
						onClick={() => onOpenSession(row.path)}
						className={cn(
							"group relative flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors focus-visible:outline-1 focus-visible:outline-ring",
							row.disabled ? "cursor-not-allowed opacity-60" : "hover:bg-accent/50",
							settingRowDividerClass,
						)}
					>
						<RowStatusIcon status={row.status} />
						<span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90 group-hover:text-foreground">
							{row.title}
						</span>
						<span className={cn("shrink-0 text-[11px]", STATUS_TONE[row.status])}>{row.statusLabel}</span>
						<span className="max-w-[40%] shrink-0 truncate text-[11px] tabular-nums text-muted-foreground/50">
							{row.detail}
						</span>
					</button>
				))}
			</div>
		</section>
	);
}

function RowStatusIcon({ status }: { readonly status: SessionOverviewRowStatus }): JSX.Element {
	return (
		<span aria-hidden="true" className="relative flex size-4 shrink-0 items-center justify-center">
			{status === "unread" ? (
				// 跑完未看：会话图标右上角一颗强调色圆点，与 ⌘T 面板一致。
				<>
					<span className="icon-[solar--chat-round-line-linear] size-3.5 text-muted-foreground" />
					<span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary" />
				</>
			) : (
				<SessionStatusIcon active={false} running={status === "running"} waiting={status === "waiting"} scheduled={false} />
			)}
		</span>
	);
}

function Loading({ text }: { readonly text: string }): JSX.Element {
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

function LoadingMore({ text }: { readonly text: string }): JSX.Element {
	return (
		<p role="status" className="flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground/60">
			<span aria-hidden="true" className="icon-[solar--refresh-linear] size-3 animate-spin motion-reduce:animate-none" />
			{text}
		</p>
	);
}

function Empty({ title, hint }: { readonly title: string; readonly hint: string }): JSX.Element {
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
			<span aria-hidden="true" className="icon-[solar--chat-round-line-linear] size-9 text-muted-foreground/40" />
			<p className="text-[14px] font-medium text-foreground">{title}</p>
			<p className="max-w-xs text-[12px] text-muted-foreground/60">{hint}</p>
		</div>
	);
}
