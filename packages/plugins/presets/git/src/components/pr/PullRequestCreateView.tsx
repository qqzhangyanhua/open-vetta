import { useTranslation } from "@vetta-org/plugin-sdk";
import {
	Button,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	Input,
	Switch,
	TEXTAREA_FILL_CLASS,
} from "@vetta-org/ui";
import { useState } from "react";
import type { GitHubRepoIdentity } from "../../git/pullRequest";
import { ConfirmDialog } from "../ConfirmDialog";
import { BranchIcon, ChevronIcon, SparkleIcon } from "../icons";

export function PullRequestCreateView({
	repo,
	branch,
	baseBranches,
	selectedBase,
	onSelectBase,
	isOnDefaultBase,
	aheadOfBase,
	ghAvailable,
	title,
	onTitleChange,
	body,
	onBodyChange,
	createAsDraft,
	onCreateAsDraftChange,
	generating,
	onGenerate,
	onStopGenerate,
	creating,
	onSubmit,
	onOpenCompare,
}: {
	readonly repo: GitHubRepoIdentity;
	readonly branch: string;
	readonly baseBranches: readonly string[];
	readonly selectedBase: string;
	readonly onSelectBase: (base: string) => void;
	readonly isOnDefaultBase: boolean;
	readonly aheadOfBase: number;
	readonly ghAvailable: boolean;
	readonly title: string;
	readonly onTitleChange: (title: string) => void;
	readonly body: string;
	readonly onBodyChange: (body: string) => void;
	readonly createAsDraft: boolean;
	readonly onCreateAsDraftChange: (draft: boolean) => void;
	readonly generating: boolean;
	readonly onGenerate: () => void;
	readonly onStopGenerate: () => void;
	readonly creating: boolean;
	readonly onSubmit: () => void;
	readonly onOpenCompare: () => void;
}): JSX.Element {
	const { t } = useTranslation();
	const [askOverwrite, setAskOverwrite] = useState(false);

	if (isOnDefaultBase) {
		return (
			<div className="flex flex-1 flex-col items-start gap-2 px-4 py-5">
				<div className="text-[13px] font-medium text-foreground">{t("pr.onDefaultBaseTitle", { branch })}</div>
				<p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
					{t("pr.onDefaultBaseHint", { repo: `${repo.owner}/${repo.repo}` })}
				</p>
			</div>
		);
	}

	const hasExistingDraft = title.trim().length > 0 || body.trim().length > 0;
	const handleRequestGenerate = (): void => {
		if (generating) {
			onStopGenerate();
			return;
		}
		if (hasExistingDraft) setAskOverwrite(true);
		else onGenerate();
	};

	const canSubmitInApp = ghAvailable && !creating && !generating && title.trim().length > 0;

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
			<div className="flex flex-col gap-1.5 rounded-xl border border-border/50 bg-card/40 px-3 py-2.5">
				<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
					<span className="truncate font-medium text-foreground/90">
						{repo.owner}/{repo.repo}
					</span>
					<span>
						{aheadOfBase > 0 ? t("pr.aheadOfBase", { count: aheadOfBase }) : t("pr.noCommitsAhead")}
					</span>
				</div>
				<div className="flex flex-wrap items-center gap-1.5 text-[12px]">
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button variant="outline" size="xs" className="max-w-[10rem] gap-1 font-mono text-[11px]">
								<BranchIcon className="h-3 w-3 shrink-0 text-muted-foreground" />
								<span className="truncate">{selectedBase}</span>
								<ChevronIcon className="h-3 w-3 shrink-0 text-muted-foreground/70" />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" className="max-h-60 min-w-[10rem] overflow-y-auto">
							{baseBranches
								.filter((candidate) => candidate !== branch)
								.map((candidate) => (
									<DropdownMenuItem key={candidate} onSelect={() => onSelectBase(candidate)}>
										<span className="truncate font-mono text-[12px]">{candidate}</span>
									</DropdownMenuItem>
								))}
						</DropdownMenuContent>
					</DropdownMenu>
					<span aria-hidden className="icon-[solar--arrow-left-linear] size-3.5 text-muted-foreground" />
					<span className="truncate rounded-md border border-border/50 bg-accent/40 px-2 py-0.5 font-mono text-[11px] text-foreground">
						{branch}
					</span>
				</div>
			</div>

			<div className="flex flex-col gap-2">
				<div className="flex items-center justify-between gap-2">
					<span className="text-[12px] font-medium text-foreground">{t("pr.createHeading")}</span>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						disabled={creating}
						onClick={handleRequestGenerate}
						className={generating ? "git-ai-accent" : undefined}
					>
						<SparkleIcon className={`size-3.5 ${generating ? "animate-pulse" : ""}`} />
						<span>{generating ? t("ai.stop") : t("pr.aiDraft")}</span>
					</Button>
				</div>

				<Input
					value={title}
					readOnly={generating || creating}
					onChange={(event) => onTitleChange(event.target.value)}
					aria-label={t("pr.titleLabel")}
					placeholder={t("pr.titlePlaceholder")}
					className="text-[12.5px]"
				/>

				<textarea
					value={body}
					readOnly={generating || creating}
					onChange={(event) => onBodyChange(event.target.value)}
					aria-label={t("pr.bodyLabel")}
					placeholder={t("pr.bodyPlaceholder")}
					rows={7}
					className={`${TEXTAREA_FILL_CLASS} min-h-[140px] w-full resize-y px-2.5 py-2 text-[12.5px] leading-relaxed`}
				/>
			</div>

			{ghAvailable ? (
				<div className="flex items-center justify-between rounded-lg border border-border/40 bg-card/30 px-2.5 py-2">
					<span className="text-[12px] text-foreground">{t("pr.createAsDraft")}</span>
					<Switch
						checked={createAsDraft}
						disabled={creating}
						onCheckedChange={onCreateAsDraftChange}
						aria-label={t("pr.createAsDraft")}
					/>
				</div>
			) : (
				<p className="m-0 rounded-lg border border-border/40 bg-card/30 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
					{t("pr.ghUnavailableCreateHint")}
				</p>
			)}

			<div className="flex flex-col gap-2">
				{ghAvailable ? (
					<>
						<Button type="button" disabled={!canSubmitInApp} onClick={onSubmit} className="w-full text-[12.5px]">
							{creating
								? t("pr.creating")
								: createAsDraft
									? t("pr.submitDraft")
									: t("pr.submitCreate")}
						</Button>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={creating}
							onClick={onOpenCompare}
							className="w-full text-[12px]"
						>
							{t("pr.openCompareOnGitHub")}
						</Button>
					</>
				) : (
					<Button type="button" onClick={onOpenCompare} className="w-full text-[12.5px]">
						{t("pr.openCompareOnGitHub")}
					</Button>
				)}
			</div>

			<ConfirmDialog
				open={askOverwrite}
				title={t("pr.overwriteDraftTitle")}
				description={t("pr.overwriteDraftDescription")}
				confirmLabel={t("ai.overwriteConfirm")}
				onConfirm={() => {
					setAskOverwrite(false);
					onGenerate();
				}}
				onCancel={() => setAskOverwrite(false)}
			/>
		</div>
	);
}
