// @vitest-environment jsdom
import { useConfirmDialogModel } from "@shared/hooks/useConfirmDialogModel";
import {
	knowledgeBasesAtom,
	knowledgeBrowsePathByBaseAtom,
	knowledgeFileStatusesAtom,
	knowledgeStatusesHydratedAtom,
} from "@shared/store/atoms";
import type { KnowledgeBase, KnowledgeFileStatus, KnowledgeNode } from "@shared/types/knowledge-base";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider, useAtomValue } from "jotai";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import common from "@/shared/i18n/locales/en/common.json";
import settings from "@/shared/i18n/locales/en/settings.json";
import { KnowledgeContentsPanel } from "./KnowledgeContentsPanel";

const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { settings, common } } });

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

interface KnowledgeWrites {
	deleteEntry?: (kbId: string, relPath: string) => Promise<void>;
	deleteWiki?: (kbId: string, relPaths: string[]) => Promise<void>;
	renameEntry?: (kbId: string, relPath: string, newName: string) => Promise<void>;
}

function baseWithFiles(names: Iterable<string>): KnowledgeBase {
	const nodes = [...names].map(
		(name): KnowledgeNode => ({ id: name, name, type: "file", size: 1, sourcePath: `/kb/${name}` }),
	);
	return { id: "kb", name: "Team KB", updatedAt: 0, isDefault: false, nodes };
}

/** 全局确认框的替身：状态与关闭语义走真实的 useConfirmDialogModel，只把外观换成最简的对话框。 */
function ConfirmDialogStub(): JSX.Element | null {
	const { state, onConfirm } = useConfirmDialogModel();
	return state ? (
		<div role="dialog" aria-label={state.title}>
			<p>{state.message}</p>
			<button type="button" onClick={onConfirm}>
				{state.confirmLabel}
			</button>
		</div>
	) : null;
}

/**
 * 用户停在库根。disk 是磁盘上库根的文件，list() 照它回报；
 * listed 是面板当前列出的文件，缺省与磁盘一致。
 */
function renderAtRoot(options: {
	disk: Set<string>;
	listed?: string[];
	statuses?: Record<string, KnowledgeFileStatus>;
	writes: KnowledgeWrites;
}): void {
	const statuses = options.statuses ?? {};
	vi.stubGlobal("vetta", {
		knowledge: {
			list: async () => [baseWithFiles(options.disk)],
			fileStatuses: async () => statuses,
			onStatusesChanged: () => () => {},
			...options.writes,
		},
	});
	const store = createStore();
	store.set(knowledgeBasesAtom, [baseWithFiles(options.listed ?? options.disk)]);
	store.set(knowledgeFileStatusesAtom, statuses);
	store.set(knowledgeStatusesHydratedAtom, true);
	render(
		<I18nextProvider i18n={i18n}>
			<Provider store={store}>
				<Panel />
				<ConfirmDialogStub />
			</Provider>
		</I18nextProvider>,
	);
}

async function confirmIn(dialogName: string, buttonName: string): Promise<void> {
	const dialog = screen.getByRole("dialog", { name: dialogName });
	await userEvent.click(within(dialog).getByRole("button", { name: buttonName }));
}

describe("KnowledgeContentsPanel when a write fails", () => {
	it("keeps deleting the rest of the selection after one item fails, then shows the first failure", async () => {
		const disk = new Set(["a.md", "b.md", "c.md"]);
		const deleteErrors: Record<string, string> = { "a.md": "EACCES: permission denied", "c.md": "c.md is busy" };
		renderAtRoot({
			disk,
			writes: {
				deleteEntry: async (_kbId, relPath) => {
					if (deleteErrors[relPath]) throw new Error(deleteErrors[relPath]);
					disk.delete(relPath);
				},
			},
		});

		const user = userEvent.setup();
		await user.click(screen.getByRole("button", { name: "a.md" }));
		await user.keyboard("{Control>}");
		await user.click(screen.getByRole("button", { name: "b.md" }));
		await user.click(screen.getByRole("button", { name: "c.md" }));
		await user.keyboard("{/Control}");
		fireEvent.contextMenu(screen.getByRole("button", { name: "c.md" }));
		await user.click(screen.getByRole("button", { name: "Delete 3 selected items" }));
		await confirmIn("Delete", "Delete");

		const failure = await screen.findByRole("dialog", { name: "Operation Failed" });
		expect(within(failure).getByText("EACCES: permission denied")).toBeDefined();
		expect(within(failure).getByRole("button", { name: "Got it" })).toBeDefined();
		expect(screen.queryByText("c.md is busy")).toBeNull();
		expect(screen.queryByRole("button", { name: "b.md" })).toBeNull();
		expect(screen.getByRole("button", { name: "a.md" })).toBeDefined();
		expect(screen.getByRole("button", { name: "c.md" })).toBeDefined();
	});

	it("shows why deleting a wiki failed", async () => {
		renderAtRoot({
			disk: new Set(["a.md"]),
			statuses: { "kb/a.md": { status: "processed", wikiPath: "/wiki/a.md" } },
			writes: {
				deleteWiki: async () => {
					throw new Error("wiki index is busy");
				},
			},
		});

		fireEvent.contextMenu(screen.getByRole("button", { name: "a.md" }));
		await userEvent.click(screen.getByRole("button", { name: "Delete wiki" }));
		await confirmIn("Delete wiki", "Delete wiki");

		const failure = await screen.findByRole("dialog", { name: "Operation Failed" });
		expect(within(failure).getByText("wiki index is busy")).toBeDefined();
	});

	it("shows why a rename failed and reloads the list from disk", async () => {
		renderAtRoot({
			// b.md 刚在 Finder 里放进来，面板还没刷新到它，改名因此撞名。
			disk: new Set(["a.md", "b.md"]),
			listed: ["a.md"],
			writes: {
				renameEntry: async (_kbId, _relPath, newName) => {
					throw new Error(`An item with this name already exists: ${newName}`);
				},
			},
		});

		fireEvent.contextMenu(screen.getByRole("button", { name: "a.md" }));
		await userEvent.click(screen.getByRole("button", { name: "Rename" }));
		const input = screen.getByRole("textbox");
		await userEvent.clear(input);
		await userEvent.type(input, "b.md{Enter}");

		const failure = await screen.findByRole("dialog", { name: "Operation Failed" });
		expect(within(failure).getByText("An item with this name already exists: b.md")).toBeDefined();
		expect(await screen.findByRole("button", { name: "b.md" })).toBeDefined();
	});

	it("shows only the reason when the failure comes back wrapped by Electron IPC", async () => {
		renderAtRoot({
			disk: new Set(["a.md", "b.md"]),
			listed: ["a.md"],
			writes: {
				// 主进程 handler 抛的错误经 Electron 转回渲染端时的真实格式。
				renameEntry: async (_kbId, _relPath, newName) => {
					throw new Error(
						`Error invoking remote method 'vetta:kb:rename-entry': Error: An item with this name already exists: ${newName}`,
					);
				},
			},
		});

		fireEvent.contextMenu(screen.getByRole("button", { name: "a.md" }));
		await userEvent.click(screen.getByRole("button", { name: "Rename" }));
		const input = screen.getByRole("textbox");
		await userEvent.clear(input);
		await userEvent.type(input, "b.md{Enter}");

		const failure = await screen.findByRole("dialog", { name: "Operation Failed" });
		expect(within(failure).getByText("An item with this name already exists: b.md")).toBeDefined();
	});
});
