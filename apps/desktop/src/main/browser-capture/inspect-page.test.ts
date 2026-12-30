// @vitest-environment jsdom
import type { WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ webContents: { fromId: () => undefined } }));

import { BrowserCaptureService, inspectPage } from "./capture-service";

function stubRect(el: Element, rect: { x: number; y: number; width: number; height: number }): void {
	const domRect = {
		x: rect.x,
		y: rect.y,
		left: rect.x,
		top: rect.y,
		right: rect.x + rect.width,
		bottom: rect.y + rect.height,
		width: rect.width,
		height: rect.height,
		toJSON: () => rect,
	} as DOMRect;
	el.getBoundingClientRect = () => domRect;
	el.getClientRects = () => [domRect] as unknown as DOMRectList;
}

afterEach(() => {
	document.body.innerHTML = "";
	vi.restoreAllMocks();
});

describe("inspectPage isolated-world Design Mode extraction", () => {
	it("runs self-contained via BrowserCaptureService.inspect and extracts selector, ancestor path, computed CSS, accessibility, and component hints", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
		Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
		document.title = "Billing Dashboard";

		document.body.innerHTML = `
			<main class="shell">
				<section id="pricing" data-component="PricingSection">
					<div class="plan-card">Basic</div>
					<div class="plan-card featured">
						<button
							class="cta-primary flex items-center"
							aria-expanded="false"
							style="display: flex; flex-direction: row; gap: 8px; padding: 10px 16px; border-radius: 10px; font-size: 14px; font-weight: 600; color: rgb(255, 255, 255); background-color: rgb(17, 24, 39);"
						>
							<span class="label">Upgrade Now</span>
						</button>
					</div>
				</section>
			</main>
		`;

		const main = document.querySelector("main")!;
		const section = document.querySelector("#pricing")!;
		const card = document.querySelectorAll(".plan-card")[1]!;
		const button = card.querySelector("button")!;
		const label = button.querySelector(".label")!;

		stubRect(main, { x: 0, y: 0, width: 1200, height: 700 });
		stubRect(section, { x: 20, y: 20, width: 900, height: 500 });
		stubRect(card, { x: 300, y: 40, width: 320, height: 240 });
		stubRect(button, { x: 320, y: 200, width: 160, height: 40 });
		stubRect(label, { x: 340, y: 210, width: 100, height: 20 });

		document.elementFromPoint = () => label;

		const owner = {} as WebContents;
		const guest = {
			hostWebContents: owner,
			isDestroyed: () => false,
			getType: () => "webview",
			executeJavaScriptInIsolatedWorld: async (_worldId: number, scripts: Array<{ code: string }>) => {
				// Execute the exact stringified code in a fresh Function scope with zero module closures.
				return new Function(`return ${scripts[0]!.code}`)();
			},
		} as unknown as WebContents;

		const service = new BrowserCaptureService(owner, () => guest);
		const result = await service.inspect(7, { x: 350, y: 215 });

		expect(result.title).toBe("Billing Dashboard");
		expect(result.viewport).toEqual({ width: 1280, height: 800 });
		expect(result.elements.length).toBeGreaterThanOrEqual(3);

		const pickedButton = result.elements[0]!;
		expect(pickedButton.rect).toEqual({ x: 320, y: 200, width: 160, height: 40 });
		expect(pickedButton.element).toMatchObject({
			tag: "button",
			text: "Upgrade Now",
			locator: "#pricing > div.plan-card.featured:nth-of-type(2) > button.cta-primary.flex",
			cssClasses: "cta-primary flex items-center",
			ancestorPath: ["main.shell", "section#pricing", "div.plan-card.featured"],
			componentHint: "PricingSection",
			accessibility: {
				role: "button",
				name: "Upgrade Now",
				expanded: false,
			},
		});
		expect(pickedButton.element.computedStyles).toMatchObject({
			display: "flex",
			flexDirection: "row",
			gap: "8px",
			padding: "10px 16px",
			borderRadius: "10px",
			fontSize: "14px",
			fontWeight: "600",
			color: "rgb(255, 255, 255)",
			backgroundColor: "rgb(17, 24, 39)",
		});
		expect(pickedButton.element.htmlSnippet).toContain('<button class="cta-primary flex items-center"');
		expect(pickedButton.element.htmlSnippet).toContain('<span class="label">Upgrade Now</span>');
	});

	it("redacts secret query parameters, strips input values and scripts, and pierces Shadow DOM", () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
		Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });

		const host = document.createElement("custom-card");
		host.setAttribute("data-slot", "auth-card");
		document.body.appendChild(host);
		stubRect(host, { x: 10, y: 10, width: 400, height: 200 });

		const shadow = host.attachShadow({ mode: "open" });
		shadow.innerHTML = `
			<div class="auth-box">
				<script>window.__SECRET__ = "do-not-leak";</script>
				<input type="password" name="passwd" placeholder="Enter password" value="hunter2-top-secret" />
				<a class="oauth-link" href="https://auth.example.com/callback?access_token=tok_live_999&redirect=/app">Continue</a>
				<img alt="Avatar" src="data:image/png;base64,AAAA" />
			</div>
		`;
		const authBox = shadow.querySelector(".auth-box")!;
		stubRect(authBox, { x: 20, y: 20, width: 360, height: 160 });

		document.elementFromPoint = () => host;
		shadow.elementFromPoint = () => authBox;

		const result = inspectPage(30, 30);
		const target = result.elements[0]!;
		expect(target.element.tag).toBe("div");
		expect(target.element.ancestorPath).toEqual(['custom-card[data-slot="auth-card"]']);
		expect(target.element.componentHint).toBe("slot:auth-card");

		const snippet = target.element.htmlSnippet ?? "";
		expect(snippet).not.toContain("hunter2-top-secret");
		expect(snippet).not.toContain("do-not-leak");
		expect(snippet).not.toContain("tok_live_999");
		expect(snippet).toContain("access_token=%5BREDACTED%5D");
		expect(snippet).toContain('src="[data-url]"');

		// Expanding to parent crosses the ShadowRoot boundary back to custom-card.
		expect(result.elements[1]?.element.tag).toBe("custom-card");
	});
});
