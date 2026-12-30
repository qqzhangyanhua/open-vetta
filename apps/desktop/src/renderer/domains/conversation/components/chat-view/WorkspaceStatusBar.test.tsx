// @vitest-environment jsdom

import {
	activityPanelOpenAtom,
	activityPanelTabByProjectAtom,
	backgroundTasksBySessionAtom,
	contextUsageAtom,
	todoItemsBySessionAtom,
} from "@shared/store/atoms";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance } from "i18next";
import { createStore, Provider } from "jotai";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import chatZh from "@/shared/i18n/locales/zh/chat.json";
import { WorkspaceStatusBar } from "./WorkspaceStatusBar";

const testI18n = createInstance();
await testI18n.init({ lng: "zh", fallbackLng: "zh", resources: { zh: { chat: chatZh } } });

const WORKSPACE = {
	id: "/work/open-vetta",
	cwd: "/work/open-vetta",
	runtimeIds: ["rt-1"],
};

beforeEach(() => {
	vi.stubGlobal("vetta", {
		localPorts: {
			listAdvertisedUrls: async () => [],
			onAdvertisedUrlsChanged: () => () => undefined,
		},
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("WorkspaceStatusBar", () => {
	it("stays hidden when idle and opens corresponding activity tabs when ports, tasks, todos, or context usage appear", async () => {
		const user = userEvent.setup();
		let advertisedListeners: Array<() => void> = [];
		let advertisedUrls: Array<{
			url: string;
			origin: string;
			host: string;
			hostKind: "loopback";
			protocol: "http";
			port: number;
			cwd: string;
			sourceKind: "terminal";
			sourceId: string;
			lastSeenAt: number;
		}> = [];

		vi.stubGlobal("vetta", {
			localPorts: {
				listAdvertisedUrls: async () => advertisedUrls,
				onAdvertisedUrlsChanged: (listener: () => void) => {
					advertisedListeners.push(listener);
					return () => {
						advertisedListeners = advertisedListeners.filter((item) => item !== listener);
					};
				},
			},
		});

		const store = createStore();
		render(
			<I18nextProvider i18n={testI18n}>
				<Provider store={store}>
					<WorkspaceStatusBar workspace={WORKSPACE} surface="conversation" />
				</Provider>
			</I18nextProvider>,
		);

		// 空闲态不渲染状态条，避免增加多余横线。
		expect(document.querySelector('[data-workspace-status-bar="true"]')).toBeNull();

		// 产生端口、运行中任务、待办和上下文用量后，状态条出现。
		advertisedUrls = [
			{
				url: "http://localhost:5173",
				origin: "http://localhost:5173",
				host: "localhost",
				hostKind: "loopback",
				protocol: "http",
				port: 5173,
				cwd: "/work/open-vetta",
				sourceKind: "terminal",
				sourceId: "term-1",
				lastSeenAt: 1,
			},
		];
		act(() => {
			store.set(
				backgroundTasksBySessionAtom,
				new Map([
					[
						"rt-1",
						[
							{
								id: "bg-1",
								command: "bun run dev",
								cwd: "/work/open-vetta",
								status: "running",
								outputFile: "/tmp/bg-1.log",
								exitCode: undefined,
								startedAt: 1,
								tail: "",
							},
						],
					],
				]),
			);
			store.set(
				todoItemsBySessionAtom,
				new Map([
					[
						"rt-1",
						[
							{ id: 1, content: "A", status: "done" },
							{ id: 2, content: "B", status: "pending" },
						],
					],
				]),
			);
			store.set(contextUsageAtom, { percent: 42, contextTokens: 84_000, contextWindow: 200_000 });
			for (const listener of advertisedListeners) listener();
		});

		const portsBtn = await screen.findByRole("button", { name: "1 个活跃端口" });
		const tasksBtn = screen.getByRole("button", { name: "1 个运行中任务" });
		const todosBtn = screen.getByRole("button", { name: "待办 1/2" });
		expect(document.querySelector('[data-status-item="context"]')?.textContent).toBe("42%");

		await user.click(portsBtn);
		expect(store.get(activityPanelOpenAtom)).toBe(true);
		expect(store.get(activityPanelTabByProjectAtom).get(WORKSPACE.id)).toBe("ports");

		await user.click(tasksBtn);
		expect(store.get(activityPanelTabByProjectAtom).get(WORKSPACE.id)).toBe("background-tasks");

		await user.click(todosBtn);
		expect(store.get(activityPanelTabByProjectAtom).get(WORKSPACE.id)).toBe("todo");

		await user.click(screen.getByRole("button", { name: "open-vetta" }));
		await waitFor(() => {
			expect(store.get(activityPanelTabByProjectAtom).get(WORKSPACE.id)).toBe("file");
		});
	});
});
