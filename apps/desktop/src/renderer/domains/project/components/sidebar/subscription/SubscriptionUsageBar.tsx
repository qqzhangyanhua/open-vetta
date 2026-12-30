import { Button } from "@shared/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@shared/components/ui/popover";
import { Switch } from "@shared/components/ui/switch";
import { cn } from "@shared/lib/utils";
import { openUrlInBrowserAtom } from "@shared/store/atoms";
import { useNavigate } from "@tanstack/react-router";
import { AgentBrandIcon } from "@vetta-org/theme-ui/shared";
import { useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SUBSCRIPTION_PROVIDERS, type SubscriptionWindow } from "@/shared/agent-accounts-ipc";
import { useSubscriptionUsage } from "./useSubscriptionUsage";

const brands = { grok: "grok", cursor: "cursor-agent", agy: "agy", codex: "codex", claude: "claude-code" };
type Row = ReturnType<typeof useSubscriptionUsage>["rows"][number];

function percent(window: SubscriptionWindow) {
	return `${Math.round(window.usedPercent)}%`;
}

function QuotaMeter({ quota, label }: { quota: SubscriptionWindow; label: string }) {
	return (
		<>
			<span
				role="meter"
				aria-label={label}
				aria-valuenow={Math.round(quota.usedPercent)}
				aria-valuemin={0}
				aria-valuemax={100}
				className="h-1.5 w-12 shrink-0 overflow-hidden rounded-full bg-muted-foreground/15"
			>
				<span
					className={cn(
						"block h-full rounded-full",
						quota.usedPercent >= 100 ? "bg-destructive" : "bg-foreground/50",
					)}
					style={{ width: `${quota.usedPercent}%` }}
				/>
			</span>
			<span className="w-10 shrink-0 text-right font-medium tabular-nums">{percent(quota)}</span>
		</>
	);
}

function UsageRow({ row, now }: { row: Row; now: number }) {
	const { t, i18n } = useTranslation("project");
	const [expanded, setExpanded] = useState(false);
	const { provider, result } = row;
	const name = t(`subscription.provider.${provider}`);
	const reading = result?.status === "ok" ? result : null;
	const primary = reading?.windows[0];

	function countdown(reset: number | null) {
		if (!reset) return null;
		if (reset <= now) return t("subscription.due");
		const mins = Math.ceil((reset - now) / 60000);
		const hours = Math.floor(mins / 60);
		const days = Math.floor(hours / 24);
		const time = days
			? t("subscription.days", { days, hours: hours % 24 })
			: hours
				? t("subscription.hours", { hours, minutes: mins % 60 })
				: t("subscription.minutes", { minutes: mins });
		return t("subscription.reset", { time });
	}

	const title = (quota: SubscriptionWindow) =>
		[quota.model, t(`subscription.period.${quota.period}`)].filter(Boolean).join(" · ");
	const formatTime = (ms: number) =>
		new Date(ms).toLocaleString(i18n.language, {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});
	return (
		<div>
			<Button
				variant="ghost"
				type="button"
				aria-expanded={expanded}
				onClick={() => setExpanded(!expanded)}
				className="flex h-auto w-full justify-start gap-2 px-2.5 py-2 text-[13px] text-foreground"
			>
				<span className="flex size-6 shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted/50">
					<AgentBrandIcon className="size-4" agentId={brands[provider]} />
				</span>
				<span className="min-w-0 flex-1 truncate text-left" title={name}>
					{name}
					{reading?.plan && <span className="font-normal text-muted-foreground"> · {reading.plan}</span>}
				</span>
				{primary ? (
					<>
						<span
							className="max-w-[45%] truncate text-[11px] font-normal text-muted-foreground"
							title={primary.resetsAt ? formatTime(primary.resetsAt) : undefined}
						>
							{[countdown(primary.resetsAt), title(primary)].filter(Boolean).join(" · ")}
						</span>
						<QuotaMeter quota={primary} label={`${name} ${title(primary)}`} />
					</>
				) : (
					<span className="max-w-[60%] whitespace-normal text-right text-[12px] text-muted-foreground">
						{result && result.status !== "ok"
							? t(`subscription.error.${result.status}`)
							: t("subscription.loading")}
					</span>
				)}
				<span
					aria-hidden
					className={cn(
						"icon-[solar--alt-arrow-right-linear] size-3.5 shrink-0 text-muted-foreground",
						expanded && "rotate-90",
					)}
				/>
			</Button>
			{expanded && (
				<div className="space-y-2 rounded-lg bg-muted/40 px-3 py-2 text-[12px]">
					<div className="break-words text-muted-foreground">
						{reading?.account ?? t(`subscription.source.${provider}`)}
					</div>
					{reading?.windows.map((quota, index) => (
						<div className="flex items-center gap-2" key={`${title(quota)}-${index}`}>
							<span className="min-w-0 flex-1">{title(quota)}</span>
							<span className="text-muted-foreground">{quota.resetsAt ? formatTime(quota.resetsAt) : null}</span>
							<QuotaMeter quota={quota} label={title(quota)} />
						</div>
					))}
					{reading && (
						<div className="text-[11px] text-muted-foreground">
							{t("subscription.updated", { time: formatTime(reading.updatedAt) })}
						</div>
					)}
				</div>
			)}
		</div>
	);
}

function ReadingHistory({ rows }: { rows: Row[] }) {
	const { t, i18n } = useTranslation("project");
	return (
		<details className="px-2.5 py-2 text-[12px]">
			<summary className="cursor-pointer">{t("subscription.history")}</summary>
			<p className="my-2 text-muted-foreground">{t("subscription.historyNote")}</p>
			{rows.map(
				({ provider, history }) =>
					history.length > 0 && (
						<div key={provider} className="mb-2">
							<div className="font-medium">{t(`subscription.provider.${provider}`)}</div>
							{history.map(({ updatedAt, windows }) => (
								<div key={updatedAt} className="flex justify-between gap-3 tabular-nums">
									<span className="text-muted-foreground">
										{new Date(updatedAt).toLocaleTimeString(i18n.language)}
									</span>
									<span className="text-right">
										{windows
											.map((quota) =>
												[quota.model, t(`subscription.period.${quota.period}`), percent(quota)]
													.filter(Boolean)
													.join(" "),
											)
											.join(" · ")}
									</span>
								</div>
							))}
						</div>
					),
			)}
		</details>
	);
}

export function SubscriptionUsageBar() {
	const { t } = useTranslation("project");
	const navigate = useNavigate();
	const openBrowser = useSetAtom(openUrlInBrowserAtom);
	const { rows, enabled, refresh, toggle, storageError, cwd } = useSubscriptionUsage();
	const [open, setOpen] = useState(false);
	const [editing, setEditing] = useState(false);
	const [now, setNow] = useState(Date.now);
	const configuring = editing || !enabled.length;
	const loading = rows.some((row) => row.loading);
	const title = t("subscription.title");
	const changeOpen = (next: boolean) => {
		setOpen(next);
		setEditing(false);
		setNow(Date.now());
	};
	useEffect(() => {
		if (!open) return;
		const timer = window.setInterval(() => setNow(Date.now()), 60000);
		return () => window.clearInterval(timer);
	}, [open]);

	function settings(tab: "agentAccounts" | "models") {
		changeOpen(false);
		void navigate({ to: "/settings/$tab", params: { tab } });
	}

	function signIn(url: string) {
		changeOpen(false);
		openBrowser(url);
	}

	const refreshButton = (
		<Button
			variant="ghost"
			size="icon-xs"
			aria-label={t("subscription.refresh")}
			title={t("subscription.refresh")}
			disabled={loading}
			onClick={refresh}
		>
			<span aria-hidden className={cn("icon-[solar--refresh-linear] size-3.5", loading && "animate-spin")} />
		</Button>
	);

	return (
		<Popover open={open} onOpenChange={changeOpen}>
			{/* 和工作空间、设置挤在同一行，只放额度本身；窗口类型放 tooltip，刷新放弹窗。 */}
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="xs"
					aria-label={title}
					title={title}
					className="h-auto min-h-6 min-w-0 shrink flex-wrap justify-end gap-x-2 gap-y-0.5 px-1.5 py-1 text-[11px] tabular-nums"
				>
					{rows.length ? (
						rows.map(({ provider, result }) => {
							const quota = result?.status === "ok" ? result.windows[0] : null;
							const name = t(`subscription.provider.${provider}`);
							return (
								<span
									key={provider}
									className="inline-flex items-center gap-1 text-foreground"
									title={quota ? `${name} · ${t(`subscription.period.${quota.period}`)}` : name}
								>
									<AgentBrandIcon agentId={brands[provider]} className="size-3.5" />
									<span className="sr-only">{name}</span>
									{quota ? percent(quota) : <span className="text-muted-foreground">—</span>}
								</span>
							);
						})
					) : (
						<span aria-hidden className="icon-[solar--chart-2-linear] size-3.5" />
					)}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				side="top"
				align="start"
				collisionPadding={8}
				aria-label={title}
				className="max-h-[var(--radix-popover-content-available-height)] w-[460px] max-w-[calc(100vw-16px)] gap-0 overflow-y-auto rounded-xl p-1.5"
			>
				<div className="flex items-center gap-2 border-b border-border/50 px-2.5 pb-1.5 pt-1">
					<span className="text-[13px] font-semibold">{title}</span>
					<span aria-hidden className="icon-[solar--laptop-linear] size-4 text-muted-foreground" />
					<span className="flex-1 text-[12px] text-muted-foreground">{t("subscription.device")}</span>
					{!configuring && refreshButton}
					{enabled.length > 0 && (
						<Button
							variant="ghost"
							size={configuring ? "xs" : "icon-xs"}
							aria-label={configuring ? t("subscription.done") : t("subscription.configure")}
							onClick={() => setEditing(!editing)}
						>
							{configuring ? (
								t("subscription.done")
							) : (
								<span aria-hidden className="icon-[solar--tuning-2-linear] size-4" />
							)}
						</Button>
					)}
				</div>
				{configuring ? (
					<div className="px-2.5 py-2">
						<p className="mb-1.5 text-[12px] text-muted-foreground">{t("subscription.choose")}</p>
						{SUBSCRIPTION_PROVIDERS.map((provider) => (
							<label key={provider} className="flex cursor-pointer items-center gap-2.5 py-2">
								<AgentBrandIcon className="size-4" agentId={brands[provider]} />
								<span className="min-w-0 flex-1 text-[13px]">
									{t(`subscription.provider.${provider}`)}
									<span className="block text-[11px] text-muted-foreground">
										{t(`subscription.source.${provider}`)}
									</span>
								</span>
								<Switch
									size="sm"
									aria-label={t(`subscription.provider.${provider}`)}
									checked={enabled.includes(provider)}
									onCheckedChange={(checked) => {
										setEditing(true);
										toggle(provider, checked);
									}}
								/>
							</label>
						))}
						{storageError && (
							<p role="alert" className="text-[12px] text-destructive">
								{t("subscription.storageError")}
							</p>
						)}
					</div>
				) : (
					<>
						<div aria-live="polite">
							{rows.map((row) => (
								<UsageRow key={row.provider} row={row} now={now} />
							))}
						</div>
						{rows.some((row) => row.history.length) && <ReadingHistory rows={rows} />}
					</>
				)}
				<div className="flex flex-wrap items-center gap-1 border-t border-border/50 pt-1.5">
					<Button variant="ghost" size="xs" onClick={() => settings("agentAccounts")}>
						{t("subscription.manage")}
						<span aria-hidden className="icon-[solar--alt-arrow-right-linear] size-3" />
					</Button>
					{enabled.includes("grok") && (
						<Button variant="ghost" size="xs" onClick={() => settings("models")}>
							{t("subscription.openModels")}
						</Button>
					)}
					{!cwd && (enabled.includes("cursor") || enabled.includes("claude")) && (
						<span className="px-2 text-[11px] text-muted-foreground">{t("subscription.openChat")}</span>
					)}
					{cwd && enabled.includes("cursor") && (
						<Button variant="ghost" size="xs" onClick={() => signIn("https://cursor.com/dashboard")}>
							{t("subscription.loginCursor")}
						</Button>
					)}
					{cwd && enabled.includes("claude") && (
						<Button variant="ghost" size="xs" onClick={() => signIn("https://claude.ai/settings/usage")}>
							{t("subscription.loginClaude")}
						</Button>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
}
