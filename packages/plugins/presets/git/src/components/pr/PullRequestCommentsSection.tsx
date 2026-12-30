import { useTranslation } from "@vetta-org/plugin-sdk";
import { Button } from "@vetta-org/ui";
import type { PrReviewCommentItem } from "../../git/pullRequest";

const MAX_DISPLAY_HUNK_LINES = 6;

function previewHunk(diffHunk: string | null): string | null {
	if (!diffHunk?.trim()) return null;
	const lines = diffHunk.replace(/\r\n/g, "\n").trim().split("\n");
	return lines.slice(-MAX_DISPLAY_HUNK_LINES).join("\n");
}

export function PullRequestCommentsSection({
	comments,
	selectedIds,
	sendingKey,
	onToggleSelect,
	onSendComments,
	onOpenUrl,
}: {
	readonly comments: readonly PrReviewCommentItem[];
	readonly selectedIds: ReadonlySet<string>;
	readonly sendingKey: string | null;
	readonly onToggleSelect: (id: string) => void;
	readonly onSendComments: (items: readonly PrReviewCommentItem[], key: string) => void;
	readonly onOpenUrl: (url: string) => void;
}): JSX.Element {
	const { t } = useTranslation();
	const selectedComments = comments.filter((c) => selectedIds.has(c.id));
	const batchTargets = selectedComments.length > 0 ? selectedComments : comments;

	return (
		<section className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-[12px] font-medium text-foreground">
					{t("pr.commentsHeading", { count: comments.length })}
				</span>
				{comments.length > 0 && (
					<Button
						type="button"
						variant={selectedComments.length > 0 ? "default" : "secondary"}
						size="xs"
						disabled={sendingKey !== null}
						onClick={() => onSendComments(batchTargets, "__batch__")}
					>
						<span aria-hidden className="icon-[solar--plain-linear] size-3.5" />
						<span>
							{sendingKey === "__batch__"
								? t("review.sending")
								: selectedComments.length > 0
									? t("pr.sendSelectedComments", { count: selectedComments.length })
									: t("pr.sendAllComments", { count: comments.length })}
						</span>
					</Button>
				)}
			</div>

			{comments.length === 0 ? (
				<div className="rounded-xl border border-border/40 bg-card/30 px-3 py-2.5 text-[12px] text-muted-foreground">
					{t("pr.noComments")}
				</div>
			) : (
				<div className="flex flex-col gap-2">
					{comments.map((comment) => {
						const checked = selectedIds.has(comment.id);
						const hunk = previewHunk(comment.diffHunk);
						const location = comment.path
							? comment.line !== null
								? `${comment.path}:${comment.line}`
								: comment.path
							: null;

						return (
							<div
								key={comment.id}
								className={`flex flex-col gap-1.5 rounded-xl border bg-card/40 px-3 py-2.5 transition-colors ${
									checked ? "border-primary/40 bg-primary/5" : "border-border/50"
								}`}
							>
								<div className="flex min-w-0 items-center gap-2">
									<input
										type="checkbox"
										checked={checked}
										onChange={() => onToggleSelect(comment.id)}
										aria-label={t("pr.selectComment", { author: comment.author })}
										className="h-3.5 w-3.5 shrink-0 accent-primary"
									/>
									<span className="truncate text-[12px] font-medium text-foreground">@{comment.author}</span>
									{comment.reviewState === "CHANGES_REQUESTED" && (
										<span className="shrink-0 rounded-full bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
											{t("pr.reviewChangesRequested")}
										</span>
									)}
									{comment.reviewState === "APPROVED" && (
										<span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
											{t("pr.reviewApproved")}
										</span>
									)}
									<div className="ml-auto flex shrink-0 items-center gap-1">
										<Button
											type="button"
											variant="ghost"
											size="xs"
											disabled={sendingKey !== null}
											onClick={() => onSendComments([comment], comment.id)}
										>
											{sendingKey === comment.id ? t("review.sending") : t("pr.sendToAgent")}
										</Button>
										{comment.url && (
											<Button
												type="button"
												variant="ghost"
												size="icon-xs"
												title={t("pr.openOnGitHub")}
												aria-label={t("pr.openOnGitHub")}
												onClick={() => onOpenUrl(comment.url!)}
											>
												<span aria-hidden className="icon-[solar--square-top-down-linear] size-3.5" />
											</Button>
										)}
									</div>
								</div>

								{location && (
									<div className="truncate font-mono text-[11px] text-muted-foreground" title={location}>
										{location}
									</div>
								)}

								{hunk && (
									<pre className="m-0 overflow-x-auto rounded-lg border border-border/40 bg-background/60 px-2 py-1.5 font-mono text-[11px] leading-snug text-muted-foreground">
										{hunk}
									</pre>
								)}

								{comment.body && (
									<div className="whitespace-pre-wrap break-words text-[12px] leading-relaxed text-foreground">
										{comment.body}
									</div>
								)}
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}
