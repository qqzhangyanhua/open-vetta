// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	BottomPanelPillsView,
	BottomPanelTabStripView,
	type BottomPanelTabStatus,
} from "./BottomPanelView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function tab(status: BottomPanelTabStatus) {
	return { tabId: "terminal-1", label: "终端", status } as const;
}

describe("底部面板状态展示", () => {
	it("tab 条不再根据实例忙闲状态显示圆点", () => {
		const render = (status: BottomPanelTabStatus) =>
			renderToStaticMarkup(
				<BottomPanelTabStripView
					tabs={[tab(status)]}
					activeTabId="terminal-1"
					onSelect={() => {}}
					onClose={() => {}}
					labels={{ tablist: "底部面板", close: "关闭" }}
				/>,
			);

		expect(render("active")).toBe(render("idle"));
		expect(render("active")).not.toContain("data-status");
	});

	it("折叠 pill 不再根据实例忙闲状态显示圆点", () => {
		const render = (status: BottomPanelTabStatus) =>
			renderToStaticMarkup(
				<BottomPanelPillsView
					pills={[tab(status)]}
					onSelect={() => {}}
					labels={{ group: "底部面板" }}
				/>,
			);

		expect(render("active")).toBe(render("idle"));
		expect(render("active")).not.toContain("data-status");
	});
});

describe("底部面板标签关闭交互与窄分屏布局", () => {
	it("激活标签的关闭按钮常显且不被窄分屏裁出视口，支持中键关闭与右键菜单", () => {
		const closed: string[] = [];
		const contextMenus: Array<{ tabId: string; x: number; y: number }> = [];
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			act(() => {
				root.render(
					<BottomPanelTabStripView
						tabs={[{ tabId: "ext-1", label: "外部调用 · open-vetta", status: "idle" }]}
						activeTabId="ext-1"
						onSelect={() => {}}
						onClose={(tabId) => closed.push(tabId)}
						onTabContextMenu={(tabId, point) => contextMenus.push({ tabId, x: point.x, y: point.y })}
						labels={{ tablist: "底部面板", close: "关闭" }}
					/>,
				);
			});

			const pill = host.querySelector<HTMLElement>('[role="presentation"]');
			const tabButton = host.querySelector<HTMLButtonElement>('[role="tab"]');
			const closeButton = host.querySelector<HTMLButtonElement>('button[aria-label="关闭: 外部调用 · open-vetta"]');
			expect(pill).not.toBeNull();
			expect(tabButton?.title).toBe("外部调用 · open-vetta");
			expect(closeButton).not.toBeNull();

			// 窄分屏下标签可收缩截断，不写死 shrink-0 把关闭键顶出 overflow 容器。
			expect(pill?.className).not.toContain("shrink-0");
			expect(pill?.className).toContain("min-w-0");
			expect(pill?.className).toContain("max-w-full");

			// 激活标签关闭键始终可见且自身不收缩。
			expect(closeButton?.className).toContain("opacity-100");
			expect(closeButton?.className).not.toContain("opacity-0");
			expect(closeButton?.className).toContain("shrink-0");

			// 中键点击直接关闭标签。
			act(() => {
				pill?.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
			});
			expect(closed).toEqual(["ext-1"]);

			// 右键点击派发坐标供宿主弹出上下文菜单。
			act(() => {
				pill?.dispatchEvent(
					new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 64 }),
				);
			});
			expect(contextMenus).toEqual([{ tabId: "ext-1", x: 120, y: 64 }]);
		} finally {
			act(() => root.unmount());
			host.remove();
		}
	});
});
