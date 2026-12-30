import { cn } from "@shared/lib/utils";
import { type JSX, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	filterAndSortTableRows,
	parseDelimitedTable,
	type TableSortSpec,
} from "../../../file-preview/services/structured-preview-parsers";

export interface CsvPreviewProps {
	readonly content: string;
	readonly delimiter: "," | "\t";
}

export function CsvPreview({ content, delimiter }: CsvPreviewProps): JSX.Element {
	const { t } = useTranslation("chat");
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<TableSortSpec | null>(null);

	const table = useMemo(() => parseDelimitedTable(content, delimiter), [content, delimiter]);
	const visibleRows = useMemo(
		() => filterAndSortTableRows(table.rows, query, sort),
		[table.rows, query, sort],
	);

	const toggleSort = (columnIndex: number) => {
		setSort((current) => {
			if (!current || current.columnIndex !== columnIndex) return { columnIndex, direction: "asc" };
			if (current.direction === "asc") return { columnIndex, direction: "desc" };
			return null;
		});
	};

	if (table.headers.length === 0) {
		return (
			<div className="flex flex-1 items-center justify-center p-6 text-[12px] text-muted-foreground">
				{t("fileEditor.csv.empty")}
			</div>
		);
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/40 px-3 py-2 text-[11px]">
				<div className="flex items-center gap-2 text-muted-foreground">
					<span>
						{t("fileEditor.csv.summary", {
							rows: visibleRows.length,
							total: table.totalRows,
							cols: table.columnCount,
						})}
					</span>
					{table.truncated ? (
						<span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-500">
							{t("fileEditor.csv.truncated", { limit: table.rows.length })}
						</span>
					) : null}
				</div>
				<input
					type="search"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					placeholder={t("fileEditor.csv.searchPlaceholder")}
					aria-label={t("fileEditor.csv.searchPlaceholder")}
					className="h-6 w-52 rounded-md border border-border bg-background px-2 text-[11px] text-foreground outline-none focus:border-ring"
				/>
			</div>
			<div className="min-h-0 flex-1 overflow-auto">
				<table className="w-full border-collapse text-left font-mono text-[11px]">
					<thead className="sticky top-0 z-10 bg-muted/90 backdrop-blur-xs">
						<tr>
							<th className="w-10 border-b border-r border-border/60 px-2 py-1.5 text-right text-[10px] font-normal text-muted-foreground">
								#
							</th>
							{table.headers.map((header, columnIndex) => {
								const activeSort = sort?.columnIndex === columnIndex ? sort.direction : null;
								return (
									<th
										key={`${columnIndex}-${header}`}
										scope="col"
										className="border-b border-r border-border/60 p-0 font-medium text-foreground last:border-r-0"
									>
										<button
											type="button"
											onClick={() => toggleSort(columnIndex)}
											className="flex w-full items-center justify-between gap-1.5 px-2.5 py-1.5 text-left hover:bg-accent/50"
										>
											<span className="truncate">{header}</span>
											<span aria-hidden className="shrink-0 text-[10px] text-muted-foreground">
												{activeSort === "asc" ? "▲" : activeSort === "desc" ? "▼" : ""}
											</span>
										</button>
									</th>
								);
							})}
						</tr>
					</thead>
					<tbody>
						{visibleRows.length === 0 ? (
							<tr>
								<td
									colSpan={table.headers.length + 1}
									className="px-3 py-6 text-center font-sans text-[12px] text-muted-foreground"
								>
									{t("fileEditor.csv.noMatches")}
								</td>
							</tr>
						) : (
							visibleRows.map((row, rowIndex) => (
								<tr
									key={rowIndex}
									className={cn(
										"border-b border-border/40 hover:bg-accent/30",
										rowIndex % 2 === 1 && "bg-muted/20",
									)}
								>
									<td className="border-r border-border/40 px-2 py-1 text-right text-[10px] text-muted-foreground">
										{rowIndex + 1}
									</td>
									{row.map((cell, cellIndex) => (
										<td
											key={cellIndex}
											className="max-w-72 truncate border-r border-border/40 px-2.5 py-1 text-foreground last:border-r-0"
											title={cell}
										>
											{cell}
										</td>
									))}
								</tr>
							))
						)}
					</tbody>
				</table>
			</div>
		</div>
	);
}
