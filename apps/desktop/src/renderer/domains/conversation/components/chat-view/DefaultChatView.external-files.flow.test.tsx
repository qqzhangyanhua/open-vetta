// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	activityPanelOpenAtom,
	bottomPanelStateAtomFamily,
	currentScenarioAtom,
	dispatchBottomPanelAtomFamily,
	type FsEntry,
	inlineFilePreviewContextReadonlyAtom,
	mountedActivityWorkspacesAtom,
} from "@shared/store/atoms";
import { createActivityWorkspace } from "@shared/workspace/activity-workspace";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatHeaderActions } from "@vetta-org/theme-ui/chat";
import { createStore, Provider, useAtom } from "jotai";
import type { JSX, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DefaultChatView } from "./DefaultChatView";

// jsdom has no layout; replace only the virtualizer viewport boundary.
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

vi.mock("motion/react", () => {
	const motion = new Proxy(
		{},
		{ get: () => ({ children }: { children?: ReactNode }) => <div>{children}</div> },
	);
	return {
		AnimatePresence: ({ children }: { children?: ReactNode }) => children,
		LayoutGroup: ({ children }: { children?: ReactNode }) => children,
		motion,
		useReducedMotion: () => true,
	};
});

vi.mock("@domains/file-explorer/services/rasterize-app-file-icon", () => ({
	cacheAppFileDragIcons: async () => undefined,
}));

vi.mock("@domains/bottom-panel/builtins/external-invocation-terminal-pool", () => ({
	attachExternalInvocationTerminal: () => ({
		clear: () => undefined,
		refit: () => undefined,
		focus: () => undefined,
		update: () => undefined,
		detach: () => undefined,
	}),
	releaseExternalInvocationTerminal: () => undefined,
}));

vi.mock("@domains/file-preview/components/FilePreviewView", () => ({
	FilePreviewView: ({ ctx }: { ctx: { items: readonly { name: string; path: string }[]; index: number } }) => (
		<div data-testid="file-preview">{ctx.items[ctx.index]?.path}</div>
	),
	usePreviewNav: () => ({ goPrev: () => undefined, goNext: () => undefined }),
}));

vi.mock("../ChatExportHost", () => ({
	ChatExportHost: () => null,
}));

class NoopResizeObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}

const ROOT_CWD = "/work/open-vetta";
const SCOPE = { key: "/sessions/codex.jsonl", cwd: ROOT_CWD, scenario: "project" as const };
const WORKSPACE = createActivityWorkspace(ROOT_CWD, ROOT_CWD, []);

const DIRECTORY_ENTRIES: Record<string, FsEntry[]> = {
	[ROOT_CWD]: [
		{ name: "src", path: `${ROOT_CWD}/src`, isDirectory: true, size: 0, modifiedAt: 0 },
		{ name: "AGENTS.md", path: `${ROOT_CWD}/AGENTS.md`, isDirectory: false, size: 120, modifiedAt: 0 },
	],
	[`${ROOT_CWD}/src`]: [
		{ name: "index.ts", path: `${ROOT_CWD}/src/index.ts`, isDirectory: false, size: 64, modifiedAt: 0 },
	],
};

function ExternalTerminalHarness(): JSX.Element {
	const [panelOpen, setPanelOpen] = useAtom(activityPanelOpenAtom);
	return (
		<div data-header-overlay="true">
			<ChatHeaderActions.Panel
				title={panelOpen ? "关闭面板" : "打开面板"}
				open={panelOpen}
				onClick={() => setPanelOpen((open) => !open)}
			/>
			<DefaultChatView surface="external-terminal" messages={[]} workspace={WORKSPACE} workSurface={SCOPE}>
				<div data-testid="message-list" />
			</DefaultChatView>
		</div>
	);
}

beforeEach(async () => {
	vi.stubGlobal("ResizeObserver", NoopResizeObserver);
	vi.stubGlobal("matchMedia", (query: string) => ({
		matches: query.includes("prefers-reduced-motion"),
		media: query,
		onchange: null,
		addListener: () => undefined,
		removeListener: () => undefined,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		dispatchEvent: () => false,
	}));
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
	HTMLElement.prototype.hasPointerCapture = () => false;
	HTMLElement.prototype.scrollIntoView = () => undefined;
	const storage = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		clear: () => storage.clear(),
		getItem: (key: string) => storage.get(key) ?? null,
		removeItem: (key: string) => void storage.delete(key),
		setItem: (key: string, value: string) => void storage.set(key, value),
	});
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			fs: {
				readDir: vi.fn(async (dir: string) => DIRECTORY_ENTRIES[dir] ?? []),
				watchDir: vi.fn(async () => undefined),
				unwatchDir: vi.fn(async () => undefined),
				onDirChanged: () => () => undefined,
			},
			terminal: {
				capabilities: async () => ({ localPty: false, unavailableReason: "no pty in test" }),
			},
			ssh: {
				listPortForwards: async () => [],
				onPortForwardsChanged: () => () => undefined,
			},
			localPorts: {
				listAdvertisedUrls: async () => [],
				onAdvertisedUrlsChanged: () => () => undefined,
			},
		},
	});
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("外部智能体全屏终端下查看项目目录文件", () => {
	it("点右上角面板开关后展开右侧文件树，可展开子目录并点选文件预览，关闭后终端恢复铺满", async () => {
		const user = userEvent.setup();
		const store = createStore();
		store.set(currentScenarioAtom, "project");
		store.set(activityPanelOpenAtom, false);
		store.set(dispatchBottomPanelAtomFamily(SCOPE.key), { type: "set-filled", filled: true });

		render(
			<Provider store={store}>
				<ExternalTerminalHarness />
			</Provider>,
		);

		// 即使面板未展开，外部终端工作区也应登记到活动面板挂载表，确保 Git/插件等按钮能打开右侧面板。
		await waitFor(() => {
			expect(store.get(mountedActivityWorkspacesAtom)).toEqual(
				expect.arrayContaining([expect.objectContaining({ id: ROOT_CWD, cwd: ROOT_CWD })]),
			);
		});

		const terminalRoot = document.querySelector<HTMLElement>("[data-bottom-panel-root]");
		expect(terminalRoot).not.toBeNull();
		expect(terminalRoot?.className).toContain("[[data-header-overlay=true]_&]:-mr-2");

		// 用户点击右上角活动面板按钮打开文件树。
		await user.click(screen.getByRole("button", { name: "打开面板" }));
		expect(store.get(activityPanelOpenAtom)).toBe(true);

		// 右侧文件树列出当前项目根目录内容；外部终端仍在位且收成不越界的卡片形态。
		expect(await screen.findByText("AGENTS.md", {}, { timeout: 5_000 })).toBeTruthy();
		expect(screen.getByText("src")).toBeTruthy();
		expect(document.querySelector<HTMLElement>("[data-bottom-panel-root]")?.className).not.toContain("-mr-2");

		// 用户展开子目录并点选文件查看预览。
		await user.click(screen.getByText("src"));
		const nestedFile = await screen.findByText("index.ts");
		await user.click(nestedFile);

		await waitFor(() => {
			const preview = store.get(inlineFilePreviewContextReadonlyAtom);
			expect(preview?.items[preview.index]?.path).toBe(`${ROOT_CWD}/src/index.ts`);
		});
		expect(await screen.findByTestId("file-preview")).toHaveProperty("textContent", `${ROOT_CWD}/src/index.ts`);

		// 再次点击面板按钮收起后，外部终端保持同一实例且恢复铺满边距。
		await user.click(screen.getByRole("button", { name: "关闭面板" }));
		expect(store.get(activityPanelOpenAtom)).toBe(false);
		expect(document.querySelector<HTMLElement>("[data-bottom-panel-root]")).toBe(terminalRoot);
		expect(terminalRoot?.className).toContain("[[data-header-overlay=true]_&]:-mr-2");
		expect(store.get(bottomPanelStateAtomFamily(SCOPE.key)).filled).toBe(true);
	});
});
