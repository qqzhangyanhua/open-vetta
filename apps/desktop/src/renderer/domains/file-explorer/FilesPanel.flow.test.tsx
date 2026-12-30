// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	defaultConversationCwdAtom,
	type FsEntry,
	inlineFilePreviewContextReadonlyAtom,
	pluginFileExplorerDecorationProvidersAtom,
} from "@shared/store/atoms";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FilesPanel } from "./components/FilesPanel";

vi.mock("react-virtuoso", async () => {
	const React = await import("react");
	return {
		Virtuoso: React.forwardRef(function Viewport(
			props: { data: { key: string }[]; itemContent: (index: number, item: { key: string }) => ReactNode },
			ref,
		) {
			React.useImperativeHandle(ref, () => ({ scrollIntoView() {} }));
			return (
				<>
					{props.data.map((item, index) => (
						<div key={item.key}>{props.itemContent(index, item)}</div>
					))}
				</>
			);
		}),
	};
});

vi.mock("./services/rasterize-app-file-icon", () => ({
	cacheAppFileDragIcons: async () => undefined,
}));

const ROOT = "/work/open-vetta";

const ROOT_ENTRIES: FsEntry[] = [
	{ name: ".cache", path: `${ROOT}/.cache`, isDirectory: true, size: 0, modifiedAt: 0 },
	{ name: "apps", path: `${ROOT}/apps`, isDirectory: true, size: 0, modifiedAt: 0 },
	{ name: "README.md", path: `${ROOT}/README.md`, isDirectory: false, size: 120, modifiedAt: 0 },
];

const RECURSIVE_REFS = [
	{ name: "apps", path: `${ROOT}/apps`, relativePath: "apps", isDirectory: true },
	{ name: "desktop", path: `${ROOT}/apps/desktop`, relativePath: "apps/desktop", isDirectory: true },
	{
		name: "BottomPanelHost.tsx",
		path: `${ROOT}/apps/desktop/BottomPanelHost.tsx`,
		relativePath: "apps/desktop/BottomPanelHost.tsx",
		isDirectory: false,
	},
	{ name: "README.md", path: `${ROOT}/README.md`, relativePath: "README.md", isDirectory: false },
];

beforeEach(async () => {
	HTMLElement.prototype.hasPointerCapture = () => false;
	HTMLElement.prototype.scrollIntoView = () => undefined;
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			fs: {
				readDir: vi.fn(async (dir: string) => (dir === ROOT ? ROOT_ENTRIES : [])),
				listFilesRecursive: vi.fn(async () => RECURSIVE_REFS),
				watchDir: vi.fn(async () => undefined),
				unwatchDir: vi.fn(async () => undefined),
				onDirChanged: () => () => undefined,
			},
		},
	});
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => cleanup());

describe("FilesPanel 项目名头部、树内快速筛选与 Git 装饰", () => {
	it("头部展示当前项目目录名，支持展开搜索框定位未展开深层文件并点选预览，Escape 退出恢复原树", async () => {
		const user = userEvent.setup();
		const store = createStore();
		store.set(defaultConversationCwdAtom, "/home/.vetta/conversation");
		store.set(pluginFileExplorerDecorationProvidersAtom, [
			{
				pluginId: "git",
				providerId: "git:status",
				id: "git:status",
				provideDecoration: (entry) => {
					if (entry.path === `${ROOT}/apps` || entry.path === `${ROOT}/apps/desktop/BottomPanelHost.tsx`) {
						return { badge: "M", color: "warning", tooltip: "已修改" };
					}
					if (entry.path === `${ROOT}/.cache`) {
						return { color: "muted", faded: true, tooltip: "已忽略" };
					}
					return null;
				},
			},
		]);

		render(
			<Provider store={store}>
				<FilesPanel cwd={ROOT} />
			</Provider>,
		);

		// 头部直接展示当前项目目录名（非泛泛的「项目文件」），悬浮提示完整路径。
		const heading = await screen.findByText("open-vetta");
		expect(heading.getAttribute("title")).toBe(ROOT);
		expect(screen.queryByText("项目文件")).toBeNull();

		// 根目录文件树已加载并带上 Git 装饰（apps 显示 M，.cache 灰显）。
		await screen.findByText("README.md");
		const appsRow = document.querySelector<HTMLElement>(`[data-file-path="${ROOT}/apps"]`)!;
		expect(appsRow.textContent).toContain("M");
		const cacheRow = document.querySelector<HTMLElement>(`[data-file-path="${ROOT}/.cache"]`)!;
		expect(cacheRow.querySelector(".opacity-60")).not.toBeNull();

		// 打开树内筛选并搜索未展开子目录中的深层文件。
		await user.click(screen.getByRole("button", { name: "筛选文件" }));
		const searchInput = screen.getByRole("searchbox", { name: "筛选文件" });
		await user.type(searchInput, "BottomPanel");

		// 自动展开祖先目录并显示匹配文件（带 Git M 徽标），过滤掉不相关的 README.md。
		const matchedFile = await screen.findByText("BottomPanelHost.tsx");
		expect(screen.queryByText("README.md")).toBeNull();
		expect(
			document.querySelector<HTMLElement>(`[data-file-path="${ROOT}/apps/desktop/BottomPanelHost.tsx"]`)?.textContent,
		).toContain("M");

		// 点击筛选结果文件可直接打开内嵌预览。
		await user.click(matchedFile);
		await waitFor(() => {
			const preview = store.get(inlineFilePreviewContextReadonlyAtom);
			expect(preview?.items[preview.index]?.path).toBe(`${ROOT}/apps/desktop/BottomPanelHost.tsx`);
		});

		// 无匹配时展示空态提示。
		await user.clear(searchInput);
		await user.type(searchInput, "does-not-exist-xyz");
		expect(await screen.findByText("没有匹配的文件")).toBeTruthy();

		// 按 Escape 清空并收起搜索框，恢复原始根目录视图。
		await user.keyboard("{Escape}");
		await user.keyboard("{Escape}");
		expect(screen.queryByRole("searchbox", { name: "筛选文件" })).toBeNull();
		expect(await screen.findByText("README.md")).toBeTruthy();
	});
});
