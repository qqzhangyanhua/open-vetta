// @vitest-environment jsdom

import projectZh from "@/shared/i18n/locales/zh/project.json";
import { recordNavigationHistoryVisitAtom } from "@shared/store/navigation-history-atoms";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider } from "jotai";
import type { JSX } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SidebarHistoryButtons } from "./SidebarHistoryButtons";

const testI18n = createInstance();
await testI18n.init({ lng: "zh", fallbackLng: "zh", resources: { zh: { project: projectZh } } });

beforeEach(() => {
	Object.defineProperty(window, "scrollTo", { configurable: true, value: () => undefined });
});

afterEach(() => {
	cleanup();
});

describe("SidebarHistoryButtons", () => {
	it("steps back and forward across sessions and routes via the top-bar buttons", async () => {
		const user = userEvent.setup();
		const store = createStore();
		const openedSessions: Array<{ readonly cwd: string; readonly sessionPath?: string }> = [];

		const rootRoute = createRootRoute({
			component: function Root(): JSX.Element {
				return (
					<div>
						<SidebarHistoryButtons
							onOpenSession={async (cwd, sessionPath) => {
								openedSessions.push({ cwd, sessionPath });
							}}
						/>
						<Outlet />
					</div>
				);
			},
		});
		const indexRoute = createRoute({
			getParentRoute: () => rootRoute,
			path: "/",
			component: () => <div>chat-page</div>,
		});
		const abilitiesRoute = createRoute({
			getParentRoute: () => rootRoute,
			path: "/abilities",
			component: () => <div>abilities-page</div>,
		});
		const routeTree = rootRoute.addChildren([indexRoute, abilitiesRoute]);
		const router = createRouter({
			routeTree,
			history: createMemoryHistory({ initialEntries: ["/"] }),
		});

		render(
			<I18nextProvider i18n={testI18n}>
				<Provider store={store}>
					<RouterProvider router={router} />
				</Provider>
			</I18nextProvider>,
		);

		const backButton = (await screen.findByRole("button", { name: "后退" })) as HTMLButtonElement;
		const forwardButton = screen.getByRole("button", { name: "前进" }) as HTMLButtonElement;

		expect(backButton.disabled).toBe(true);
		expect(forwardButton.disabled).toBe(true);

		// 记录连续浏览：会话 A -> 会话 B -> /abilities。
		act(() => {
			store.set(recordNavigationHistoryVisitAtom, { kind: "session", cwd: "/repo", sessionPath: "/s/a.jsonl" });
			store.set(recordNavigationHistoryVisitAtom, { kind: "session", cwd: "/repo", sessionPath: "/s/b.jsonl" });
			store.set(recordNavigationHistoryVisitAtom, { kind: "route", href: "/abilities" });
		});

		expect(backButton.disabled).toBe(false);
		expect(forwardButton.disabled).toBe(true);

		// 点一次后退：切回会话 B。
		await user.click(backButton);
		expect(openedSessions).toEqual([{ cwd: "/repo", sessionPath: "/s/b.jsonl" }]);
		expect(backButton.disabled).toBe(false);
		expect(forwardButton.disabled).toBe(false);

		// 再点一次后退：切回会话 A，后退按钮禁用。
		await user.click(backButton);
		expect(openedSessions).toEqual([
			{ cwd: "/repo", sessionPath: "/s/b.jsonl" },
			{ cwd: "/repo", sessionPath: "/s/a.jsonl" },
		]);
		expect(backButton.disabled).toBe(true);
		expect(forwardButton.disabled).toBe(false);

		// 连续前进两次：回到会话 B，再回到 /abilities 视图。
		await user.click(forwardButton);
		expect(openedSessions.at(-1)).toEqual({ cwd: "/repo", sessionPath: "/s/b.jsonl" });

		await user.click(forwardButton);
		await waitFor(() => {
			expect(screen.getByText("abilities-page")).toBeTruthy();
		});
		expect(forwardButton.disabled).toBe(true);
	});
});
