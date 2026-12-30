// @vitest-environment jsdom
import { knowledgeBasesAtom, knowledgeBrowsePathByBaseAtom, knowledgeStatusesHydratedAtom } from "@shared/store/atoms";
import type { KnowledgeNode } from "@shared/types/knowledge-base";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider, useAtomValue } from "jotai";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import settings from "@/shared/i18n/locales/en/settings.json";
import { KnowledgeContentsPanel } from "./KnowledgeContentsPanel";

const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { settings } } });

type ListDir = (kbId: string, relPath: string) => Promise<KnowledgeNode[]>;

const GUIDE: KnowledgeNode = {
	id: "docs/guide.md",
	name: "guide.md",
	type: "file",
	size: 10,
	sourcePath: "/kb/docs/guide.md",
};

/** 面板跟页面一样从 store 读当前库，listDir 合并进来的子目录才会回到面板。 */
function Panel(): JSX.Element | null {
	const base = useAtomValue(knowledgeBasesAtom)[0];
	return base ? (
		<KnowledgeContentsPanel knowledgeBase={base} search="" onPickFiles={() => {}} onPickFolders={() => {}} />
	) : null;
}

/** 库根只有一个还没读过的 docs 目录，用户停在 docs 里。 */
function renderInsideDocs(listDir: ListDir): void {
	vi.stubGlobal("vetta", { knowledge: { listDir, onStatusesChanged: () => () => {} } });
	const store = createStore();
	store.set(knowledgeBasesAtom, [
		{
			id: "kb",
			name: "Team KB",
			updatedAt: 0,
			isDefault: false,
			nodes: [{ id: "docs", name: "docs", type: "directory", childCount: 1 }],
		},
	]);
	store.set(knowledgeBrowsePathByBaseAtom, { kb: ["docs"] });
	store.set(knowledgeStatusesHydratedAtom, true);
	render(
		<I18nextProvider i18n={i18n}>
			<Provider store={store}>
				<Panel />
			</Provider>
		</I18nextProvider>,
	);
}

function captureWarnings(): unknown[][] {
	const warnings: unknown[][] = [];
	vi.spyOn(console, "warn").mockImplementation((...args) => {
		warnings.push(args);
	});
	return warnings;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("KnowledgeContentsPanel", () => {
	it("shows an error with retry instead of a skeleton when reading the folder fails, then lists it on retry", async () => {
		const warnings = captureWarnings();
		const failure = new Error("listDir failed");
		renderInsideDocs(vi.fn<ListDir>().mockRejectedValueOnce(failure).mockResolvedValueOnce([GUIDE]));

		// 骨架与内容互斥：错误出现即面板已不在 pending。
		expect(await screen.findByText("Couldn't load this folder.")).toBeDefined();
		expect(warnings).toEqual([[expect.any(String), failure]]);

		await userEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("guide.md")).toBeDefined();
		expect(screen.queryByText("Couldn't load this folder.")).toBeNull();
	});

	it("clears the error once the user leaves the folder", async () => {
		captureWarnings();
		renderInsideDocs(vi.fn<ListDir>().mockRejectedValueOnce(new Error("listDir failed")));
		expect(await screen.findByText("Couldn't load this folder.")).toBeDefined();

		await userEvent.click(screen.getByRole("button", { name: "Team KB" }));
		expect(await screen.findByText("docs")).toBeDefined();
		expect(screen.queryByText("Couldn't load this folder.")).toBeNull();
	});
});
