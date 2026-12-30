import { Button } from "@shared/components/ui/button";
import { cn } from "@shared/lib/utils";
import type { PortScanState } from "@vetta-org/theme-ui/activity";
import { type JSX, type ReactNode, useState } from "react";

export interface LocalPortRowViewItem {
	readonly port: number;
	readonly openUrl: string;
	readonly displayAddress: string;
	readonly processName?: string;
	readonly command?: string;
	readonly pid?: number;
	readonly startedLabel?: string;
	readonly startedTitle?: string;
	readonly publicBind: boolean;
	readonly inWorkspace: boolean;
	readonly fromOutput: boolean;
	readonly sourceBadge?: string;
	readonly sensitive: boolean;
	readonly ephemeral: boolean;
	readonly killable: boolean;
	readonly needsForceKill: boolean;
}

export interface LocalPortsTabPanelViewLabels {
	readonly heading: string;
	readonly workspaceStat: (count: number) => string;
	readonly otherStat: (count: number) => string;
	readonly sectionWorkspace: string;
	readonly empty: string;
	readonly emptyHint: string;
	readonly preview: string;
	readonly openExternal: string;
	readonly copyAddress: string;
	readonly copied: string;
	readonly refresh: string;
	readonly scanUnsupported: string;
	readonly scanFailed: string;
	readonly publicBind: string;
	readonly terminate: string;
	readonly forceTerminate: string;
	readonly terminateConfirm: (name: string) => string;
	readonly cancel: string;
	readonly otherLocalToggle: (count: number) => string;
	readonly otherLocalHint: string;
	readonly ephemeralToggle: (count: number) => string;
	readonly sensitiveToggle: (count: number) => string;
	readonly sensitiveHint: string;
}

export interface LocalPortsTabPanelViewProps {
	readonly rows: readonly LocalPortRowViewItem[];
	readonly scanState: PortScanState;
	readonly scanError?: string;
	readonly errorMessage?: string;
	readonly copiedPort?: number;
	readonly terminatingPort?: number;
	readonly labels: LocalPortsTabPanelViewLabels;
	readonly onPreview: (url: string) => void;
	readonly onOpenExternal: (url: string) => void;
	readonly onCopyAddress: (port: number, url: string) => void;
	readonly onTerminate: (port: number) => void;
	readonly onRefresh: () => void;
}

function ActionIconButton({
	icon,
	title,
	onClick,
	tone = "default",
}: {
	readonly icon: string;
	readonly title: string;
	readonly onClick: () => void;
	readonly tone?: "default" | "danger";
}): JSX.Element {
	return (
		<Button
			variant="ghost"
			size="icon-xs"
			title={title}
			aria-label={title}
			onClick={onClick}
			className={cn(
				"shrink-0 text-muted-foreground",
				tone === "danger" ? "hover:bg-destructive/10 hover:text-destructive" : "hover:text-foreground",
			)}
		>
			<span aria-hidden className={`${icon} h-3.5 w-3.5`} />
		</Button>
	);
}

function FoldedGroup({
	icon,
	label,
	title,
	open,
	onToggle,
	children,
}: {
	readonly icon: string;
	readonly label: string;
	readonly title?: string;
	readonly open: boolean;
	readonly onToggle: () => void;
	readonly children: ReactNode;
}): JSX.Element {
	return (
		<div>
			<button
				type="button"
				aria-expanded={open}
				title={title}
				onClick={onToggle}
				className="flex h-9 w-full items-center gap-2 rounded-xl px-3 text-[12px] text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
			>
				<span aria-hidden className={cn(icon, "h-4 w-4 shrink-0 text-muted-foreground/50")} />
				<span className="min-w-0 flex-1 truncate text-left">{label}</span>
				<span
					aria-hidden
					className={cn(
						"icon-[solar--alt-arrow-down-linear] h-3.5 w-3.5 shrink-0 transition-transform",
						!open && "-rotate-90",
					)}
				/>
			</button>
			{open ? <ul className="mt-1 space-y-1">{children}</ul> : null}
		</div>
	);
}

function LocalPortRow({
	row,
	labels,
	copied,
	confirming,
	terminating,
	onPreview,
	onOpenExternal,
	onCopyAddress,
	onRequestTerminate,
	onConfirmTerminate,
	onCancelTerminate,
}: {
	readonly row: LocalPortRowViewItem;
	readonly labels: LocalPortsTabPanelViewLabels;
	readonly copied: boolean;
	readonly confirming: boolean;
	readonly terminating: boolean;
	readonly onPreview: () => void;
	readonly onOpenExternal: () => void;
	readonly onCopyAddress: () => void;
	readonly onRequestTerminate: () => void;
	readonly onConfirmTerminate: () => void;
	readonly onCancelTerminate: () => void;
}): JSX.Element {
	const idle = !confirming && !terminating;
	const name = row.processName ?? String(row.port);

	return (
		<li
			className={cn(
				"group relative rounded-xl px-3 py-2.5 transition-colors hover:bg-accent focus-within:bg-accent",
				row.inWorkspace && "ring-1 ring-primary/30 ring-inset bg-card/40",
				confirming && "bg-destructive/5 hover:bg-destructive/10",
				row.sensitive && "opacity-60 hover:opacity-100",
			)}
		>
			<div className="flex min-w-0 items-center gap-2">
				<span className="flex min-w-0 flex-1 items-center gap-1.5">
					<span
						className={cn(
							"inline-flex h-5 shrink-0 items-center rounded-md px-1.5 font-mono font-semibold text-[11px] tabular-nums",
							row.inWorkspace ? "bg-primary text-primary-foreground" : "bg-accent text-foreground",
						)}
					>
						{row.port}
					</span>
					<span
						className={cn(
							"truncate text-[13px]",
							row.processName ? "font-medium text-foreground" : "text-muted-foreground/60",
						)}
						title={row.pid === undefined ? undefined : `PID ${row.pid}`}
					>
						{row.processName ?? "—"}
					</span>
					{row.sourceBadge ? (
						<span className="shrink-0 rounded-full bg-primary/10 px-1.5 text-[10px] text-primary leading-4">
							{row.sourceBadge}
						</span>
					) : null}
					{row.publicBind ? (
						<span
							aria-label={labels.publicBind}
							title={labels.publicBind}
							className="icon-[solar--global-linear] h-3 w-3 shrink-0 text-muted-foreground/50"
						/>
					) : null}
				</span>

				<span className="relative flex shrink-0 items-center">
					{row.startedLabel ? (
						<span
							title={row.startedTitle}
							className={cn(
								"text-[11px] text-muted-foreground/60 tabular-nums transition-opacity",
								idle && "group-focus-within:opacity-0 group-hover:opacity-0",
							)}
						>
							{row.startedLabel}
						</span>
					) : null}
					{idle ? (
						<span className="pointer-events-none absolute inset-y-[-4px] right-0 flex items-center gap-0.5 bg-gradient-to-l from-70% from-accent to-transparent pl-8 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
							<ActionIconButton
								icon="icon-[solar--square-top-down-linear]"
								title={labels.openExternal}
								onClick={onOpenExternal}
							/>
							<ActionIconButton icon="icon-[solar--copy-linear]" title={labels.copyAddress} onClick={onCopyAddress} />
							{row.killable ? (
								<ActionIconButton
									icon="icon-[solar--stop-circle-linear]"
									title={row.needsForceKill ? labels.forceTerminate : labels.terminate}
									tone="danger"
									onClick={onRequestTerminate}
								/>
							) : null}
						</span>
					) : null}
				</span>

				<button
					type="button"
					aria-label={labels.preview}
					title={`${labels.preview} ${row.openUrl}`}
					onClick={onPreview}
					className="inline-flex h-5 max-w-[11rem] shrink-0 items-center gap-1.5 rounded-full bg-primary/10 px-2 font-mono text-[11px] text-primary transition-colors hover:bg-primary/15"
				>
					<span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
					<span className="truncate">{copied ? labels.copied : row.displayAddress}</span>
				</button>
			</div>

			{confirming || terminating ? (
				<div className="mt-1.5 flex min-w-0 items-center gap-1.5">
					<span className="min-w-0 flex-1 truncate text-[11px] text-destructive">
						{labels.terminateConfirm(row.pid === undefined ? name : `${name} (PID ${row.pid})`)}
					</span>
					<Button
						type="button"
						size="xs"
						variant="ghost"
						disabled={terminating}
						onClick={onConfirmTerminate}
						className="h-6 bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive"
					>
						{terminating ? <span aria-hidden className="icon-[solar--refresh-linear] h-3 w-3 animate-spin" /> : null}
						{row.needsForceKill ? labels.forceTerminate : labels.terminate}
					</Button>
					<Button type="button" size="xs" variant="ghost" disabled={terminating} onClick={onCancelTerminate} className="h-6">
						{labels.cancel}
					</Button>
				</div>
			) : row.command ? (
				<p className="mt-1 truncate font-mono text-[11px] text-muted-foreground/60" title={row.command}>
					{row.command}
				</p>
			) : null}
		</li>
	);
}

/**
 * 活动面板「本机服务」纯展示视图：
 * 置顶当前项目/Worktree 归属端口与终端嗅探到的预览地址，点地址胶囊直接在内置浏览器打开；
 * 本机其他目录的服务、临时端口与系统端口各自折叠，不干扰当前项目视线。
 */
export function LocalPortsTabPanelView({
	rows,
	scanState,
	scanError,
	errorMessage,
	copiedPort,
	terminatingPort,
	labels,
	onPreview,
	onOpenExternal,
	onCopyAddress,
	onTerminate,
	onRefresh,
}: LocalPortsTabPanelViewProps): JSX.Element {
	const [otherOpen, setOtherOpen] = useState(false);
	const [ephemeralOpen, setEphemeralOpen] = useState(false);
	const [sensitiveOpen, setSensitiveOpen] = useState(false);
	const [confirmingPort, setConfirmingPort] = useState<number | undefined>(undefined);

	const workspaceRows: LocalPortRowViewItem[] = [];
	const otherRows: LocalPortRowViewItem[] = [];
	const ephemeralRows: LocalPortRowViewItem[] = [];
	const sensitiveRows: LocalPortRowViewItem[] = [];

	for (const row of rows) {
		if (row.inWorkspace) workspaceRows.push(row);
		else if (row.sensitive) sensitiveRows.push(row);
		else if (row.ephemeral) ephemeralRows.push(row);
		else otherRows.push(row);
	}

	const renderRow = (row: LocalPortRowViewItem): JSX.Element => (
		<LocalPortRow
			key={row.port}
			row={row}
			labels={labels}
			copied={copiedPort === row.port}
			confirming={confirmingPort === row.port}
			terminating={terminatingPort === row.port}
			onPreview={() => onPreview(row.openUrl)}
			onOpenExternal={() => onOpenExternal(row.openUrl)}
			onCopyAddress={() => onCopyAddress(row.port, row.openUrl)}
			onRequestTerminate={() => setConfirmingPort(row.port)}
			onConfirmTerminate={() => {
				setConfirmingPort(undefined);
				onTerminate(row.port);
			}}
			onCancelTerminate={() => setConfirmingPort(undefined)}
		/>
	);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<header className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-3">
				<div className="min-w-0 flex-1 space-y-1">
					<h3 className="font-semibold text-[14px] text-foreground tracking-tight">{labels.heading}</h3>
					{rows.length > 0 ? (
						<div className="flex items-center gap-3">
							<span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
								<span aria-hidden className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
								{labels.workspaceStat(workspaceRows.length)}
							</span>
							{otherRows.length > 0 ? (
								<span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
									<span aria-hidden className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
									{labels.otherStat(otherRows.length)}
								</span>
							) : null}
						</div>
					) : null}
				</div>
				<div className="flex shrink-0 items-center gap-1 pt-0.5">
					<ActionIconButton
						icon={cn("icon-[solar--refresh-linear]", scanState === "loading" && "animate-spin")}
						title={labels.refresh}
						onClick={onRefresh}
					/>
				</div>
			</header>

			<div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-2.5 pb-6">
				{errorMessage ? (
					<p className="mx-0.5 flex gap-2 rounded-xl bg-destructive/10 px-3.5 py-2.5 text-[12px] text-destructive leading-relaxed">
						<span aria-hidden className="icon-[solar--danger-circle-linear] mt-0.5 h-3.5 w-3.5 shrink-0" />
						{errorMessage}
					</p>
				) : null}

				{rows.length === 0 && scanState === "loading" ? (
					<ul aria-hidden className="space-y-1 px-2">
						{[0, 1].map((index) => (
							<li key={index} className="flex items-start gap-2 py-2">
								<span className="h-4 w-10 shrink-0 animate-pulse rounded bg-muted" />
								<span className="flex flex-1 flex-col gap-1.5">
									<span className="h-3.5 w-24 animate-pulse rounded bg-muted" />
									<span className="h-2.5 w-40 animate-pulse rounded bg-muted/70" />
								</span>
							</li>
						))}
					</ul>
				) : null}

				{workspaceRows.length > 0 ? (
					<section>
						<div className="flex items-center gap-1.5 px-3 pb-1.5">
							<h4 className="font-medium text-[11px] text-muted-foreground/70 tracking-wide">
								{labels.sectionWorkspace}
							</h4>
							<span className="text-[11px] text-muted-foreground/50 tabular-nums">{workspaceRows.length}</span>
						</div>
						<ul className="space-y-1.5">{workspaceRows.map(renderRow)}</ul>
					</section>
				) : scanState !== "loading" ? (
					<div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
						<span aria-hidden className="icon-[solar--server-square-linear] h-7 w-7 text-muted-foreground/40" />
						<span className="text-[13px] text-foreground/80">{labels.empty}</span>
						<span className="max-w-[20rem] text-[11px] text-muted-foreground/60 leading-relaxed">
							{labels.emptyHint}
						</span>
					</div>
				) : null}

				{otherRows.length + ephemeralRows.length + sensitiveRows.length > 0 ? (
					<div className="space-y-1">
						{otherRows.length > 0 ? (
							<FoldedGroup
								icon="icon-[solar--server-minimalistic-linear]"
								label={labels.otherLocalToggle(otherRows.length)}
								title={labels.otherLocalHint}
								open={otherOpen}
								onToggle={() => setOtherOpen((open) => !open)}
							>
								{otherRows.map(renderRow)}
							</FoldedGroup>
						) : null}
						{ephemeralRows.length > 0 ? (
							<FoldedGroup
								icon="icon-[solar--hourglass-line-linear]"
								label={labels.ephemeralToggle(ephemeralRows.length)}
								open={ephemeralOpen}
								onToggle={() => setEphemeralOpen((open) => !open)}
							>
								{ephemeralRows.map(renderRow)}
							</FoldedGroup>
						) : null}
						{sensitiveRows.length > 0 ? (
							<FoldedGroup
								icon="icon-[solar--shield-keyhole-linear]"
								label={labels.sensitiveToggle(sensitiveRows.length)}
								title={labels.sensitiveHint}
								open={sensitiveOpen}
								onToggle={() => setSensitiveOpen((open) => !open)}
							>
								{sensitiveRows.map(renderRow)}
							</FoldedGroup>
						) : null}
					</div>
				) : null}

				{scanState === "unsupported" ? (
					<p className="px-3 text-[11px] text-muted-foreground/60 leading-relaxed">{labels.scanUnsupported}</p>
				) : null}
				{scanState === "failed" ? (
					<p className="px-3 text-[11px] text-muted-foreground/60 leading-relaxed">
						{labels.scanFailed}
						{scanError ? `：${scanError}` : ""}
					</p>
				) : null}
			</div>
		</div>
	);
}
