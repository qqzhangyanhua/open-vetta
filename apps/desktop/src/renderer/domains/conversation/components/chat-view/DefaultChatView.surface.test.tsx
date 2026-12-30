// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { DefaultChatView } from "./DefaultChatView";

const workspace = { id: "conversation:test", cwd: null, runtimeIds: [] };

vi.mock("@domains/activity-panel/components/ActivityPanel", () => ({
	ActivityPanel: () => createElement("aside", { "data-testid": "activity-panel" }),
	CurrentScenarioActivityPanel: () => createElement("aside", { "data-testid": "activity-panel" }),
}));

vi.mock("@domains/bottom-panel/components/BottomPanelHost", () => ({
	BottomPanelHost: ({ fill }: { fill?: boolean }) =>
		createElement("section", {
			"data-testid": "bottom-panel",
			"data-fill": fill ? "true" : "false",
		}),
}));

vi.mock("../ChatExportHost", () => ({
	ChatExportHost: () => null,
}));

describe("DefaultChatView external terminal surface", () => {
	it("keeps both the bottom panel and activity panel mounted when Grok fills the main area", () => {
		const { rerender } = render(
			<DefaultChatView messages={[]} workspace={workspace} workSurface={null}>
				<div data-testid="message-list" />
			</DefaultChatView>,
		);
		const panel = screen.getByTestId("bottom-panel");
		const activityPanel = screen.getByTestId("activity-panel");
		expect(panel.getAttribute("data-fill")).toBe("false");

		rerender(
			<DefaultChatView surface="external-terminal" messages={[]} workspace={workspace} workSurface={null}>
				{null}
			</DefaultChatView>,
		);
		expect(screen.getByTestId("bottom-panel")).toBe(panel);
		expect(panel.getAttribute("data-fill")).toBe("true");
		expect(screen.queryByTestId("input-bar")).toBeNull();
		expect(screen.getByTestId("activity-panel")).toBe(activityPanel);
	});

	it("keeps the conversation feed mounted but hidden when toggling to external-terminal and back", () => {
		const { rerender } = render(
			<DefaultChatView surface="conversation" messages={[]} workspace={workspace} workSurface={null}>
				<div data-testid="message-list" />
			</DefaultChatView>,
		);
		const feedNode = screen.getByTestId("message-list");
		expect(feedNode.closest("[hidden]")).toBeNull();

		rerender(
			<DefaultChatView surface="external-terminal" messages={[]} workspace={workspace} workSurface={null}>
				<div data-testid="message-list" />
			</DefaultChatView>,
		);
		expect(screen.getByTestId("message-list")).toBe(feedNode);
		expect(feedNode.closest("[hidden]")).not.toBeNull();

		rerender(
			<DefaultChatView surface="conversation" messages={[]} workspace={workspace} workSurface={null}>
				<div data-testid="message-list" />
			</DefaultChatView>,
		);
		expect(screen.getByTestId("message-list")).toBe(feedNode);
		expect(feedNode.closest("[hidden]")).toBeNull();
	});

	it("reserves full overlay header inset on the terminal column while keeping activity panel aligned in external-terminal mode", () => {
		const { container, rerender } = render(
			<DefaultChatView surface="conversation" messages={[]} workspace={workspace} workSurface={null}>
				<div data-testid="message-list" />
			</DefaultChatView>,
		);
		const panel = screen.getByTestId("bottom-panel");
		const column = panel.parentElement;
		const row = column?.parentElement;
		expect(column?.className).toContain("[[data-header-overlay=true]_&]:-mt-11");
		expect(row?.className).toContain("[[data-header-overlay=true]_&]:pt-11");

		rerender(
			<DefaultChatView surface="external-terminal" messages={[]} workspace={workspace} workSurface={null}>
				<div data-testid="message-list" />
			</DefaultChatView>,
		);
		const externalColumn = screen.getByTestId("bottom-panel").parentElement;
		const externalRow = externalColumn?.parentElement;
		expect(externalColumn?.className).not.toContain("-mt-11");
		expect(externalColumn?.className).toContain("[[data-header-overlay=true]_&]:pt-2");
		expect(externalRow?.className).toContain("[[data-header-overlay=true]_&]:pt-11");
		expect(container).toBeTruthy();
	});
});
