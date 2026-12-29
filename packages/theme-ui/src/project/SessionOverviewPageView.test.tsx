// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionOverviewTab } from "./SessionOverviewChrome";
import {
	type SessionOverviewGroupView,
	SessionOverviewPageView,
	type SessionOverviewPageViewProps,
} from "./SessionOverviewPageView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
	if (root) act(() => root?.unmount());
	container?.remove();
	root = undefined;
	container = undefined;
});

const labels: SessionOverviewPageViewProps["labels"] = {
	title: "Session Overview",
	subtitle: "Sessions in progress",
	active: "Active",
	running: "Working",
	waiting: "Needs you",
	loading: "Loading sessions",
	loadingMore: (count) => `Loading ${count} more`,
	emptyTitle: "Nothing in progress",
	emptyHint: "Sessions show up here",
};

const alpha: SessionOverviewGroupView = {
	key: "project:/w/alpha",
	label: "alpha",
	rows: [
		{ path: "/s/ok.jsonl", title: "Refactor", status: "running", statusLabel: "Running", detail: "2m", disabled: false },
		{
			path: "/s/locked.jsonl",
			title: "Locked",
			status: "unread",
			statusLabel: "Just finished",
			detail: "Cannot be opened",
			disabled: true,
		},
	],
};

const TAB_ITEMS = [
	{ key: "active", label: "In progress" },
	{ key: "completed", label: "Completed" },
] as const;

function renderView(overrides: Partial<SessionOverviewPageViewProps> = {}) {
	const opened: string[] = [];
	const filtered: string[] = [];
	const switched: SessionOverviewTab[] = [];
	const base: SessionOverviewPageViewProps = {
		labels,
		tabs: { items: TAB_ITEMS, value: "active", onChange: (tab) => switched.push(tab) },
		counts: { active: 0, running: 0, waiting: 0 },
		filters: [],
		activeFilter: "all",
		onFilterChange: (key) => filtered.push(key),
		groups: [],
		pendingCount: 0,
		onOpenSession: (path) => opened.push(path),
	};
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	const host = container;
	const show = (next: Partial<SessionOverviewPageViewProps>) =>
		act(() => root?.render(<SessionOverviewPageView {...base} {...next} />));
	show(overrides);
	return {
		opened,
		filtered,
		switched,
		rerender: show,
		status: () => host.querySelector('[role="status"]')?.textContent ?? null,
		text: () => host.textContent ?? "",
		button: (name: string) => {
			const match = [...host.querySelectorAll("button")].find((button) => button.textContent?.startsWith(name));
			if (!match) throw new Error(`no button ${name}`);
			return match;
		},
		buttonCount: () => host.querySelectorAll("button").length,
	};
}

describe("SessionOverviewPageView", () => {
	it("shows loading until the first sessions arrive, then the list with a note for the rest", () => {
		const view = renderView({ pendingCount: 2 });
		expect(view.status()).toBe("Loading sessions");
		expect(view.text()).not.toContain("Nothing in progress");

		view.rerender({ groups: [alpha], pendingCount: 1, counts: { active: 2, running: 1, waiting: 0 } });
		expect(view.status()).toBe("Loading 1 more");
		expect(view.button("Refactor").textContent).toContain("Running");
	});

	it("says nothing is in progress when there is nothing to show or load", () => {
		const view = renderView();
		expect(view.text()).toContain("Nothing in progress");
		expect(view.status()).toBeNull();
	});

	it("opens a session on click but not one that cannot be opened", () => {
		const view = renderView({ groups: [alpha] });

		act(() => view.button("Refactor").click());
		act(() => view.button("Locked").click());

		expect(view.opened).toEqual(["/s/ok.jsonl"]);
		expect(view.button("Locked").disabled).toBe(true);
	});

	it("offers the source filter only when there is more than one source", () => {
		const view = renderView({ groups: [alpha] });
		// 只有「进行中 / 已完成」切换和各行。
		expect(view.buttonCount()).toBe(TAB_ITEMS.length + alpha.rows.length);

		view.rerender({
			groups: [alpha],
			filters: [
				{ key: "all", label: "All", count: 3 },
				{ key: alpha.key, label: "alpha", count: 2 },
				{ key: "project:/w/beta", label: "beta", count: 1 },
			],
		});
		act(() => view.button("alpha").click());
		expect(view.filtered).toEqual([alpha.key]);
	});

	it("switches to the completed tab", () => {
		const view = renderView();

		act(() => view.button("Completed").click());

		expect(view.switched).toEqual(["completed"]);
	});
});
