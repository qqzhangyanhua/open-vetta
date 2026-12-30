// @vitest-environment jsdom
import { browserCapturesAtom } from "@shared/store/atoms";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserCaptureDraftCards } from "./BrowserCaptures";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const capture = {
	version: 1 as const,
	id: "shot",
	imagePath: "/cache/shot.png",
	title: "Home",
	url: "https://example.test",
	mode: "region" as const,
	width: 60,
	height: 40,
	viewport: { width: 60, height: 40 },
	rect: { x: 0, y: 0, width: 60, height: 40 },
	note: "Align the title",
};

beforeEach(() => {
	getDefaultStore().set(browserCapturesAtom, [capture]);
});
afterEach(() => {
	cleanup();
	getDefaultStore().set(browserCapturesAtom, []);
	vi.restoreAllMocks();
});

it.each(["browserCapture.cancel", "browserCapture.save"])(
	"关闭截图说明浮层（%s）后键盘焦点回到对应缩略图",
	async (closeLabel) => {
		render(<BrowserCaptureDraftCards />);
		const thumbnail = screen.getByTitle("Home");
		thumbnail.focus();
		fireEvent.click(thumbnail);
		expect(screen.getByRole("dialog")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: closeLabel }));

		expect(screen.queryByRole("dialog")).toBeNull();
		// Radix 在浮层卸载后的下一个任务里归还焦点。
		await waitFor(() => expect(document.activeElement).toBe(screen.getByTitle("Home")));
	},
);

it("在浮层里修改说明并保存后，草稿中的截图带上新说明", () => {
	render(<BrowserCaptureDraftCards />);
	fireEvent.click(screen.getByTitle("Home"));
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "Fix the header" } });
	fireEvent.click(screen.getByRole("button", { name: "browserCapture.save" }));

	expect(getDefaultStore().get(browserCapturesAtom)).toEqual([{ ...capture, note: "Fix the header" }]);
});

it("元素截图在浮层里展示选择器、组件线索、DOM 层级与计算样式，并支持一键复制选择器与 HTML", async () => {
	const user = userEvent.setup();
	const copied: string[] = [];
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => {
				copied.push(text);
			},
		},
	});

	getDefaultStore().set(browserCapturesAtom, [
		{
			...capture,
			mode: "element",
			element: {
				tag: "button",
				text: "Upgrade",
				locator: "#pricing > button.cta-primary",
				ancestorPath: ["main.shell", "section#pricing"],
				componentHint: "PricingCard",
				accessibility: { role: "button", name: "Upgrade" },
				computedStyles: {
					display: "flex",
					position: "relative",
					flexDirection: "row",
					gap: "8px",
					width: "140px",
					height: "36px",
					margin: "0px",
					padding: "8px 16px",
					color: "rgb(255, 255, 255)",
					backgroundColor: "rgb(17, 24, 39)",
					borderRadius: "8px",
					fontFamily: "Inter",
					fontSize: "14px",
					fontWeight: "600",
					lineHeight: "20px",
				},
				htmlSnippet: '<button class="cta-primary">Upgrade</button>',
			},
		},
	]);

	render(<BrowserCaptureDraftCards />);
	await user.click(screen.getByTitle("Home"));

	expect(screen.getByText("<button>")).toBeTruthy();
	expect(screen.getByText("PricingCard")).toBeTruthy();
	expect(screen.getByText("#pricing > button.cta-primary")).toBeTruthy();

	await user.click(screen.getByRole("button", { name: "browserCapture.copySelector" }));
	await user.click(screen.getByRole("button", { name: "browserCapture.copyHtml" }));
	expect(copied).toEqual([
		"#pricing > button.cta-primary",
		'<button class="cta-primary">Upgrade</button>',
	]);

	await user.click(screen.getByRole("button", { name: "browserCapture.inspectDom" }));
	expect(screen.getByText("main.shell › section#pricing")).toBeTruthy();
	expect(screen.getByText("flex · row · gap 8px")).toBeTruthy();
	expect(screen.getByText('<button class="cta-primary">Upgrade</button>')).toBeTruthy();
});
