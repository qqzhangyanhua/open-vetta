// @vitest-environment jsdom
import { activeSessionAtom, browserUrlByWorkspaceAtom, activityPanelOpenAtom } from "@shared/store/atoms";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider } from "jotai";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubscriptionUsage } from "@/shared/agent-accounts-ipc";
import project from "@/shared/i18n/locales/en/project.json";
import { SubscriptionUsageBar } from "./SubscriptionUsageBar";

const route = vi.hoisted(() => ({ tab: "" }));
function navigate({ params }: { params: { tab: string } }) {
	route.tab = params.tab;
}
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { project } } });

function reading(percent: number, account = "Work"): SubscriptionUsage {
	return {
		status: "ok",
		account,
		plan: "Plus",
		updatedAt: Date.now(),
		windows: [
			{ period: "weekly", usedPercent: percent, resetsAt: Date.now() + 3600_000 },
			{ period: "fiveHour", usedPercent: 89, resetsAt: null },
		],
	};
}

function setup() {
	const store = createStore();
	const getSubscriptionUsage = vi.fn<() => Promise<SubscriptionUsage>>().mockResolvedValue(reading(22));
	let changed = () => {};
	const onChanged = (callback: () => void) => {
		changed = callback;
		return () => {
			changed = () => {};
		};
	};
	const requests: unknown[][] = [];
	vi.stubGlobal("vetta", {
		agentAccounts: {
			getSubscriptionUsage: (...input: unknown[]) => {
				requests.push(input);
				return getSubscriptionUsage();
			},
			onChanged,
		},
	});
	const mount = () =>
		render(
			<Provider store={store}>
				<I18nextProvider i18n={i18n}>
					<SubscriptionUsageBar />
				</I18nextProvider>
			</Provider>,
		);
	return { store, requests, getSubscriptionUsage, mount, changed: () => changed() };
}

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("subscription usage", () => {
	it("selects providers, expands reset windows, refreshes history and opens account management", async () => {
		const user = userEvent.setup();
		const { requests, getSubscriptionUsage, mount } = setup();
		mount();
		const trigger = screen.getByRole("button", { name: "Subscription usage" });
		await user.click(trigger);
		const panel = within(screen.getByRole("dialog"));
		expect(panel.getAllByRole("switch")).toHaveLength(5);
		expect(requests).toEqual([]);
		await user.click(panel.getByRole("switch", { name: "Codex" }));
		await user.click(panel.getByRole("button", { name: "Done" }));
		expect(await panel.findByText("22%")).toBeTruthy();
		expect(trigger.textContent).toContain("22%");
		// 底栏只放图标和百分比，窗口类型收进 tooltip。
		expect(trigger.textContent).not.toContain("Week");
		expect(within(trigger).getByTitle("Codex · Week")).toBeTruthy();
		expect(panel.getByText(/Resets in/)).toBeTruthy();
		await user.click(panel.getByRole("button", { name: /Codex/ }));
		expect(panel.getByText("Work")).toBeTruthy();
		expect(panel.getByRole("meter", { name: "5h" }).getAttribute("aria-valuenow")).toBe("89");
		getSubscriptionUsage.mockResolvedValue(reading(34));
		await user.click(panel.getByRole("button", { name: "Refresh subscription usage" }));
		await waitFor(() => expect(trigger.textContent).toContain("34%"));
		await user.click(panel.getByText("Usage details and history"));
		expect(panel.getByText(/Week 22%/)).toBeTruthy();
		expect(panel.getByText(/Week 34%/)).toBeTruthy();
		await user.click(panel.getByRole("button", { name: "Manage accounts" }));
		expect(route.tab).toBe("agentAccounts");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("keeps the successful provider visible during a partial failure and recovers on retry", async () => {
		const user = userEvent.setup();
		localStorage.setItem("vetta.subscription-providers.v1", '["codex","claude","other"]');
		const { getSubscriptionUsage, mount } = setup();
		getSubscriptionUsage.mockRejectedValueOnce(new Error("internal details"));
		mount();
		await user.click(screen.getByRole("button", { name: "Subscription usage" }));
		const panel = within(screen.getByRole("dialog"));
		expect(await panel.findByText("Unable to load. Try refreshing.")).toBeTruthy();
		expect(await panel.findByText("22%")).toBeTruthy();
		expect(screen.queryByText("internal details")).toBeNull();
		getSubscriptionUsage.mockResolvedValue(reading(0));
		await user.click(panel.getByRole("button", { name: "Refresh subscription usage" }));
		await waitFor(() => expect(panel.getAllByText("0%")).toHaveLength(2));
		await user.click(panel.getByRole("button", { name: "Choose providers" }));
		await user.click(panel.getByRole("switch", { name: "Claude" }));
		await user.click(panel.getByRole("button", { name: "Done" }));
		expect(panel.queryByRole("button", { name: /Claude/ })).toBeNull();
	});

	it("guides browser sign-in from a conversation and shows the dashboard quota after refresh", async () => {
		localStorage.setItem("vetta.subscription-providers.v1", '["cursor"]');
		const { store, getSubscriptionUsage, mount } = setup();
		const user = userEvent.setup();
		getSubscriptionUsage.mockResolvedValueOnce({ status: "login" });
		mount();
		const trigger = screen.getByRole("button", { name: "Subscription usage" });
		await user.click(trigger);
		expect(await screen.findByText("Sign in and refresh")).toBeTruthy();
		expect(screen.getByText(/Open this panel in a conversation/)).toBeTruthy();
		act(() => store.set(activeSessionAtom, { cwd: "/project", sessionPath: "s", runtimeId: "r" }));
		await user.click(screen.getByRole("button", { name: "Sign in to Cursor" }));
		expect(store.get(activityPanelOpenAtom)).toBe(true);
		expect(store.get(browserUrlByWorkspaceAtom).get("/project")).toBe("https://cursor.com/dashboard");
		// 底栏没有刷新按钮，登录后在弹窗里刷新。
		expect(screen.queryByRole("button", { name: "Refresh subscription usage" })).toBeNull();
		await user.click(trigger);
		await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Refresh subscription usage" }));
		await waitFor(() => expect(trigger.textContent).toContain("22%"));
	});

	it("suspends polling while hidden and drops pending refreshes on unmount", async () => {
		localStorage.setItem("vetta.subscription-providers.v1", '["codex"]');
		vi.useFakeTimers();
		const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
		const { requests, mount } = setup();
		const mounted = mount();
		await act(() => vi.advanceTimersByTimeAsync(300110));
		expect(requests).toEqual([]);
		hidden.mockReturnValue(false);
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await act(() => vi.advanceTimersByTimeAsync(110));
		expect(screen.getByRole("button", { name: "Subscription usage" }).textContent).toContain("22%");
		hidden.mockReturnValue(true);
		await act(() => vi.advanceTimersByTimeAsync(300110));
		mounted.unmount();
		hidden.mockReturnValue(false);
		document.dispatchEvent(new Event("visibilitychange"));
		await act(() => vi.advanceTimersByTimeAsync(300110));
		expect(requests).toEqual([["codex", null, "main"]]);
	});

	it("waits for paint and discards late responses after routing changes and account switches", async () => {
		localStorage.setItem("vetta.subscription-providers.v1", '["codex"]');
		vi.useFakeTimers();
		const { store, requests, getSubscriptionUsage, mount, changed } = setup();
		let resolve!: (result: SubscriptionUsage) => void;
		getSubscriptionUsage.mockImplementationOnce(
			() =>
				new Promise((done) => {
					resolve = done;
				}),
		);
		mount();
		const trigger = screen.getByRole("button", { name: "Subscription usage" });
		expect(trigger.textContent).toContain("—");
		expect(requests).toEqual([]);
		await act(() => vi.advanceTimersByTimeAsync(110));
		act(() => store.set(activeSessionAtom, { cwd: "/work", sessionPath: "p", runtimeId: "r" }));
		await act(() => vi.advanceTimersByTimeAsync(110));
		expect(requests.at(-1)).toEqual(["codex", "/work", "main"]);
		await act(async () => resolve(reading(90, "Old")));
		expect(trigger.textContent).toContain("22%");
		expect(trigger.textContent).not.toContain("90%");
		getSubscriptionUsage.mockResolvedValue(reading(42, "New"));
		act(changed);
		expect(trigger.textContent).not.toContain("22%");
		await act(() => vi.advanceTimersByTimeAsync(110));
		expect(trigger.textContent).toContain("42%");
		getSubscriptionUsage.mockResolvedValue(reading(57, "New"));
		await act(() => vi.advanceTimersByTimeAsync(300110));
		expect(trigger.textContent).toContain("57%");
	});
});
