import { Button } from "@shared/components/ui/button";
import { cn } from "@shared/lib/utils";
import type { TFunction } from "i18next";
import { type JSX, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ExternalWorkingCopyFile } from "../../../../../shared/external-working-copy";
import { DiffPreview } from "../blocks/tool-views/EditDiffView";
import {
	type ExternalWorkingCopyClient,
	type ExternalWorkingCopyOutcome,
	type ExternalWorkingCopyReviewState,
	useExternalWorkingCopyReview,
} from "./working-copy-review";

const CHANGE_KEY = {
	added: "externalInvocation.workingCopy.change.added",
	modified: "externalInvocation.workingCopy.change.modified",
	deleted: "externalInvocation.workingCopy.change.deleted",
} as const;

const CHANGE_CLASS = {
	added: "text-emerald-400",
	modified: "text-amber-400",
	deleted: "text-destructive",
} as const;

const OMITTED_KEY = {
	binary: "externalInvocation.workingCopy.omitted.binary",
	"too-large": "externalInvocation.workingCopy.omitted.tooLarge",
} as const;

/** 带副本的调用卡片上的审阅区（ADR-0200）：副本相对开出时改了哪些文件，合入项目或丢弃。 */
export function ExternalWorkingCopyReview({
	client,
	invocationId,
	agentLabel,
	working,
	refreshKey,
}: {
	readonly client: ExternalWorkingCopyClient;
	readonly invocationId: string;
	readonly agentLabel: string;
	/** 代理报告正在干活：这时合入会带上做到一半的改动，先不让合入。 */
	readonly working: boolean;
	readonly refreshKey: string;
}): JSX.Element {
	const { t } = useTranslation("chat");
	const model = useExternalWorkingCopyReview(client, invocationId, refreshKey);
	const [confirmingDiscard, setConfirmingDiscard] = useState(false);
	const { review } = model;
	const files = review.state === "open" ? review.files : [];
	return (
		<section aria-label={t("externalInvocation.workingCopy.title")} className="mt-2 flex flex-col gap-1.5 text-[12px]">
			<div className="flex items-center gap-1.5 text-muted-foreground">
				<span className="icon-[solar--branching-paths-up-linear] size-3.5 shrink-0" />
				<span className="min-w-0 flex-1 truncate">{summaryText(review, t)}</span>
				{review.state === "open" || review.state === "failed" ? (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={t("externalInvocation.workingCopy.refresh")}
						onClick={model.reload}
					>
						<span className="icon-[solar--refresh-linear] size-3.5" />
					</Button>
				) : null}
			</div>
			{files.length > 0 ? (
				<ul className="m-0 flex list-none flex-col gap-1 p-0">
					{files.map((file) => (
						<WorkingCopyFileRow key={file.path} file={file} />
					))}
				</ul>
			) : null}
			{review.state === "open" ? (
				<div className="flex flex-wrap items-center gap-1.5">
					{files.length > 0 ? (
						<Button
							type="button"
							variant="secondary"
							size="xs"
							disabled={model.busy || working}
							title={working ? t("externalInvocation.workingCopy.landBlocked", { agent: agentLabel }) : undefined}
							onClick={() => void model.land()}
						>
							{t("externalInvocation.workingCopy.land")}
						</Button>
					) : null}
					{confirmingDiscard ? (
						<>
							<span className="text-muted-foreground">{t("externalInvocation.workingCopy.discardPrompt")}</span>
							<Button
								type="button"
								variant="destructive"
								size="xs"
								disabled={model.busy}
								onClick={() => {
									setConfirmingDiscard(false);
									void model.discard();
								}}
							>
								{t("externalInvocation.workingCopy.discardConfirm")}
							</Button>
							<Button type="button" variant="ghost" size="xs" onClick={() => setConfirmingDiscard(false)}>
								{t("externalInvocation.workingCopy.discardCancel")}
							</Button>
						</>
					) : (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={model.busy}
							onClick={() => setConfirmingDiscard(true)}
						>
							{t("externalInvocation.workingCopy.discard")}
						</Button>
					)}
				</div>
			) : null}
			{review.state === "discarded" ? (
				<div className="flex flex-wrap items-center gap-1.5">
					<Button
						type="button"
						variant="secondary"
						size="xs"
						disabled={model.busy}
						onClick={() => void model.restore()}
					>
						{t("externalInvocation.workingCopy.restore")}
					</Button>
				</div>
			) : null}
			{model.outcome ? (
				<p role="status" className="m-0 text-muted-foreground">
					{outcomeText(model.outcome, t)}
				</p>
			) : null}
		</section>
	);
}

function WorkingCopyFileRow({ file }: { readonly file: ExternalWorkingCopyFile }): JSX.Element {
	const { t } = useTranslation("chat");
	const [expanded, setExpanded] = useState(false);
	const badge = <span className={cn("shrink-0", CHANGE_CLASS[file.change])}>{t(CHANGE_KEY[file.change])}</span>;
	return (
		<li className="flex flex-col gap-1">
			{file.diff === null ? (
				<div className="flex min-w-0 items-center gap-1.5">
					{badge}
					<span className="min-w-0 truncate font-mono">{file.path}</span>
					{file.omitted ? <span className="text-muted-foreground">{t(OMITTED_KEY[file.omitted])}</span> : null}
				</div>
			) : (
				<button
					type="button"
					aria-expanded={expanded}
					className="flex min-w-0 items-center gap-1.5 rounded text-left transition-colors hover:bg-accent/50"
					onClick={() => setExpanded((current) => !current)}
				>
					{badge}
					<span className="min-w-0 truncate font-mono">{file.path}</span>
					<span
						className={cn(
							"icon-[solar--alt-arrow-down-linear] size-3 shrink-0 text-muted-foreground transition-transform",
							expanded && "rotate-180",
						)}
					/>
				</button>
			)}
			{expanded && file.diff !== null ? <DiffPreview diff={file.diff} blockMode={false} /> : null}
		</li>
	);
}

function summaryText(review: ExternalWorkingCopyReviewState, t: TFunction<"chat">): string {
	switch (review.state) {
		case "loading":
			return t("externalInvocation.workingCopy.loading");
		case "failed":
			return t("externalInvocation.workingCopy.loadFailed", { message: review.message });
		case "gone":
			return t("externalInvocation.workingCopy.gone");
		case "discarded":
			return t("externalInvocation.workingCopy.discarded");
		case "open":
			return review.files.length === 0
				? t("externalInvocation.workingCopy.empty")
				: t("externalInvocation.workingCopy.files", { count: review.files.length });
	}
}

function outcomeText(outcome: ExternalWorkingCopyOutcome, t: TFunction<"chat">): string {
	switch (outcome.status) {
		case "landed":
			return outcome.files.length === 0
				? t("externalInvocation.workingCopy.landedNothing")
				: t("externalInvocation.workingCopy.landed", { count: outcome.files.length });
		case "retry":
			return t("externalInvocation.workingCopy.retry", { files: outcome.files.join(", ") });
		case "conflicted":
			return t("externalInvocation.workingCopy.conflicted", { files: outcome.files.join(", ") });
		case "failed":
			return t("externalInvocation.workingCopy.actionFailed", { message: outcome.message });
	}
}
