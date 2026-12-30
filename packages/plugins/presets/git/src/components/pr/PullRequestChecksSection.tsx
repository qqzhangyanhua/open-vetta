import { useTranslation } from "@vetta-org/plugin-sdk";
import { Button } from "@vetta-org/ui";
import { isBrokenPrCheck, type PrCheckItem } from "../../git/pullRequest";
import { CheckIcon, ChevronIcon } from "../icons";
import type { CheckDetailEntry } from "./usePullRequestModel";

export function PullRequestChecksSection({
	checks,
	expandedChecks,
	checkDetails,
	fixingCheckKey,
	onToggleExpand,
	onRetryDetail,
	onFixAllBroken,
	onFixSingle,
	onOpenUrl,
}: {
	readonly checks: readonly PrCheckItem[];
	readonly expandedChecks: ReadonlySet<string>;
	readonly checkDetails: Readonly<Record<string, CheckDetailEntry>>;
	readonly fixingCheckKey: string | null;
	readonly onToggleExpand: (check: PrCheckItem) => void;
	readonly onRetryDetail: (check: PrCheckItem) => void;
	readonly onFixAllBroken: () => void;
	readonly onFixSingle: (check: PrCheckItem) => void;
	readonly onOpenUrl: (url: string) => void;
}): JSX.Element {
	const { t } = useTranslation();
	const failCount = checks.filter((c) => c.bucket === "fail").length;
	const pendingCount = checks.filter((c) => c.bucket === "pending").length;
	const passCount = checks.filter((c) => c.bucket === "pass").length;

	return (
		<section className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<span className="text-[12px] font-medium text-foreground">{t("pr.checksHeading")}</span>
					{checks.length > 0 && (
						<span className="text-[11px] text-muted-foreground">
							{t("pr.checksSummary", { fail: failCount, pending: pendingCount, pass: passCount })}
						</span>
					)}
				</div>
				{failCount > 0 && (
					<Button
						type="button"
						size="xs"
						disabled={fixingCheckKey !== null}
						onClick={onFixAllBroken}
					>
						<span aria-hidden className="icon-[solar--plain-linear] size-3.5" />
						<span>
							{fixingCheckKey === "__all__"
								? t("review.sending")
								: t("pr.fixAllChecks", { count: failCount })}
						</span>
					</Button>
				)}
			</div>

			{checks.length === 0 ? (
				<div className="rounded-xl border border-border/40 bg-card/30 px-3 py-2.5 text-[12px] text-muted-foreground">
					{t("pr.noChecks")}
				</div>
			) : (
				<div className="flex flex-col overflow-hidden rounded-xl border border-border/50 bg-card/40">
					{checks.map((check, index) => {
						const expanded = expandedChecks.has(check.key);
						const detailEntry = checkDetails[check.key];
						const broken = isBrokenPrCheck(check);
						const statusLabel =
							check.bucket === "fail"
								? t("pr.checkFailed")
								: check.bucket === "pending"
									? t("pr.checkPending")
									: t("pr.checkPassed");

						return (
							<div
								key={check.key}
								className={index > 0 ? "border-t border-border/40" : undefined}
							>
								<div className="flex min-w-0 items-center gap-2 px-2.5 py-2">
									<button
										type="button"
										onClick={() => onToggleExpand(check)}
										aria-expanded={expanded}
										className="flex min-w-0 flex-1 items-center gap-2 text-left"
									>
										<CheckStatusDot bucket={check.bucket} />
										<span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
											{check.name}
										</span>
										<span className="shrink-0 text-[11px] text-muted-foreground">{statusLabel}</span>
										<ChevronIcon
											className={`h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform ${expanded ? "rotate-0" : "-rotate-90"}`}
										/>
									</button>

									{broken && (
										<Button
											type="button"
											variant="ghost"
											size="xs"
											disabled={fixingCheckKey !== null}
											onClick={() => onFixSingle(check)}
											title={t("pr.fixSingleCheck")}
										>
											{fixingCheckKey === check.key ? t("review.sending") : t("pr.sendToAgent")}
										</Button>
									)}

									{check.url && (
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											title={t("pr.openOnGitHub")}
											aria-label={t("pr.openOnGitHub")}
											onClick={() => onOpenUrl(check.url!)}
										>
											<span aria-hidden className="icon-[solar--square-top-down-linear] size-3.5" />
										</Button>
									)}
								</div>

								{expanded && (
									<CheckExpandedDetail
										check={check}
										entry={detailEntry}
										onRetry={() => onRetryDetail(check)}
									/>
								)}
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}

function CheckStatusDot({ bucket }: { readonly bucket: PrCheckItem["bucket"] }): JSX.Element {
	if (bucket === "pass") {
		return <CheckIcon className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
	}
	if (bucket === "fail") {
		return <span aria-hidden className="icon-[solar--close-circle-linear] size-3.5 shrink-0 text-destructive" />;
	}
	return <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full bg-amber-500/80" />;
}

function CheckExpandedDetail({
	check,
	entry,
	onRetry,
}: {
	readonly check: PrCheckItem;
	readonly entry: CheckDetailEntry | undefined;
	readonly onRetry: () => void;
}): JSX.Element {
	const { t } = useTranslation();
	if (entry?.loading && !entry.data) {
		return <div className="px-3 pb-2.5 text-[11px] text-muted-foreground">{t("pr.loadingCheckDetail")}</div>;
	}
	if (entry?.error) {
		return (
			<div className="flex items-center justify-between gap-2 px-3 pb-2.5 text-[11px] text-destructive">
				<span className="min-w-0 truncate">{entry.error}</span>
				<Button type="button" variant="outline" size="xs" onClick={onRetry}>
					{t("noGit.recheck")}
				</Button>
			</div>
		);
	}

	const title = entry?.data?.title ?? check.title;
	const summary = entry?.data?.summary ?? check.summary;
	const annotations = entry?.data?.annotations ?? [];
	const logTail = entry?.data?.logTail ?? null;
	const hasAnyDetail = Boolean(title || summary || annotations.length > 0 || logTail);

	return (
		<div className="flex flex-col gap-2 border-t border-border/30 bg-background/40 px-3 py-2.5">
			{title && <div className="text-[12px] font-medium text-foreground">{title}</div>}
			{summary && (
				<div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
					{summary}
				</div>
			)}
			{annotations.length > 0 && (
				<div className="flex flex-col gap-1.5">
					{annotations.slice(0, 10).map((ann, idx) => (
						<div
							key={`${ann.path ?? "ann"}:${ann.startLine ?? idx}:${idx}`}
							className="rounded-lg border border-border/40 bg-card/50 px-2.5 py-1.5 text-[11px]"
						>
							{ann.path && (
								<div className="truncate font-mono text-muted-foreground">
									{ann.path}
									{ann.startLine !== null ? `:${ann.startLine}` : ""}
								</div>
							)}
							<div className="mt-0.5 break-words text-foreground">{ann.message}</div>
						</div>
					))}
				</div>
			)}
			{logTail && (
				<pre className="m-0 max-h-52 overflow-auto whitespace-pre-wrap rounded-lg border border-border/40 bg-background/70 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
					{logTail}
				</pre>
			)}
			{!hasAnyDetail && <div className="text-[11px] text-muted-foreground">{t("pr.noCheckOutput")}</div>}
		</div>
	);
}
