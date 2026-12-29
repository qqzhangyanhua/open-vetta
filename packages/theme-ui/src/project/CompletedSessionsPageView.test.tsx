// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
	type CompletedSessionRowView,
	CompletedSessionsPageView,
	type CompletedSessionsPageViewProps,
} from "./CompletedSessionsPageView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
	if (root) act(() => root?.unmount());
	container?.remove();
	root = undefined;
	container = undefined;
});

const labels: CompletedSessionsPageViewProps["labels"] = {
	title: "Session Overview",
	subtitle: "Finished sessions",
	resume: "Resume",
	resumeWith: (agent, title) => `Resume ${title} with ${agent}`,
	showMore: "Show more",
	loading: "Loading sessions",
	emptyTitle: "No finished sessions",
	emptyHint: "Finished sessions show up here",
};

const grokRow: CompletedSessionRowView = {
	path: "/s/grok.jsonl",
	title: "Fix login",
	agentLabel: "Grok",
	detail: "alpha · 2d",
	disabled: false,
	resumable: true,
};

const viewOnlyRow: CompletedSessionRowView = {
	path: "/s/pi.jsonl",
	title: "Pi notes",
	agentLabel: "Pi",
	detail: "beta · 3d",
	disabled: false,
	resumable: false,
};

const lockedRow: CompletedSessionRowView = {
	path: "/s/locked.jsonl",
	title: "Locked",
	agentLabel: "penguin",
	detail: "Cannot be opened",
	disabled: true,
	resumable: false,
};

function renderView(overrides: Partial<CompletedSessionsPageViewProps> = {}) {
	const opened: string[] = [];
	const resumed: string[] = [];
	const filtered: string[] = [];
	let shownMore = 0;
	const base: CompletedSessionsPageViewProps = {
		labels,
		tabs: {
			items: [
				{ key: "active", label: "In progress" },
				{ key: "completed", label: "Completed" },
			],
			value: "completed",
			onChange: () => undefined,
		},
		filters: [],
		activeFilter: "all",
		onFilterChange: (key) => filtered.push(key),
		rows: [],
		hasMore: false,
		onShowMore: () => {
			shownMore += 1;
		},
		loading: false,
		onOpenSession: (path) => opened.push(path),
		onResumeSession: (path) => resumed.push(path),
	};
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	const host = container;
	const show = (next: Partial<CompletedSessionsPageViewProps>) =>
		act(() => root?.render(<CompletedSessionsPageView {...base} {...next} />));
	show(overrides);
	const buttons = () => [...host.querySelectorAll("button")];
	return {
		opened,
		resumed,
		filtered,
		shownMore: () => shownMore,
		rerender: show,
		status: () => host.querySelector('[role="status"]')?.textContent ?? null,
		text: () => host.textContent ?? "",
		button: (name: string) => {
			const match = buttons().find(
				(button) => button.getAttribute("aria-label") === name || button.textContent?.startsWith(name),
			);
			if (!match) throw new Error(`no button ${name}`);
			return match;
		},
		resumeButtons: () => buttons().filter((button) => button.textContent === "Resume"),
	};
}

describe("CompletedSessionsPageView", () => {
	it("opens a session from its row and resumes it with its agent from the button", () => {
		const view = renderView({ rows: [grokRow, viewOnlyRow] });

		act(() => view.button("Fix login").click());
		act(() => view.button("Resume Fix login with Grok").click());

		expect(view.opened).toEqual(["/s/grok.jsonl"]);
		expect(view.resumed).toEqual(["/s/grok.jsonl"]);
		expect(view.text()).toContain("Grok");
	});

	it("offers resume only where the agent can pick the session up, and keeps unopenable rows unclickable", () => {
		const view = renderView({ rows: [grokRow, viewOnlyRow, lockedRow] });

		expect(view.resumeButtons().map((button) => button.getAttribute("aria-label"))).toEqual([
			"Resume Fix login with Grok",
		]);
		act(() => view.button("Locked").click());
		expect(view.opened).toEqual([]);
		expect(view.button("Locked").disabled).toBe(true);
	});

	it("filters by agent and loads more on demand", () => {
		const view = renderView({
			rows: [grokRow],
			hasMore: true,
			filters: [
				{ key: "all", label: "All", count: 2 },
				{ key: "grok", label: "Grok", count: 1 },
				{ key: "pi", label: "Pi", count: 1 },
			],
		});

		act(() => view.button("Pi").click());
		act(() => view.button("Show more").click());

		expect(view.filtered).toEqual(["pi"]);
		expect(view.shownMore()).toBe(1);
	});

	it("shows loading until sessions arrive, keeps a note while more load, and says so when nothing is finished", () => {
		const view = renderView({ loading: true });
		expect(view.status()).toBe("Loading sessions");
		expect(view.text()).not.toContain("No finished sessions");

		view.rerender({ loading: true, rows: [grokRow] });
		expect(view.status()).toBe("Loading sessions");
		expect(view.text()).toContain("Fix login");

		view.rerender({ loading: false, rows: [] });
		expect(view.status()).toBeNull();
		expect(view.text()).toContain("No finished sessions");
	});
});
