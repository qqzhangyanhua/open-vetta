// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	activityPanelOpenAtom,
	activityPanelTabByProjectAtom,
	browserUrlByWorkspaceAtom,
	filePreviewAtom,
	inlineFilePreviewAtom,
	linkOpenTargetAtom,
	toastsAtom,
} from "@shared/store/atoms";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createStore, getDefaultStore, Provider } from "jotai";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindPluginFileExplorerHost } from "../../plugins/runtime/plugin-file-explorer-host";
import type { TerminalLinkActivateHandler } from "./terminal-links";
import { useTerminalLinkAction, type UseTerminalLinkActionOptions } from "./useTerminalLinkAction";

function mountAction(options: UseTerminalLinkActionOptions, store = createStore()) {
	let currentAction: TerminalLinkActivateHandler = () => undefined;
	function Harness(): JSX.Element {
		currentAction = useTerminalLinkAction(options);
		return <div />;
	}
	const rendered = render(
		<Provider store={store}>
			<Harness />
		</Provider>,
	);
	return {
		store,
		activate: (...args: Parameters<TerminalLinkActivateHandler>) => currentAction(...args),
		...rendered,
	};
}

beforeEach(async () => {
	initI18n();
	await i18n.changeLanguage("zh");
	getDefaultStore().set(toastsAtom, []);
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		value: () => ({
			matches: false,
			media: "",
			onchange: null,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
			addListener: () => undefined,
			removeListener: () => undefined,
			dispatchEvent: () => false,
		}),
	});
});

afterEach(() => {
	cleanup();
	getDefaultStore().set(toastsAtom, []);
});

describe("useTerminalLinkAction", () => {
	it("opens an existing workspace file in the right ActivityPanel preview and reveals it in the file tree", async () => {
		const revealed: string[] = [];
		const hostHandle = bindPluginFileExplorerHost({
			getWorkspaceRoot: () => ({ name: "open-vetta", path: "/work/open-vetta" }),
			getSelection: () => [],
			reveal: async (path) => {
				revealed.push(path);
			},
			refresh: async () => undefined,
		});

		const existing = new Set([
			"/work/open-vetta/docs/plugins.md",
			"/work/open-vetta/apps/shared/util.ts",
		]);
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				fs: {
					stat: async (filePath: string) =>
						existing.has(filePath) ? { size: 128, modifiedAt: 1, createdAt: 1 } : null,
				},
				shell: { openExternal: async () => undefined },
			},
		});

		const store = createStore();
		store.set(activityPanelOpenAtom, false);
		const { activate } = mountAction(
			{
				cwd: "/work/open-vetta/apps/web",
				workspaceCwd: "/work/open-vetta",
				workspaceId: "ws:open-vetta",
			},
			store,
		);

		try {
			// 点击工作区子目录终端里的相对路径 `../shared/util.ts` -> 解析到项目内并打开右侧活动面板文件预览。
			act(() => {
				activate({ kind: "file", path: "../shared/util.ts", line: 12 }, {});
			});

			await waitFor(() => {
				expect(store.get(activityPanelOpenAtom)).toBe(true);
				expect(store.get(activityPanelTabByProjectAtom).get("ws:open-vetta")).toBe("file");
				expect(store.get(inlineFilePreviewAtom)).toEqual({
					name: "util.ts",
					path: "/work/open-vetta/apps/shared/util.ts",
				});
			});
			expect(revealed).toEqual(["/work/open-vetta/apps/shared/util.ts"]);

			// 点击 OSC 8 绝对路径 `file:///work/open-vetta/docs/plugins.md` 同样在右侧活动面板内嵌预览。
			act(() => {
				activate({ kind: "file", path: "/work/open-vetta/docs/plugins.md" }, {});
			});
			await waitFor(() => {
				expect(store.get(inlineFilePreviewAtom)).toEqual({
					name: "plugins.md",
					path: "/work/open-vetta/docs/plugins.md",
				});
			});
			expect(revealed).toEqual([
				"/work/open-vetta/apps/shared/util.ts",
				"/work/open-vetta/docs/plugins.md",
			]);
		} finally {
			hostHandle.dispose();
		}
	});

	it("shows a warning toast instead of opening a broken preview when a workspace file does not exist", async () => {
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				fs: { stat: async () => null },
				shell: { openExternal: async () => undefined },
			},
		});

		const store = createStore();
		store.set(activityPanelOpenAtom, false);
		const { activate } = mountAction(
			{
				cwd: "/work/open-vetta",
				workspaceCwd: "/work/open-vetta",
				workspaceId: "/work/open-vetta",
			},
			store,
		);

		act(() => {
			activate({ kind: "file", path: "src/missing.ts" }, {});
		});

		await waitFor(() => {
			const toasts = getDefaultStore().get(toastsAtom);
			expect(toasts).toHaveLength(1);
			expect(toasts[0]?.variant).toBe("warning");
			expect(toasts[0]?.message).toContain("/work/open-vetta/src/missing.ts");
		});
		expect(store.get(activityPanelOpenAtom)).toBe(false);
		expect(store.get(inlineFilePreviewAtom)).toBeNull();
	});

	it("opens out-of-workspace files in the global preview dialog without triggering workspace stat restrictions", () => {
		let statCalled = false;
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				fs: {
					stat: async () => {
						statCalled = true;
						throw new Error("outside project");
					},
				},
				shell: { openExternal: async () => undefined },
			},
		});

		const store = createStore();
		const { activate } = mountAction(
			{
				cwd: "/work/open-vetta",
				workspaceCwd: "/work/open-vetta",
				workspaceId: "/work/open-vetta",
			},
			store,
		);

		act(() => {
			activate({ kind: "file", path: "/Users/dev/.vetta/config.json" }, {});
		});

		expect(statCalled).toBe(false);
		expect(store.get(filePreviewAtom)).toEqual({
			name: "config.json",
			path: "/Users/dev/.vetta/config.json",
		});
	});

	it("routes HTTP(S) URLs via linkOpenTargetAtom with Alt+Click inversion", () => {
		const externalOpened: string[] = [];
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				shell: {
					openExternal: async (url: string) => {
						externalOpened.push(url);
					},
				},
			},
		});

		const store = createStore();
		store.set(linkOpenTargetAtom, "builtin");
		const { activate } = mountAction(
			{
				cwd: "/work/open-vetta",
				workspaceCwd: "/work/open-vetta",
				workspaceId: "ws:open-vetta",
			},
			store,
		);

		// 默认 builtin：打开右侧内置浏览器标签页。
		act(() => {
			activate({ kind: "url", url: "https://example.com/guide" }, { alternate: false });
		});
		expect(store.get(activityPanelOpenAtom)).toBe(true);
		expect(store.get(activityPanelTabByProjectAtom).get("ws:open-vetta")).toBe("browser");
		expect(store.get(browserUrlByWorkspaceAtom).get("ws:open-vetta")).toBe("https://example.com/guide");
		expect(externalOpened).toEqual([]);

		// Alt+Click 反转目标：改走系统外部浏览器。
		act(() => {
			activate({ kind: "url", url: "https://example.com/external" }, { alternate: true });
		});
		expect(externalOpened).toEqual(["https://example.com/external"]);
	});
});
