import { Button } from "@shared/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@shared/components/ui/popover";
import { cn } from "@shared/lib/utils";
import { showToast } from "@shared/store/atoms";
import { type FormEvent, type JSX, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type DiscoveredProjectScript,
	formatQuickCommandPayload,
	type TerminalQuickCommand,
	type TerminalQuickCommandScope,
} from "@/shared/terminal-quick-commands";

export interface TerminalQuickCommandsPopoverProps {
	readonly cwd: string | null;
	readonly disabled?: boolean;
	readonly compact?: boolean;
	readonly className?: string;
	readonly onSend: (payload: string) => void;
	readonly onAfterSend?: () => void;
}

interface DraftState {
	readonly id?: string;
	readonly label: string;
	readonly command: string;
	readonly scope: TerminalQuickCommandScope;
	readonly appendEnter: boolean;
}

function emptyDraft(cwd: string | null): DraftState {
	return {
		label: "",
		command: "",
		scope: cwd ? "project" : "global",
		appendEnter: true,
	};
}

export function TerminalQuickCommandsPopover({
	cwd,
	disabled = false,
	compact = false,
	className,
	onSend,
	onAfterSend,
}: TerminalQuickCommandsPopoverProps): JSX.Element {
	const { t } = useTranslation("chat");
	const [open, setOpen] = useState(false);
	const [loading, setLoading] = useState(false);
	const [saving, setSaving] = useState(false);
	const [query, setQuery] = useState("");
	const [commands, setCommands] = useState<readonly TerminalQuickCommand[]>([]);
	const [discovered, setDiscovered] = useState<readonly DiscoveredProjectScript[]>([]);
	const [draft, setDraft] = useState<DraftState | null>(null);

	const load = useCallback(async () => {
		const api = window.vetta?.terminal?.listQuickCommands;
		if (!api) return;
		setLoading(true);
		try {
			const snapshot = await api(cwd ?? undefined);
			setCommands(snapshot.commands);
			setDiscovered(snapshot.discovered);
		} catch {
			setCommands([]);
			setDiscovered([]);
		} finally {
			setLoading(false);
		}
	}, [cwd]);

	useEffect(() => {
		if (!open) {
			setQuery("");
			setDraft(null);
			return;
		}
		void load();
	}, [open, load]);

	const normalizedQuery = query.trim().toLowerCase();

	const filteredCommands = useMemo(() => {
		if (!normalizedQuery) return commands;
		return commands.filter(
			(item) =>
				item.label.toLowerCase().includes(normalizedQuery) || item.command.toLowerCase().includes(normalizedQuery),
		);
	}, [commands, normalizedQuery]);

	const filteredDiscovered = useMemo(() => {
		if (!normalizedQuery) return discovered;
		return discovered.filter(
			(item) =>
				item.label.toLowerCase().includes(normalizedQuery) || item.command.toLowerCase().includes(normalizedQuery),
		);
	}, [discovered, normalizedQuery]);

	const runCommand = useCallback(
		(command: string, appendEnter: boolean) => {
			if (disabled) return;
			onSend(formatQuickCommandPayload(command, appendEnter));
			setOpen(false);
			onAfterSend?.();
		},
		[disabled, onAfterSend, onSend],
	);

	const handleSubmitDraft = async (event: FormEvent) => {
		event.preventDefault();
		if (!draft || saving) return;
		const saveApi = window.vetta?.terminal?.saveQuickCommand;
		if (!saveApi) return;
		const label = draft.label.trim();
		const command = draft.command.trim();
		if (!label || !command) return;
		setSaving(true);
		try {
			await saveApi({
				...(draft.id ? { id: draft.id } : {}),
				label,
				command,
				scope: draft.scope === "project" && cwd ? "project" : "global",
				...(draft.scope === "project" && cwd ? { projectCwd: cwd } : {}),
				appendEnter: draft.appendEnter,
			});
			setDraft(null);
			await load();
		} catch (error) {
			showToast({
				variant: "error",
				message: error instanceof Error ? error.message : t("bottomPanel.terminal.quickCommands.saveFailed"),
			});
		} finally {
			setSaving(false);
		}
	};

	const handleDelete = async (id: string) => {
		const deleteApi = window.vetta?.terminal?.deleteQuickCommand;
		if (!deleteApi) return;
		try {
			await deleteApi(id);
			await load();
		} catch {
			showToast({
				variant: "error",
				message: t("bottomPanel.terminal.quickCommands.deleteFailed"),
			});
		}
	};

	const sourceLabel = (source: DiscoveredProjectScript["source"]): string => {
		switch (source) {
			case "package.json":
				return "package.json";
			case "makefile":
				return "Makefile";
			case "worktree-setup":
				return t("bottomPanel.terminal.quickCommands.worktreeSetup");
		}
	};

	const hasAnyResults = filteredCommands.length > 0 || filteredDiscovered.length > 0;

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					disabled={disabled}
					aria-label={t("bottomPanel.terminal.quickCommands.trigger")}
					title={t("bottomPanel.terminal.quickCommands.trigger")}
					className={cn(
						compact
							? "h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
							: "h-6 gap-1 rounded-md border border-border/60 bg-background/85 px-2 text-[11px] text-muted-foreground shadow-xs backdrop-blur-xs hover:bg-accent/80 hover:text-foreground",
						className,
					)}
				>
					<span aria-hidden className="icon-[solar--bolt-linear] h-3.5 w-3.5" />
					<span>{t("bottomPanel.terminal.quickCommands.button")}</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80 p-2">
				{draft ? (
					<form onSubmit={(event) => void handleSubmitDraft(event)} className="flex flex-col gap-2">
						<div className="flex items-center justify-between">
							<span className="text-[12px] font-medium text-foreground">
								{draft.id
									? t("bottomPanel.terminal.quickCommands.editTitle")
									: t("bottomPanel.terminal.quickCommands.createTitle")}
							</span>
						</div>
						<label className="flex flex-col gap-1">
							<span className="text-[11px] text-muted-foreground">
								{t("bottomPanel.terminal.quickCommands.labelField")}
							</span>
							<input
								type="text"
								value={draft.label}
								onChange={(event) => setDraft((current) => (current ? { ...current, label: event.target.value } : null))}
								placeholder={t("bottomPanel.terminal.quickCommands.labelPlaceholder")}
								required
								className="h-7 rounded-md border border-border bg-background px-2 text-[12px] text-foreground outline-none focus:border-ring"
							/>
						</label>
						<label className="flex flex-col gap-1">
							<span className="text-[11px] text-muted-foreground">
								{t("bottomPanel.terminal.quickCommands.commandField")}
							</span>
							<textarea
								rows={2}
								value={draft.command}
								onChange={(event) =>
									setDraft((current) => (current ? { ...current, command: event.target.value } : null))
								}
								placeholder={t("bottomPanel.terminal.quickCommands.commandPlaceholder")}
								required
								className="rounded-md border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground outline-none focus:border-ring"
							/>
						</label>
						<div className="flex items-center justify-between gap-2 text-[11px]">
							<div className="flex items-center gap-1">
								<button
									type="button"
									disabled={!cwd}
									onClick={() => setDraft((current) => (current ? { ...current, scope: "project" } : null))}
									className={cn(
										"rounded px-2 py-0.5 transition-colors",
										draft.scope === "project"
											? "bg-primary/15 text-foreground"
											: "text-muted-foreground hover:bg-accent/60",
										!cwd && "cursor-not-allowed opacity-40",
									)}
								>
									{t("bottomPanel.terminal.quickCommands.scopeProject")}
								</button>
								<button
									type="button"
									onClick={() => setDraft((current) => (current ? { ...current, scope: "global" } : null))}
									className={cn(
										"rounded px-2 py-0.5 transition-colors",
										draft.scope === "global"
											? "bg-primary/15 text-foreground"
											: "text-muted-foreground hover:bg-accent/60",
									)}
								>
									{t("bottomPanel.terminal.quickCommands.scopeGlobal")}
								</button>
							</div>
							<label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
								<input
									type="checkbox"
									checked={draft.appendEnter}
									onChange={(event) =>
										setDraft((current) => (current ? { ...current, appendEnter: event.target.checked } : null))
									}
									className="h-3.5 w-3.5 accent-primary"
								/>
								<span>{t("bottomPanel.terminal.quickCommands.appendEnter")}</span>
							</label>
						</div>
						<div className="flex items-center justify-end gap-1.5 pt-1">
							<Button type="button" variant="ghost" size="xs" onClick={() => setDraft(null)}>
								{t("bottomPanel.terminal.quickCommands.cancel")}
							</Button>
							<Button type="submit" size="xs" disabled={saving || !draft.label.trim() || !draft.command.trim()}>
								{t("bottomPanel.terminal.quickCommands.save")}
							</Button>
						</div>
					</form>
				) : (
					<div className="flex flex-col gap-2">
						<div className="flex items-center gap-1.5">
							<input
								type="text"
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								placeholder={t("bottomPanel.terminal.quickCommands.searchPlaceholder")}
								aria-label={t("bottomPanel.terminal.quickCommands.searchPlaceholder")}
								className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[12px] text-foreground outline-none focus:border-ring"
							/>
							<Button
								type="button"
								variant="ghost"
								size="xs"
								onClick={() => setDraft(emptyDraft(cwd))}
								aria-label={t("bottomPanel.terminal.quickCommands.add")}
								title={t("bottomPanel.terminal.quickCommands.add")}
							>
								<span aria-hidden className="icon-[mdi--plus] h-3.5 w-3.5" />
								<span>{t("bottomPanel.terminal.quickCommands.add")}</span>
							</Button>
						</div>
						<div className="flex max-h-72 flex-col gap-2 overflow-y-auto pr-0.5">
							{loading ? (
								<p className="py-3 text-center text-[11px] text-muted-foreground">
									{t("bottomPanel.terminal.quickCommands.loading")}
								</p>
							) : !hasAnyResults ? (
								<p className="py-3 text-center text-[11px] text-muted-foreground">
									{normalizedQuery
										? t("bottomPanel.terminal.quickCommands.noMatches")
										: t("bottomPanel.terminal.quickCommands.empty")}
								</p>
							) : (
								<>
									{filteredCommands.length > 0 ? (
										<div className="flex flex-col gap-0.5">
											<div className="px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
												{t("bottomPanel.terminal.quickCommands.savedGroup")}
											</div>
											{filteredCommands.map((item) => (
												<div
													key={item.id}
													className="group flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-accent/60"
												>
													<button
														type="button"
														onClick={() => runCommand(item.command, item.appendEnter)}
														className="flex min-w-0 flex-1 flex-col text-left"
													>
														<div className="flex items-center gap-1.5">
															<span className="truncate text-[12px] font-medium text-foreground">{item.label}</span>
															<span className="shrink-0 rounded bg-muted px-1 py-0.25 text-[9px] text-muted-foreground">
																{item.scope === "project"
																	? t("bottomPanel.terminal.quickCommands.scopeProject")
																	: t("bottomPanel.terminal.quickCommands.scopeGlobal")}
															</span>
															{!item.appendEnter ? (
																<span className="shrink-0 rounded bg-muted px-1 py-0.25 text-[9px] text-muted-foreground">
																	{t("bottomPanel.terminal.quickCommands.prefillOnly")}
																</span>
															) : null}
														</div>
														<span className="truncate font-mono text-[10px] text-muted-foreground">
															{item.command}
														</span>
													</button>
													<div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
														<button
															type="button"
															aria-label={t("bottomPanel.terminal.quickCommands.editAction", { label: item.label })}
															title={t("bottomPanel.terminal.quickCommands.editTitle")}
															onClick={() =>
																setDraft({
																	id: item.id,
																	label: item.label,
																	command: item.command,
																	scope: item.scope,
																	appendEnter: item.appendEnter,
																})
															}
															className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
														>
															<span aria-hidden className="icon-[solar--pen-linear] h-3 w-3" />
														</button>
														<button
															type="button"
															aria-label={t("bottomPanel.terminal.quickCommands.deleteAction", { label: item.label })}
															title={t("bottomPanel.terminal.quickCommands.deleteTitle")}
															onClick={() => void handleDelete(item.id)}
															className="rounded p-1 text-muted-foreground hover:bg-background hover:text-destructive"
														>
															<span aria-hidden className="icon-[solar--trash-bin-minimalistic-linear] h-3 w-3" />
														</button>
													</div>
												</div>
											))}
										</div>
									) : null}
									{filteredDiscovered.length > 0 ? (
										<div className="flex flex-col gap-0.5">
											<div className="px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
												{t("bottomPanel.terminal.quickCommands.projectScriptsGroup")}
											</div>
											{filteredDiscovered.map((script) => (
												<button
													key={script.id}
													type="button"
													onClick={() => runCommand(script.command, true)}
													className="flex min-w-0 flex-col rounded-md px-1.5 py-1 text-left hover:bg-accent/60"
												>
													<div className="flex items-center justify-between gap-2">
														<span className="truncate text-[12px] font-medium text-foreground">{script.label}</span>
														<span className="shrink-0 rounded bg-muted px-1 py-0.25 text-[9px] text-muted-foreground">
															{sourceLabel(script.source)}
														</span>
													</div>
													<span className="truncate font-mono text-[10px] text-muted-foreground">
														{script.command}
													</span>
												</button>
											))}
										</div>
									) : null}
								</>
							)}
						</div>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
