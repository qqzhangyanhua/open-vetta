import { describe, expect, it } from "vitest";
import { filterAndSortTableRows, parseDelimitedTable, parseJupyterNotebook } from "./structured-preview-parsers";

describe("parseDelimitedTable", () => {
	it("parses RFC 4180 CSV with quoted commas, escaped quotes, embedded newlines, and BOM", () => {
		const raw = '\uFEFFName,Score,Note\r\n"Alice, A.",95,"Line 1\n""quoted"""\r\nBob,100,Simple\r\n';
		const table = parseDelimitedTable(raw, ",");

		expect(table.headers).toEqual(["Name", "Score", "Note"]);
		expect(table.totalRows).toBe(2);
		expect(table.truncated).toBe(false);
		expect(table.rows).toEqual([
			["Alice, A.", "95", 'Line 1\n"quoted"'],
			["Bob", "100", "Simple"],
		]);

		// Numeric-aware sorting puts 95 before 100
		expect(filterAndSortTableRows(table.rows, "", { columnIndex: 1, direction: "asc" }).map((r) => r[0])).toEqual([
			"Alice, A.",
			"Bob",
		]);
		expect(filterAndSortTableRows(table.rows, "quoted", null)).toHaveLength(1);
	});

	it("parses TSV and reports truncation when rows exceed maxDataRows", () => {
		const raw = "key\tval\na\t1\nb\t2\nc\t3\n";
		const table = parseDelimitedTable(raw, "\t", 2);
		expect(table.headers).toEqual(["key", "val"]);
		expect(table.totalRows).toBe(3);
		expect(table.truncated).toBe(true);
		expect(table.rows).toEqual([
			["a", "1"],
			["b", "2"],
		]);
	});
});

describe("parseJupyterNotebook", () => {
	it("parses markdown, code, outputs (stream, image, error with ANSI stripped), and rejects malformed JSON", () => {
		const notebook = JSON.stringify({
			nbformat: 4,
			metadata: {
				kernelspec: { display_name: "Python 3.12", language: "python" },
				language_info: { name: "python" },
			},
			cells: [
				{ id: "md-1", cell_type: "markdown", source: ["# Report\n", "Summary"] },
				{
					id: "code-1",
					cell_type: "code",
					execution_count: 3,
					source: ["print('ok')"],
					outputs: [
						{ output_type: "stream", name: "stdout", text: ["\u001B[32mok\u001B[0m\n"] },
						{
							output_type: "display_data",
							data: { "image/png": "iVBORw0KGgo=", "text/html": "<script>alert(1)</script>" },
						},
						{
							output_type: "error",
							ename: "ValueError",
							evalue: "bad",
							traceback: ["\u001B[31mValueError: bad\u001B[0m"],
						},
					],
				},
			],
		});

		const parsed = parseJupyterNotebook(notebook);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.kernelName).toBe("Python 3.12");
		expect(parsed.language).toBe("python");
		expect(parsed.cells).toHaveLength(2);
		expect(parsed.cells[0]).toMatchObject({ cellType: "markdown", source: "# Report\nSummary" });
		expect(parsed.cells[1]?.outputs).toEqual([
			{ kind: "stream", name: "stdout", text: "ok\n" },
			{ kind: "image", mime: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" },
			{ kind: "error", ename: "ValueError", evalue: "bad", traceback: "ValueError: bad" },
		]);

		expect(parseJupyterNotebook("{bad json")).toMatchObject({ ok: false });
		expect(parseJupyterNotebook('{"foo":"bar"}')).toMatchObject({ ok: false });
	});
});
