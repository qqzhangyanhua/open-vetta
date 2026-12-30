// @vitest-environment jsdom

import { act, useState, type JSX } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TabBar, type TabBarItem } from "./TabBar";

const ITEMS: TabBarItem<string>[] = [
	{ key: "file", label: "文件", icon: "icon-[solar--folder-linear]" },
	{ key: "browser", label: "浏览器", icon: "icon-[solar--global-linear]" },
	{ key: "ports", label: "端口", icon: "icon-[solar--server-linear]", badge: 3 },
	{ key: "git", label: "Git", icon: "icon-[solar--branch-linear]", removable: true },
];

describe("TabBar compact mode", () => {
	let root: Root;
	let host: HTMLDivElement;
	let rowWidth = 420;
	let resizeCallbacks: Array<() => void> = [];

	beforeEach(() => {
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		rowWidth = 420;
		resizeCallbacks = [];

		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
			return this.getAttribute("role") === "tablist" ? rowWidth : 0;
		});
		vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
			if (this.hasAttribute("data-tab-badge")) return 14;
			if (this.parentElement?.dataset.tabbarMeasure === "full") {
				return this.dataset.tabkey === "browser" ? 96 : 84;
			}
			return 84;
		});
		vi.stubGlobal(
			"ResizeObserver",
			class {
				private readonly cb: () => void;
				constructor(cb: () => void) {
					this.cb = cb;
				}
				observe(): void {
					resizeCallbacks.push(this.cb);
				}
				disconnect(): void {}
				unobserve(): void {}
			},
		);
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			cb(0);
			return 1;
		});
		vi.stubGlobal("cancelAnimationFrame", () => undefined);

		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
	});

	afterEach(() => {
		act(() => root.unmount());
		host.remove();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	function triggerResize(nextWidth: number): void {
		rowWidth = nextWidth;
		act(() => {
			for (const cb of resizeCallbacks) cb();
		});
	}

	it("collapses inactive icon tabs at narrow widths, expands clicked tabs, overflows tail tabs if still crowded, and restores full labels when widened", () => {
		const overflowHistory: string[][] = [];
		const removedKeys: string[] = [];

		function Harness(): JSX.Element {
			const [active, setActive] = useState("file");
			return (
				<TabBar
					items={ITEMS}
					value={active}
					onChange={setActive}
					onRemove={(key) => removedKeys.push(key)}
					removeLabel="隐藏页签"
					onOverflowChange={(keys) => overflowHistory.push(keys)}
				/>
			);
		}

		act(() => {
			root.render(<Harness />);
		});

		const tablist = host.querySelector('[role="tablist"]')!;
		// 宽面板（avail = 420 - 32 = 388 >= 348）：所有页签展示完整标题，无紧凑态、无溢出。
		expect(tablist.getAttribute("data-tabbar-compact")).toBeNull();
		expect(overflowHistory.at(-1)).toEqual([]);
		expect(host.querySelector('[data-tabkey="browser"] [role="tab"]')?.textContent).toContain("浏览器");

		// 拖窄到常见 260px 活动面板（rowWidth = 240，avail = 208）：
		// 完整模式总宽 348 会溢出 2 个；紧凑模式总宽 84 + 32 + 48 + 32 = 196 <= 208，全部直接可见！
		triggerResize(240);
		expect(tablist.getAttribute("data-tabbar-compact")).toBe("true");
		expect(overflowHistory.at(-1)).toEqual([]);
		// 激活页签保留完整标题，非激活带图标页签收成紧凑图标态并保留 aria-label / title 与 badge。
		expect(host.querySelector('[data-tabkey="file"] [role="tab"]')?.textContent).toContain("文件");
		const browserTab = host.querySelector<HTMLButtonElement>('[data-tabkey="browser"] [role="tab"]');
		expect(browserTab?.getAttribute("aria-label")).toBe("浏览器");
		expect(browserTab?.getAttribute("title")).toBe("浏览器");
		expect(browserTab?.textContent).toBe("");
		// 紧凑态非激活页签仍保留 badge，不显示关闭按钮以免误点。
		const portsTab = host.querySelector<HTMLButtonElement>('[data-tabkey="ports"] [role="tab"]');
		expect(portsTab?.textContent).toBe("3");
		expect(host.querySelector('button[aria-label="隐藏页签: Git"]')).toBeNull();

		// 点击紧凑图标态的 Git 页签 -> Git 展开完整文字并露出关闭按钮，原激活页签文件收成紧凑图标。
		const gitTab = host.querySelector<HTMLButtonElement>('[data-tabkey="git"] [role="tab"]');
		act(() => {
			gitTab?.click();
		});
		expect(host.querySelector('[data-tabkey="git"] [role="tab"]')?.textContent).toContain("Git");
		const closeGitButton = host.querySelector<HTMLButtonElement>('button[aria-label="隐藏页签: Git"]');
		expect(closeGitButton).not.toBeNull();
		expect(host.querySelector('[data-tabkey="file"] [role="tab"]')?.getAttribute("aria-label")).toBe("文件");
		act(() => {
			closeGitButton?.click();
		});
		expect(removedKeys).toEqual(["git"]);

		// 继续收窄到极窄（rowWidth = 175，avail = 143）：紧凑态能放下 git(84) + file(32) = 116，剩余溢出。
		triggerResize(175);
		expect(tablist.getAttribute("data-tabbar-compact")).toBe("true");
		expect(overflowHistory.at(-1)).toEqual(["browser", "ports"]);

		// 重新拉宽回 420：恢复全文字模式，所有标签重新露出文字且无溢出。
		triggerResize(420);
		expect(tablist.getAttribute("data-tabbar-compact")).toBeNull();
		expect(overflowHistory.at(-1)).toEqual([]);
		expect(host.querySelector('[data-tabkey="file"] [role="tab"]')?.textContent).toContain("文件");
		expect(host.querySelector('[data-tabkey="browser"] [role="tab"]')?.textContent).toContain("浏览器");
	});
});
