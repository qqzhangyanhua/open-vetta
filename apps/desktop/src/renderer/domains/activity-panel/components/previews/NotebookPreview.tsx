import { cn } from "@shared/lib/utils";
import { type JSX, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
	type NotebookOutputItem,
	parseJupyterNotebook,
} from "../../../file-preview/services/structured-preview-parsers";
import { CodePreview } from "./CodePreview";
import { MarkdownPreview } from "./MarkdownPreview";

export interface NotebookPreviewProps {
	readonly content: string;
	readonly theme: "light" | "dark";
	readonly sourcePath?: string;
}

function NotebookOutputBlock({ output }: { readonly output: NotebookOutputItem }): JSX.Element {
	if (output.kind === "image") {
		return (
			<div className="overflow-x-auto rounded-md border border-border/50 bg-background p-2">
				<img src={output.dataUrl} alt="Notebook output" className="max-h-96 max-w-full object-contain" />
			</div>
		);
	}
	if (output.kind === "error") {
		return (
			<pre className="overflow-x-auto rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 font-mono text-[11px] whitespace-pre-wrap text-destructive">
				{output.traceback || `${output.ename}: ${output.evalue}`}
			</pre>
		);
	}
	const isStderr = output.kind === "stream" && output.name === "stderr";
	return (
		<pre
			className={cn(
				"overflow-x-auto rounded-md px-2.5 py-1.5 font-mono text-[11px] whitespace-pre-wrap",
				isStderr
					? "border border-amber-500/30 bg-amber-500/10 text-amber-500"
					: "bg-muted/40 text-foreground/90",
			)}
		>
			{output.text}
		</pre>
	);
}

export function NotebookPreview({ content, theme, sourcePath }: NotebookPreviewProps): JSX.Element {
	const { t } = useTranslation("chat");
	const parsed = useMemo(() => parseJupyterNotebook(content), [content]);

	if (!parsed.ok) {
		return (
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="border-b border-border/60 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-500">
					{t("fileEditor.notebook.invalidFallback")}
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto">
					<CodePreview content={content} extension="json" theme={theme} />
				</div>
			</div>
		);
	}

	const codeCount = parsed.cells.filter((cell) => cell.cellType === "code").length;

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-card/40 px-3 py-2 text-[11px] text-muted-foreground">
				<div className="flex items-center gap-2">
					<span className="font-medium text-foreground">{parsed.kernelName ?? parsed.language}</span>
					<span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">{parsed.language}</span>
				</div>
				<span>{t("fileEditor.notebook.summary", { total: parsed.cells.length, code: codeCount })}</span>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
				{parsed.cells.length === 0 ? (
					<p className="py-6 text-center text-[12px] text-muted-foreground">{t("fileEditor.notebook.empty")}</p>
				) : (
					parsed.cells.map((cell) => (
						<section
							key={cell.id}
							data-notebook-cell={cell.cellType}
							className="overflow-hidden rounded-lg border border-border/60 bg-card/30"
						>
							{cell.cellType === "markdown" ? (
								<div className="px-3 py-2">
									<MarkdownPreview content={cell.source} sourcePath={sourcePath} />
								</div>
							) : cell.cellType === "raw" ? (
								<pre className="overflow-x-auto bg-muted/30 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">
									{cell.source}
								</pre>
							) : (
								<div className="flex flex-col">
									<div className="flex items-center justify-between border-b border-border/40 bg-muted/30 px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
										<span>In [{cell.executionCount ?? " "}]:</span>
										<span>{parsed.language}</span>
									</div>
									<div className="overflow-x-auto">
										<CodePreview content={cell.source} extension={parsed.language} theme={theme} />
									</div>
									{cell.outputs.length > 0 ? (
										<div className="flex flex-col gap-1.5 border-t border-border/40 bg-background/60 p-2.5">
											{cell.outputs.map((output, outputIndex) => (
												<NotebookOutputBlock key={outputIndex} output={output} />
											))}
										</div>
									) : null}
								</div>
							)}
						</section>
					))
				)}
			</div>
		</div>
	);
}
