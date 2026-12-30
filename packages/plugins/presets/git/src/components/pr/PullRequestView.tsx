import { useTranslation } from "@vetta-org/plugin-sdk";
import {
	Button,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@vetta-org/ui";
import { useState } from "react";
import type { PullRequestInfo, PullRequestMergeMethod } from "../../git/pullRequest";
import { ConfirmDialog } from "../ConfirmDialog";
import { ChevronIcon } from "../icons";
import { LineCounts } from "../LineCounts";
import { PullRequestChecksSection } from "./PullRequestChecksSection";
import { PullRequestCommentsSection } from "./PullRequestCommentsSection";
import { PullRequestCreateView } from "./PullRequestCreateView";
import { usePullRequestModel } from "./usePullRequestModel";

export function PullRequestView({
	root,
	cwd,
	reloadToken,
}: {
	readonly root: string;
	readonly cwd: string | null;
	readonly reloadToken: number;
}): JSX.Element {
	const { t } = useTranslation();
	const model = usePullRequestModel({ root, cwd, reloadToken });
	const [pendingMerge, setPendingMerge] = useState<PullRequestMergeMethod | null>(null);
	const [showDescription, setShowDescription] = useState(false);

	if (model.loading && !model.snapshot) {
		return <div className="px-4 py-4 text-[12px] text-muted-foreground">{t("state.loading")}</div>;
	}

	if (model.error) {
		return (
			<div className="flex flex-col items-start gap-2 px-4 py-4">
				<div className="text-[12px] text-destructive">{model.error}</div>
				<Button type="button" variant="outline" size="xs" onClick={() => void model.reload()}>
					{t("noGit.recheck")}
				</Button>
			</div>
		);
	}

	const snap = model.snapshot;
	if (!snap || snap.kind === "detached") {
		return <div className="px-4 py-4 text-[12px] text-muted-foreground">{t("pr.detachedHint")}</div>;
	}
	if (snap.kind === "no-github") {
		return <div className="px-4 py-4 text-[12px] text-muted-foreground">{t("pr.noGitHubRemote")}</div>;
	}
	if (snap.kind === "no-pr") {
		return (
			<PullRequestCreateView
				repo={snap.repo}
				branch={snap.branch}
				baseBranches={snap.baseBranches}
				selectedBase={model.selectedBase || snap.defaultBase}
				onSelectBase={model.setSelectedBase}
				isOnDefaultBase={snap.isOnDefaultBase}
				aheadOfBase={model.aheadOfBase}
				ghAvailable={snap.ghAvailable}
				title={model.draftTitle}
				onTitleChange={model.setDraftTitle}
				body={model.draftBody}
				onBodyChange={model.setDraftBody}
				createAsDraft={model.createAsDraft}
				onCreateAsDraftChange={model.setCreateAsDraft}
				generating={model.generatingDraft}
				onGenerate={model.generateDraft}
				onStopGenerate={model.stopGeneratingDraft}
				creating={model.creatingPr}
				onSubmit={() => void model.submitCreatePr()}
				onOpenCompare={model.openCompareInBrowser}
			/>
		);
	}

	const { pr, ghAvailable } = snap;
	const canMutateOpenPr = ghAvailable && (pr.state === "open" || pr.state === "draft");

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
			{/* PR Header Card */}
			<div className="flex flex-col gap-2 rounded-xl border border-border/50 bg-card/40 px-3 py-2.5">
				<div className="flex min-w-0 items-center gap-2">
					<PrStateBadge state={pr.state} />
					<span className="font-mono text-[12px] text-muted-foreground">#{pr.number}</span>
					<span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">@{pr.author}</span>
					<LineCounts additions={pr.additions} deletions={pr.deletions} />
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						title={t("pr.openOnGitHub")}
						aria-label={t("pr.openOnGitHub")}
						onClick={() => model.openUrl(pr.url)}
					>
						<span aria-hidden className="icon-[solar--square-top-down-linear] size-3.5" />
					</Button>
				</div>

				<div className="break-words text-[13px] font-semibold leading-snug text-foreground">{pr.title}</div>

				<div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
					<span className="truncate rounded-md border border-border/50 bg-accent/40 px-1.5 py-0.5 font-mono text-foreground">
						{pr.baseRefName}
					</span>
					<span aria-hidden className="icon-[solar--arrow-left-linear] size-3 text-muted-foreground" />
					<span className="truncate rounded-md border border-border/50 bg-accent/40 px-1.5 py-0.5 font-mono text-foreground">
						{pr.headRefName}
					</span>
				</div>

				{pr.mergeable === "CONFLICTING" && (
					<div className="flex items-center gap-1.5 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
						<span aria-hidden className="icon-[solar--danger-triangle-linear] size-3.5 shrink-0" />
						<span>{t("pr.mergeConflicts")}</span>
					</div>
				)}

				{pr.body.trim().length > 0 && (
					<div>
						<button
							type="button"
							onClick={() => setShowDescription((v) => !v)}
							className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
						>
							<ChevronIcon
								className={`h-3 w-3 transition-transform ${showDescription ? "rotate-0" : "-rotate-90"}`}
							/>
							<span>{t("pr.descriptionToggle")}</span>
						</button>
						{showDescription && (
							<div className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/40 bg-background/50 px-2.5 py-2 text-[12px] leading-relaxed text-foreground">
								{pr.body}
							</div>
						)}
					</div>
				)}

				{canMutateOpenPr && (
					<div className="flex flex-wrap items-center gap-2 border-t border-border/40 pt-2">
						{pr.state === "draft" ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								disabled={model.mutatingState !== null}
								onClick={() => void model.markReady()}
							>
								{model.mutatingState === "ready" ? t("state.loading") : t("pr.markReady")}
							</Button>
						) : (
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										type="button"
										variant={model.brokenChecks.length > 0 ? "outline" : "default"}
										size="xs"
										disabled={model.mutatingState !== null || pr.mergeable === "CONFLICTING"}
										className="gap-1"
									>
										<span>{model.mutatingState === "merge" ? t("pr.merging") : t("pr.mergeAction")}</span>
										<ChevronIcon className="h-3 w-3" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start" className="min-w-[11rem]">
									<DropdownMenuItem onSelect={() => setPendingMerge("squash")}>
										{t("pr.mergeSquash")}
									</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => setPendingMerge("merge")}>
										{t("pr.mergeCommit")}
									</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => setPendingMerge("rebase")}>
										{t("pr.mergeRebase")}
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						)}
					</div>
				)}
			</div>

			{/* CI Checks */}
			<PullRequestChecksSection
				checks={snap.checks}
				expandedChecks={model.expandedChecks}
				checkDetails={model.checkDetails}
				fixingCheckKey={model.fixingCheckKey}
				onToggleExpand={model.toggleCheckExpanded}
				onRetryDetail={(check) => void model.ensureCheckDetail(check)}
				onFixAllBroken={() => void model.fixBrokenChecks()}
				onFixSingle={(check) => void model.fixBrokenChecks(check)}
				onOpenUrl={model.openUrl}
			/>

			{/* Review Comments */}
			<PullRequestCommentsSection
				comments={snap.comments}
				selectedIds={model.selectedCommentIds}
				sendingKey={model.sendingCommentKey}
				onToggleSelect={model.toggleCommentSelected}
				onSendComments={(items, key) => void model.sendCommentsToAgent(items, key)}
				onOpenUrl={model.openUrl}
			/>

			<ConfirmDialog
				open={pendingMerge !== null}
				title={t("pr.mergeConfirmTitle", { number: pr.number })}
				description={
					pendingMerge
						? t("pr.mergeConfirmDescription", {
								method:
									pendingMerge === "squash"
										? t("pr.mergeSquash")
										: pendingMerge === "rebase"
											? t("pr.mergeRebase")
											: t("pr.mergeCommit"),
								base: pr.baseRefName,
							})
						: undefined
				}
				confirmLabel={t("pr.mergeAction")}
				busy={model.mutatingState === "merge"}
				onCancel={() => setPendingMerge(null)}
				onConfirm={() => {
					const method = pendingMerge;
					if (!method) return;
					setPendingMerge(null);
					void model.mergePr(method);
				}}
			/>
		</div>
	);
}

function PrStateBadge({ state }: { readonly state: PullRequestInfo["state"] }): JSX.Element {
	const { t } = useTranslation();
	const style =
		state === "open"
			? "bg-emerald-500/15 text-emerald-400"
			: state === "merged"
				? "bg-primary/15 text-primary"
				: state === "closed"
					? "bg-destructive/15 text-destructive"
					: "bg-accent/60 text-muted-foreground";
	const label =
		state === "open"
			? t("pr.stateOpen")
			: state === "merged"
				? t("pr.stateMerged")
				: state === "closed"
					? t("pr.stateClosed")
					: t("pr.stateDraft");
	return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${style}`}>{label}</span>;
}
