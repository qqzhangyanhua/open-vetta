export interface ParsedDelimitedTable {
	readonly headers: readonly string[];
	readonly rows: readonly (readonly string[])[];
	readonly totalRows: number;
	readonly columnCount: number;
	readonly truncated: boolean;
}

export type TableSortDirection = "asc" | "desc";

export interface TableSortSpec {
	readonly columnIndex: number;
	readonly direction: TableSortDirection;
}

export const DEFAULT_MAX_PREVIEW_TABLE_ROWS = 500;
const ANSI_ESCAPE_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g;

/**
 * RFC 4180 CSV/TSV 解析器：支持引号内逗号/制表符、转义双引号 "" 与多行单元格，
 * 超出上限时截断并保留真实总行数。
 */
export function parseDelimitedTable(
	rawContent: string,
	delimiter: "," | "\t",
	maxDataRows = DEFAULT_MAX_PREVIEW_TABLE_ROWS,
): ParsedDelimitedTable {
	const text = rawContent.startsWith("\uFEFF") ? rawContent.slice(1) : rawContent;
	if (!text.trim()) {
		return { headers: [], rows: [], totalRows: 0, columnCount: 0, truncated: false };
	}

	const allRows: string[][] = [];
	let currentRow: string[] = [];
	let currentField = "";
	let inQuotes = false;

	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					currentField += '"';
					i += 1;
				} else {
					inQuotes = false;
				}
			} else {
				currentField += ch;
			}
			continue;
		}
		if (ch === '"' && currentField.length === 0) {
			inQuotes = true;
			continue;
		}
		if (ch === delimiter) {
			currentRow.push(currentField);
			currentField = "";
			continue;
		}
		if (ch === "\r" || ch === "\n") {
			if (ch === "\r" && text[i + 1] === "\n") i += 1;
			currentRow.push(currentField);
			currentField = "";
			allRows.push(currentRow);
			currentRow = [];
			continue;
		}
		currentField += ch;
	}

	if (currentField.length > 0 || currentRow.length > 0) {
		currentRow.push(currentField);
		allRows.push(currentRow);
	}

	// 去掉末尾空行（文件末尾换行产生的单空单元格行）
	while (allRows.length > 0) {
		const tail = allRows[allRows.length - 1];
		if (tail && tail.length === 1 && tail[0] === "") allRows.pop();
		else break;
	}

	if (allRows.length === 0) {
		return { headers: [], rows: [], totalRows: 0, columnCount: 0, truncated: false };
	}

	const headerRow = allRows[0] ?? [];
	const dataRows = allRows.slice(1);
	let columnCount = headerRow.length;
	for (const row of dataRows.slice(0, maxDataRows)) {
		if (row.length > columnCount) columnCount = row.length;
	}

	const headers = Array.from({ length: columnCount }, (_, index) => {
		const label = headerRow[index]?.trim();
		return label || `Col ${index + 1}`;
	});

	const truncated = dataRows.length > maxDataRows;
	const visibleRows = dataRows
		.slice(0, maxDataRows)
		.map((row) =>
			row.length === columnCount ? row : Array.from({ length: columnCount }, (_, index) => row[index] ?? ""),
		);

	return {
		headers,
		rows: visibleRows,
		totalRows: dataRows.length,
		columnCount,
		truncated,
	};
}

function compareCellValues(left: string, right: string): number {
	const trimmedLeft = left.trim();
	const trimmedRight = right.trim();
	if (trimmedLeft !== "" && trimmedRight !== "") {
		const numLeft = Number(trimmedLeft.replace(/,/g, ""));
		const numRight = Number(trimmedRight.replace(/,/g, ""));
		if (Number.isFinite(numLeft) && Number.isFinite(numRight)) {
			return numLeft - numRight;
		}
	}
	return trimmedLeft.localeCompare(trimmedRight, undefined, { numeric: true, sensitivity: "base" });
}

export function filterAndSortTableRows(
	rows: readonly (readonly string[])[],
	query: string,
	sort: TableSortSpec | null,
): readonly (readonly string[])[] {
	const needle = query.trim().toLowerCase();
	const filtered = needle ? rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(needle))) : rows;
	if (!sort) return filtered;
	const multiplier = sort.direction === "asc" ? 1 : -1;
	return [...filtered].sort(
		(a, b) => compareCellValues(a[sort.columnIndex] ?? "", b[sort.columnIndex] ?? "") * multiplier,
	);
}

export type NotebookOutputItem =
	| { readonly kind: "stream"; readonly name: "stdout" | "stderr"; readonly text: string }
	| { readonly kind: "text"; readonly text: string }
	| {
			readonly kind: "image";
			readonly mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
			readonly dataUrl: string;
	  }
	| { readonly kind: "error"; readonly ename: string; readonly evalue: string; readonly traceback: string };

export interface ParsedNotebookCell {
	readonly id: string;
	readonly cellType: "code" | "markdown" | "raw";
	readonly source: string;
	readonly executionCount: number | null;
	readonly outputs: readonly NotebookOutputItem[];
}

export type ParsedNotebookResult =
	| {
			readonly ok: true;
			readonly nbformat: number;
			readonly language: string;
			readonly kernelName: string | null;
			readonly cells: readonly ParsedNotebookCell[];
	  }
	| { readonly ok: false; readonly error: string };

const SAFE_IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

function stripAnsi(raw: string): string {
	return raw.replace(ANSI_ESCAPE_RE, "");
}

function joinNotebookText(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) {
		return value.filter((part): part is string => typeof part === "string").join("");
	}
	return "";
}

function asObject(value: unknown): Record<string, unknown> | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	return value as Record<string, unknown>;
}

function parseCellOutput(raw: unknown): NotebookOutputItem | null {
	const obj = asObject(raw);
	if (!obj) return null;
	const outputType = typeof obj.output_type === "string" ? obj.output_type : "";

	if (outputType === "stream") {
		const text = stripAnsi(joinNotebookText(obj.text));
		if (!text) return null;
		const name = obj.name === "stderr" ? "stderr" : "stdout";
		return { kind: "stream", name, text };
	}

	if (outputType === "error") {
		const ename = typeof obj.ename === "string" ? obj.ename : "Error";
		const evalue = typeof obj.evalue === "string" ? obj.evalue : "";
		const traceback = stripAnsi(
			Array.isArray(obj.traceback)
				? obj.traceback.filter((line): line is string => typeof line === "string").join("\n")
				: "",
		);
		return { kind: "error", ename, evalue, traceback };
	}

	if (outputType === "execute_result" || outputType === "display_data") {
		const data = asObject(obj.data);
		if (!data) return null;
		for (const mime of SAFE_IMAGE_MIMES) {
			const encoded = joinNotebookText(data[mime]).replace(/\s+/g, "");
			if (encoded && /^[A-Za-z0-9+/=]+$/.test(encoded)) {
				return { kind: "image", mime, dataUrl: `data:${mime};base64,${encoded}` };
			}
		}
		const plain = stripAnsi(joinNotebookText(data["text/plain"]));
		if (plain) return { kind: "text", text: plain };
	}

	return null;
}

/** 安全解析 Jupyter Notebook (.ipynb) JSON，仅渲染文本、安全位图和错误堆栈，不执行任意 HTML/脚本。 */
export function parseJupyterNotebook(rawContent: string): ParsedNotebookResult {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawContent);
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : "Invalid JSON" };
	}
	const root = asObject(parsed);
	if (!root || !Array.isArray(root.cells)) {
		return { ok: false, error: "Not a valid Jupyter Notebook document" };
	}

	const nbformat = typeof root.nbformat === "number" ? root.nbformat : 4;
	const metadata = asObject(root.metadata);
	const kernelspec = asObject(metadata?.kernelspec);
	const languageInfo = asObject(metadata?.language_info);

	const language =
		(typeof languageInfo?.name === "string" && languageInfo.name.trim()) ||
		(typeof kernelspec?.language === "string" && kernelspec.language.trim()) ||
		"python";
	const kernelName =
		(typeof kernelspec?.display_name === "string" && kernelspec.display_name.trim()) ||
		(typeof kernelspec?.name === "string" && kernelspec.name.trim()) ||
		null;

	const cells: ParsedNotebookCell[] = [];
	for (const [index, rawCell] of root.cells.entries()) {
		const cell = asObject(rawCell);
		if (!cell) continue;
		const cellType = cell.cell_type === "markdown" ? "markdown" : cell.cell_type === "raw" ? "raw" : "code";
		const id = typeof cell.id === "string" && cell.id.trim() ? cell.id.trim() : `cell-${index}`;
		const source = joinNotebookText(cell.source);
		const executionCount =
			cellType === "code" && typeof cell.execution_count === "number" ? cell.execution_count : null;
		const rawOutputs = Array.isArray(cell.outputs) ? cell.outputs : [];
		const outputs = rawOutputs.map(parseCellOutput).filter((item): item is NotebookOutputItem => item !== null);
		cells.push({ id, cellType, source, executionCount, outputs });
	}

	return {
		ok: true,
		nbformat,
		language,
		kernelName,
		cells,
	};
}
