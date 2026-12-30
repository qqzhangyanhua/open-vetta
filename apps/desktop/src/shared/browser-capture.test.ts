import { describe, expect, it } from "vitest";
import { browserCaptureSchema, buildBrowserCaptureContext, parseBrowserCaptureContext } from "./browser-capture";

const capture = {
	version: 1,
	id: "capture-1",
	imagePath: process.platform === "win32" ? "C:/work/page.png" : "/work/page.png",
	url: "http://localhost:3000/",
	title: "Preview",
	mode: "element",
	width: 1200,
	height: 800,
	viewport: { width: 600, height: 400 },
	rect: { x: 20, y: 30, width: 100, height: 40 },
	element: { tag: "button", text: "Save", locator: "#save" },
	note: "Move this button",
};

describe("browser screenshot context", () => {
	it("preserves each image's note and selection across a prompt context round trip", () => {
		const first = browserCaptureSchema.parse(capture);
		const second = browserCaptureSchema.parse({ ...capture, id: "capture-2", note: "", mode: "region" });
		const context = buildBrowserCaptureContext([first, second], "user-1");
		expect(parseBrowserCaptureContext(context.metadata)).toEqual({ messageId: "user-1", captures: [first, second] });
		expect(context.content).toContain("Move this button");
		expect(context.content).toContain("Screenshot 2");
	});

	it("round-trips Design Mode DOM, computed CSS, accessibility, and component hints while escaping angle brackets", () => {
		const richCapture = browserCaptureSchema.parse({
			...capture,
			element: {
				tag: "button",
				text: "Upgrade plan",
				locator: "section#pricing > div.plan-card:nth-of-type(2) > button.cta",
				cssClasses: "cta flex items-center gap-2 rounded-lg",
				ancestorPath: ["main", "section#pricing", "div.plan-card"],
				componentHint: "PricingCard",
				accessibility: { role: "button", name: "Upgrade plan", expanded: false },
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
					backgroundColor: "rgb(15, 23, 42)",
					borderRadius: "8px",
					fontFamily: "Inter, sans-serif",
					fontSize: "14px",
					fontWeight: "600",
					lineHeight: "20px",
				},
				htmlSnippet: '<button class="cta" data-component="PricingCard"><span>Upgrade plan</span></button>',
			},
		});
		const context = buildBrowserCaptureContext([richCapture], "user-design");
		expect(parseBrowserCaptureContext(context.metadata)).toEqual({
			messageId: "user-design",
			captures: [richCapture],
		});
		expect(context.content).toContain("PricingCard");
		expect(context.content).toContain("\\u003cbutton class=");
		expect(context.content).not.toContain("<button");
	});

	it("rejects selections outside the captured viewport and invalid dimensions", () => {
		expect(
			browserCaptureSchema.safeParse({ ...capture, rect: { x: 590, y: 0, width: 100, height: 40 } }).success,
		).toBe(false);
		expect(browserCaptureSchema.safeParse({ ...capture, width: 0 }).success).toBe(false);
		expect(parseBrowserCaptureContext({ version: 99, captures: [capture] })).toBeNull();
	});
});
