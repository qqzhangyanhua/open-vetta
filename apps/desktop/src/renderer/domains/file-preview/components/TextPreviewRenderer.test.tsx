// @vitest-environment jsdom

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import { describe, expect, it, vi } from "vitest";

const shiki = vi.hoisted(() => {
	const codeToHtml = vi.fn(async () => "<pre>highlighted</pre>");
	return {
		codeToHtml,
		createHighlighter: vi.fn(async () => ({
			loadLanguage: vi.fn(async () => undefined),
			codeToHtml,
			dispose: vi.fn(),
		})),
	};
});
vi.mock("shiki", () => shiki);
vi.mock("../../activity-panel/components/previews/MarkdownPreview", () => ({
	MarkdownPreview: ({ content }: { content: string }) => <div data-testid="markdown">{content.length}</div>,
}));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

import { RENDERED_PREVIEW_SIZE_LIMIT, TextPreviewRenderer } from "./TextPreviewRenderer";

function renderPreview(props: Parameters<typeof TextPreviewRenderer>[0]) {
	return render(
		<Provider store={createStore()}>
			<TextPreviewRenderer {...props} />
		</Provider>,
	);
}

const huge = "const value = 1;\n".repeat(Math.ceil((RENDERED_PREVIEW_SIZE_LIMIT + 1) / 17));

describe("TextPreviewRenderer", () => {
	it("shows huge sources in the virtualized editor instead of highlighting them whole", async () => {
		const { container } = renderPreview({ content: huge, extension: "ts" });
		expect(container.querySelector(".cm-editor")).not.toBeNull();
		await act(async () => {});
		expect(screen.queryByText("highlighted")).toBeNull();
	});

	it("highlights small sources", async () => {
		renderPreview({ content: "const a = 1;", extension: "ts" });
		expect(await screen.findByText("highlighted")).toBeTruthy();
	});

	it("shows huge Markdown as source unless the user asked for the rendered view", () => {
		const content = `# Title\n${"text ".repeat(RENDERED_PREVIEW_SIZE_LIMIT / 5)}`;
		const source = renderPreview({ content, extension: "md" });
		expect(source.queryByTestId("markdown")).toBeNull();
		expect(source.container.querySelector(".cm-editor")).not.toBeNull();
		source.unmount();

		const rendered = renderPreview({ content, extension: "md", renderLargeDocuments: true });
		expect(rendered.getByTestId("markdown")).toBeTruthy();
	});

	it("renders CSV files as a searchable, sortable table", async () => {
		const user = userEvent.setup();
		renderPreview({
			content: "Name,Latency\nBeta,200\nAlpha,40\n",
			extension: "csv",
		});

		expect(screen.getByRole("table")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: /Latency/ }));
		const cellsAfterSort = screen.getAllByRole("cell").map((el) => el.textContent);
		expect(cellsAfterSort).toEqual(["1", "Alpha", "40", "2", "Beta", "200"]);

		await user.type(screen.getByRole("searchbox"), "beta");
		expect(screen.queryByText("Alpha")).toBeNull();
		expect(screen.getByText("Beta")).toBeTruthy();
	});

	it("renders Jupyter Notebook markdown, code cells, and outputs", async () => {
		const content = JSON.stringify({
			nbformat: 4,
			metadata: { kernelspec: { display_name: "Python 3", language: "python" } },
			cells: [
				{ id: "c1", cell_type: "markdown", source: ["# Notes"] },
				{
					id: "c2",
					cell_type: "code",
					execution_count: 1,
					source: ["print('hello')"],
					outputs: [{ output_type: "stream", name: "stdout", text: ["hello notebook\n"] }],
				},
			],
		});

		const { container } = renderPreview({ content, extension: "ipynb" });
		expect(container.querySelectorAll("[data-notebook-cell]")).toHaveLength(2);
		expect(screen.getByText("Python 3")).toBeTruthy();
		expect(screen.getByText("In [1]:")).toBeTruthy();
		expect(screen.getByText("hello notebook")).toBeTruthy();
	});
});
