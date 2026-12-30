import { type JSX, type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";

export interface FilesPanelViewLabels {
	selectProject: string;
	headerTitle: string;
}

export interface FilesPanelFilterProps {
	readonly open: boolean;
	readonly query: string;
	readonly placeholder: string;
	readonly ariaLabel: string;
	readonly clearLabel: string;
	readonly onQueryChange: (query: string) => void;
	readonly onClose: () => void;
}

export interface FilesPanelViewProps {
	/** Null when no project root — empty state. */
	rootDir: string | null;
	labels: FilesPanelViewLabels;
	/** Optional full-path tooltip for the directory header title. */
	headerTitleTooltip?: string;
	/** Optional inline tree filter input controlled by the host model. */
	filter?: FilesPanelFilterProps;
	/** Host clear-artifacts Button (optional). */
	clearArtifactsButton?: ReactNode;
	/** Host refresh Button. */
	refreshButton: ReactNode;
	/** Plugin-contributed toolbar actions. */
	toolbarActions?: ReactNode;
	/** Loading spinner for root. */
	loadingRoot: boolean;
	/** FileTree (or spinner already handled). */
	tree: ReactNode;
	/** Context menu overlay. */
	contextMenu: ReactNode;
	/** Delete confirm overlay. */
	deleteDialog: ReactNode;
	transferDialog: ReactNode;
	/** Error toast text. */
	errorToast: string | null;
}

/**
 * Files panel chrome: directory header + optional inline filter + tree slot + overlays.
 */
export function FilesPanelView({
	rootDir,
	labels,
	headerTitleTooltip,
	filter,
	clearArtifactsButton,
	refreshButton,
	toolbarActions,
	loadingRoot,
	tree,
	contextMenu,
	deleteDialog,
	transferDialog,
	errorToast,
}: FilesPanelViewProps): JSX.Element {
	const filterInputRef = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		if (filter?.open) {
			filterInputRef.current?.focus();
		}
	}, [filter?.open]);

	if (!rootDir) {
		return (
			<div className="flex flex-col items-center gap-2.5 px-4 py-10 text-center">
				<span className="icon-[solar--folder-with-files-linear] h-8 w-8 text-muted-foreground" />
				<p className="text-[11px] text-foreground">{labels.selectProject}</p>
			</div>
		);
	}

	const handleFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
		if (event.key !== "Escape" || !filter) return;
		event.preventDefault();
		if (filter.query.length > 0) {
			filter.onQueryChange("");
		} else {
			filter.onClose();
		}
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex items-center justify-between gap-2 px-3 py-1.5">
				<span
					title={headerTitleTooltip ?? rootDir}
					className="min-w-0 truncate text-[12px] font-medium text-foreground"
				>
					{labels.headerTitle}
				</span>
				<div className="flex shrink-0 items-center gap-0.5">
					{clearArtifactsButton}
					{toolbarActions}
					{refreshButton}
				</div>
			</div>

			{filter?.open ? (
				<div className="px-2 pb-1.5">
					<div className="flex h-7 items-center gap-1.5 rounded-lg border border-border/60 bg-background/60 px-2 transition-colors focus-within:border-primary/50">
						<span aria-hidden className="icon-[solar--magnifer-linear] h-3.5 w-3.5 shrink-0 text-muted-foreground" />
						<input
							ref={filterInputRef}
							type="search"
							value={filter.query}
							aria-label={filter.ariaLabel}
							placeholder={filter.placeholder}
							onChange={(event) => filter.onQueryChange(event.target.value)}
							onKeyDown={handleFilterKeyDown}
							className="min-w-0 flex-1 bg-transparent text-[12px] text-foreground placeholder:text-muted-foreground/70 outline-none [&::-webkit-search-cancel-button]:hidden"
						/>
						{filter.query.length > 0 ? (
							<button
								type="button"
								aria-label={filter.clearLabel}
								title={filter.clearLabel}
								onClick={() => {
									filter.onQueryChange("");
									filterInputRef.current?.focus();
								}}
								className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
							>
								<span aria-hidden className="icon-[solar--close-circle-linear] h-3.5 w-3.5" />
							</button>
						) : null}
					</div>
				</div>
			) : null}

			{/* Tree owns its own scroll + marquee; keep this a height-constrained flex child. */}
			<div className="min-h-0 flex-1 overflow-hidden">
				{loadingRoot ? (
					<div className="flex h-full items-center justify-center py-8">
						<span className="icon-[solar--refresh-linear] h-5 w-5 animate-spin text-muted-foreground" />
					</div>
				) : (
					tree
				)}
			</div>

			{contextMenu}
			{deleteDialog}
			{transferDialog}

			{errorToast && (
				<div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-destructive px-3 py-1.5 text-[12px] text-white shadow-lg">
					{errorToast}
				</div>
			)}
		</div>
	);
}
