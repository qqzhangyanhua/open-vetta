import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryScope } from "@/shared/memory";
import { Button } from "@shared/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@shared/components/ui/select";
import { Textarea } from "@shared/components/ui/textarea";
import { cn } from "@shared/lib/utils";
import type { MemoryReviewModel } from "./useMemoryReviewModel";

function readScope(value: string): MemoryScope {
	return value === "project" ? "project" : "global";
}

function readCategory(value: string): MemoryCategory {
	switch (value) {
		case "identity":
		case "family":
		case "location":
		case "work":
		case "preference":
		case "interest":
		case "other":
			return value;
		default:
			return "other";
	}
}

function MemoryChoice({
	label,
	value,
	display,
	disabled,
	options,
	onValueChange,
}: {
	readonly label: string;
	readonly value: string;
	readonly display: string;
	readonly disabled: boolean;
	readonly options: readonly { readonly value: string; readonly label: string }[];
	readonly onValueChange: (value: string) => void;
}): JSX.Element {
	return (
		<Select value={value} disabled={disabled} onValueChange={onValueChange}>
			<SelectTrigger size="sm" aria-label={label}>
				<SelectValue>{display}</SelectValue>
			</SelectTrigger>
			<SelectContent>
				{options.map((option) => (
					<SelectItem key={option.value} value={option.value}>
						{option.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

export function MemoryReviewPanelView({ model }: { readonly model: MemoryReviewModel }): JSX.Element {
	const { labels, phase } = model;
	const busy = phase === "saving";
	const showDiscardHint = (phase === "candidates" || phase === "saving") && model.errorMessage === null;
	const categoryOptions = MEMORY_CATEGORIES.map((category) => ({
		value: category,
		label: labels.categories[category],
	}));
	const scopeOptions = [
		{ value: "global", label: labels.scopes.global },
		{ value: "project", label: labels.scopes.project },
	];
	return (
		<section
			role="region"
			aria-label={labels.title}
			className="mx-4 mb-2 flex min-h-0 shrink flex-col overflow-hidden rounded-xl border border-border/50 bg-card px-3 py-3"
		>
			<header className="mb-2 flex shrink-0 items-start gap-2">
				<span className="icon-[solar--notebook-linear] mt-0.5 size-4 shrink-0 text-primary" />
				<div className="min-w-0 flex-1">
					<h2 className="text-sm font-medium text-foreground">{labels.title}</h2>
					{showDiscardHint ? (
						<p className="text-xs leading-5 text-muted-foreground">{labels.discardHint}</p>
					) : null}
				</div>
				<Button type="button" variant="ghost" size="sm" onClick={model.actions.close} disabled={busy}>
					{labels.close}
				</Button>
			</header>
			{phase === "loading" ? (
				<div role="status">
					<p className="text-[13px] text-foreground">{labels.loading}</p>
					<p className="mt-1 text-[12px] text-muted-foreground">{labels.loadingHint}</p>
				</div>
			) : null}
			{phase === "error" ? (
				<div role="alert">
					<p className="text-[13px] text-foreground">{model.errorMessage}</p>
					<div className="mt-2">
						<Button type="button" variant="outline" size="sm" onClick={() => void model.actions.retry()}>
							{labels.retry}
						</Button>
					</div>
				</div>
			) : null}
			{phase === "empty" ? (
				<p role="status" className="text-[13px] text-foreground">
					{labels.empty}
				</p>
			) : null}
			{phase === "candidates" || phase === "saving" ? (
				<div className="flex min-h-0 shrink flex-col">
					{model.errorMessage ? (
						<p role="alert" className="mb-2 shrink-0 text-[13px] text-foreground">
							{model.errorMessage}
						</p>
					) : null}
					<ul className="m-0 flex min-h-0 max-h-[46vh] shrink list-none flex-col gap-2.5 overflow-y-auto p-0">
						{model.drafts.map((draft) => (
							<li key={draft.id} className="rounded-xl border border-border/40 bg-background/40 p-2.5">
								<div className="mb-2 flex flex-wrap items-center gap-2">
									<button
										type="button"
										role="checkbox"
										aria-checked={draft.selected}
										aria-label={draft.text}
										disabled={busy}
										onClick={() => model.actions.toggle(draft.id)}
										className="flex size-7 shrink-0 items-center justify-center rounded-md transition-colors outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50"
									>
										<span
											className={cn(
												"size-3.5",
												draft.selected
													? "icon-[solar--check-square-bold] text-primary"
													: "icon-[solar--stop-linear] text-muted-foreground/60",
											)}
										/>
									</button>
									<MemoryChoice
										label={labels.category}
										value={draft.category}
										display={labels.categories[draft.category]}
										disabled={busy}
										options={categoryOptions}
										onValueChange={(value) => model.actions.editCategory(draft.id, readCategory(value))}
									/>
									<MemoryChoice
										label={labels.scope}
										value={draft.scope}
										display={labels.scopes[draft.scope]}
										disabled={busy}
										options={scopeOptions}
										onValueChange={(value) => model.actions.editScope(draft.id, readScope(value))}
									/>
								</div>
								{draft.previousText ? (
									<p className="mb-2 text-[12px] text-muted-foreground">
										{labels.updateContrast(draft.previousText, draft.text)}
									</p>
								) : null}
								<Textarea
									value={draft.text}
									aria-label={draft.text}
									disabled={busy}
									onChange={(event) => model.actions.editText(draft.id, event.target.value)}
									className="min-h-16 resize-none text-[13px] leading-5"
								/>
							</li>
						))}
					</ul>
					<footer className="mt-3 flex shrink-0 justify-end">
						<Button type="button" size="sm" onClick={() => void model.actions.save()} disabled={busy}>
							{busy ? labels.saving : labels.save}
						</Button>
					</footer>
				</div>
			) : null}
		</section>
	);
}
