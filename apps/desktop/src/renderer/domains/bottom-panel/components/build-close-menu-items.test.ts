import { describe, expect, it } from "vitest";
import { buildBottomPanelCloseMenuItems } from "./build-close-menu-items";

const labels = {
	closeTab: "关闭标签",
	closeOtherTabs: "关闭其他标签",
	closePane: "关闭当前分屏",
	closeOtherPanes: "关闭其他分屏",
	closeFinished: (count: number) => `关闭已结束 (${count})`,
	closeAll: "关闭全部",
} as const;

function makeRecorder() {
	const events: string[] = [];
	return {
		events,
		handlers: {
			onCloseTab: (tabId: string) => events.push(`close-tab:${tabId}`),
			onCloseOtherTabs: (keepTabId: string) => events.push(`close-other-tabs:${keepTabId}`),
			onClosePane: () => events.push("close-pane"),
			onCloseOtherPanes: () => events.push("close-other-panes"),
			onCloseFinished: () => events.push("close-finished"),
			onCloseAll: () => events.push("close-all"),
		},
	};
}

describe("buildBottomPanelCloseMenuItems", () => {
	it("单分屏单标签时仅返回关闭标签（供右键菜单使用）", () => {
		const { handlers } = makeRecorder();
		const items = buildBottomPanelCloseMenuItems({
			targetTabId: "t1",
			leafTabCount: 1,
			leafCount: 1,
			totalTabCount: 1,
			finishedCount: 0,
			labels,
			...handlers,
		});

		expect(items.map((item) => item.id)).toEqual(["close-tab"]);
	});

	it("多分屏且每格单标签（含 1 个运行中 + 4 个已结束）时去重关闭标签并提供一键清理项", () => {
		const { handlers } = makeRecorder();
		const items = buildBottomPanelCloseMenuItems({
			targetTabId: "grok-1",
			leafTabCount: 1,
			leafCount: 5,
			totalTabCount: 5,
			finishedCount: 4,
			labels,
			...handlers,
		});

		expect(items.map((item) => item.id)).toEqual([
			"close-pane",
			"close-other-panes",
			"sep-all",
			"close-finished",
			"close-all",
		]);
		const finishedItem = items.find((item) => item.kind === "item" && item.id === "close-finished");
		expect(finishedItem && finishedItem.kind === "item" ? finishedItem.label : "").toBe("关闭已结束 (4)");
	});

	it("全部标签都已结束时省略与关闭全部等价的关闭已结束", () => {
		const { handlers } = makeRecorder();
		const items = buildBottomPanelCloseMenuItems({
			targetTabId: "done-1",
			leafTabCount: 1,
			leafCount: 4,
			totalTabCount: 4,
			finishedCount: 4,
			labels,
			...handlers,
		});

		expect(items.map((item) => item.id)).toEqual(["close-pane", "close-other-panes", "sep-all", "close-all"]);
	});

	it("单分屏多标签时不出现分屏级选项，只展示标签级与全部关闭", () => {
		const { handlers } = makeRecorder();
		const items = buildBottomPanelCloseMenuItems({
			targetTabId: "t2",
			leafTabCount: 3,
			leafCount: 1,
			totalTabCount: 3,
			finishedCount: 1,
			labels,
			...handlers,
		});

		expect(items.map((item) => item.id)).toEqual([
			"close-tab",
			"close-other-tabs",
			"sep-all",
			"close-finished",
			"close-all",
		]);
	});

	it("多分屏且本格多标签时展示完整分层菜单并正确派发回调", () => {
		const { events, handlers } = makeRecorder();
		const items = buildBottomPanelCloseMenuItems({
			targetTabId: "t2",
			leafTabCount: 2,
			leafCount: 3,
			totalTabCount: 4,
			finishedCount: 2,
			labels,
			...handlers,
		});

		expect(items.map((item) => item.id)).toEqual([
			"close-tab",
			"close-other-tabs",
			"sep-pane",
			"close-pane",
			"close-other-panes",
			"sep-all",
			"close-finished",
			"close-all",
		]);

		for (const item of items) {
			if (item.kind === "item") item.onSelect();
		}
		expect(events).toEqual([
			"close-tab:t2",
			"close-other-tabs:t2",
			"close-pane",
			"close-other-panes",
			"close-finished",
			"close-all",
		]);
	});
});
