// @vitest-environment jsdom

import type { LocalAdvertisedUrl } from "@preload/api-types/local-ports";
import {
	activityPanelOpenAtom,
	backgroundTasksBySessionAtom,
	hiddenActivityTabsAtom,
	openUrlInActivityWorkspaceAtom,
	planModeStateBySessionAtom,
	todoItemsBySessionAtom,
} from "@shared/store/atoms";
import { createActivityWorkspace } from "@shared/workspace/activity-workspace";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityPanel } from "./ActivityPanel";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("motion/react", () => {
	const motion = new Proxy({}, { get: () => ({ children }: { children: ReactNode }) => <div>{children}</div> });
	return {
		AnimatePresence: ({ children }: { children: ReactNode }) => children,
		LayoutGroup: ({ children }: { children: ReactNode }) => children,
		motion,
		useReducedMotion: () => true,
	};
});
vi.mock("./file-tab/FileTabContent", () => ({ FileTabContent: () => <div>file body</div> }));

class NoopResizeObserver {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}

beforeEach(() => vi.stubGlobal("ResizeObserver", NoopResizeObserver));
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("activity panel tabs driven by live session state", () => {
	// 工作区对象在一次会话里是稳定的：tab 的出现只能靠各自的数据变化驱动，不能指望面板被外部重渲。
	const workspace = createActivityWorkspace("/work/project", "/work/project", ["runtime-1"]);

	it("adds the todo and plan tabs as soon as the running session produces them", () => {
		const store = createStore();
		store.set(activityPanelOpenAtom, true);
		render(
			<Provider store={store}>
				<ActivityPanel workspace={workspace} pluginScenario="project" />
			</Provider>,
		);
		expect(screen.queryByText("activityPanel.tabs.todo")).toBeNull();
		expect(screen.queryByText("activityPanel.tabs.plan")).toBeNull();

		act(() => {
			store.set(todoItemsBySessionAtom, new Map([["runtime-1", [{ id: 1, content: "Ship", status: "pending" }]]]));
			store.set(planModeStateBySessionAtom, {
				"runtime-1": { permissionMode: "default", plan: { content: "1. Ship", status: "approved", updatedAt: "t" } },
			});
		});
		expect(screen.queryByText("activityPanel.tabs.todo")).not.toBeNull();
		expect(screen.queryByText("activityPanel.tabs.plan")).not.toBeNull();

		act(() => store.set(todoItemsBySessionAtom, new Map()));
		expect(screen.queryByText("activityPanel.tabs.todo")).toBeNull();
		expect(screen.queryByText("activityPanel.tabs.plan")).not.toBeNull();
	});

	// 浏览器是常驻页签：即便还没有地址，栏上也要有入口，用户才能手输地址把浏览器打开。
	it("keeps the browser tab on the bar without a page", () => {
		const store = createStore();
		store.set(activityPanelOpenAtom, true);
		render(
			<Provider store={store}>
				<ActivityPanel workspace={workspace} pluginScenario="project" />
			</Provider>,
		);
		expect(screen.queryByText("browser.tab")).not.toBeNull();
	});

	// 用户把浏览器页签关掉后，点消息里的链接必须能把它带回来。
	it("brings a closed browser tab back when a link is opened", () => {
		const store = createStore();
		store.set(activityPanelOpenAtom, true);
		store.set(hiddenActivityTabsAtom, new Map([["/work/project", ["browser"]]]));
		render(
			<Provider store={store}>
				<ActivityPanel workspace={workspace} pluginScenario="project" />
			</Provider>,
		);
		expect(screen.queryAllByText("browser.tab")).toHaveLength(0);

		act(() => {
			store.set(openUrlInActivityWorkspaceAtom, { workspaceId: "/work/project", url: "https://example.com/a" });
		});
		expect(screen.queryAllByText("browser.tab").length).toBeGreaterThan(0);
	});

	// 本机项目与远程项目均展示端口页签：本机徽章反映当前项目嗅探到的服务数，远程徽章反映已转发数，无目录时隐藏。
	it("shows the ports tab for both local and remote projects with live badge counts, and hides it without a cwd", async () => {
		let advertised: LocalAdvertisedUrl[] = [];
		const advertisedListeners = new Set<() => void>();
		vi.stubGlobal(
			"window",
			Object.assign(globalThis.window, {
				vetta: {
					ssh: { listPortForwards: async () => [], onPortForwardsChanged: () => () => {} },
					localPorts: {
						listAdvertisedUrls: async () => advertised,
						onAdvertisedUrlsChanged: (listener: () => void) => {
							advertisedListeners.add(listener);
							return () => advertisedListeners.delete(listener);
						},
					},
				},
			}),
		);
		const store = createStore();
		store.set(activityPanelOpenAtom, true);
		render(
			<Provider store={store}>
				<ActivityPanel workspace={workspace} pluginScenario="project" />
			</Provider>,
		);
		expect(await screen.findByText("activityPanel.tabs.ports")).toBeTruthy();

		// 终端嗅探到 URL + 后台任务输出端口合并去重后反映在徽章上。
		act(() => {
			advertised = [
				{
					url: "http://localhost:5173",
					origin: "http://localhost:5173",
					host: "localhost",
					hostKind: "loopback",
					protocol: "http",
					port: 5173,
					cwd: "/work/project",
					sourceId: "term-1",
					sourceKind: "terminal",
					lastSeenAt: 1000,
				},
			];
			store.set(
				backgroundTasksBySessionAtom,
				new Map([
					[
						"runtime-1",
						[
							{
								id: "task-1",
								command: "bun run dev",
								cwd: "/work/project",
								status: "running",
								outputFile: "/tmp/out.log",
								exitCode: undefined,
								startedAt: 1000,
								tail: "http://localhost:5173/ and http://localhost:8000/",
							},
						],
					],
				]),
			);
			for (const listener of advertisedListeners) listener();
		});
		expect(await screen.findByText("2")).toBeTruthy();
		cleanup();

		const remoteCwd = "ssh://host-1/home/me/app";
		render(
			<Provider store={store}>
				<ActivityPanel
					workspace={createActivityWorkspace(remoteCwd, remoteCwd, ["runtime-1"])}
					pluginScenario="project"
				/>
			</Provider>,
		);
		expect(await screen.findByText("activityPanel.tabs.ports")).toBeTruthy();
		cleanup();

		render(
			<Provider store={store}>
				<ActivityPanel workspace={createActivityWorkspace("scratch", null, ["runtime-1"])} pluginScenario="project" />
			</Provider>,
		);
		expect(screen.queryByText("activityPanel.tabs.ports")).toBeNull();
	});
});
