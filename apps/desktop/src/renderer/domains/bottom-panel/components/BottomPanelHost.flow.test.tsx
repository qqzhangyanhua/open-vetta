// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	activityPanelOpenAtom,
	bottomPanelStateAtomFamily,
	collectBottomPanelLeaves,
	collectBottomPanelTabs,
	confirmDialogAtom,
	dispatchBottomPanelAtomFamily,
	EXTERNAL_INVOCATION_COMPONENT_ID,
	pluginBottomPanelsAtom,
	type RegisteredBottomPanel,
} from "@shared/store/atoms";
import { createStore, Provider, useAtomValue, useSetAtom } from "jotai";
import { type JSX, useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBottomPanelInstance } from "../registry/instance-context";
import { BottomPanelHost } from "./BottomPanelHost";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { exists: () => true } }),
}));

vi.mock("../builtins/external-invocation-terminal-pool", () => ({
	attachExternalInvocationTerminal: () => ({
		clear: () => undefined,
		refit: () => undefined,
		focus: () => undefined,
		update: () => undefined,
		detach: () => undefined,
	}),
	releaseExternalInvocationTerminal: () => undefined,
}));

/**
 * 用一个 fake 插件面板当被测组件，而不是内置终端：
 * 这条路径是生产代码里真实存在的（插件贡献池），不需要为测试开后门，
 * 也不用在 jsdom 里假造 xterm 与 PTY。
 */
function makePanel(overrides: Partial<RegisteredBottomPanel> = {}): RegisteredBottomPanel {
	return {
		pluginId: "demo",
		pluginName: "Demo 插件",
		panelId: "logs",
		label: "日志",
		component: DemoPanelBody,
		scope_use: ["project"],
		...overrides,
	};
}

/** 按实例记挂载次数：折叠不该重挂，重挂就意味着里面的进程被杀过一次。 */
let mountCounts: Record<string, number> = {};

function DemoPanelBody(): JSX.Element {
	const handle = useBottomPanelInstance();
	const tabId = handle.tabId;
	useEffect(() => {
		mountCounts[tabId] = (mountCounts[tabId] ?? 0) + 1;
	}, [tabId]);
	return (
		<div>
			<p>panel-body-{handle.tabId}</p>
			<button type="button" onClick={() => handle.setMeta({ label: "改过的名字", status: "active" })}>
				rename
			</button>
			<button
				type="button"
				onClick={() =>
					handle.setCloseGuard(async () => ({ title: "还在跑", message: "关掉会中断", confirmLabel: "仍然关闭" }))
				}
			>
				guard
			</button>
		</div>
	);
}

/** 把「右上角按钮」和「折叠 pill」这两个入口一起挂上，测的是用户真实走的路径。 */
function Harness(): JSX.Element {
	const state = useAtomValue(bottomPanelStateAtomFamily(SCOPE.key));
	const dispatch = useSetAtom(dispatchBottomPanelAtomFamily(SCOPE.key));
	const confirm = useAtomValue(confirmDialogAtom);
	return (
		<>
			<button type="button" onClick={() => dispatch({ type: "set-collapsed", collapsed: !state.collapsed })}>
				toggle-bottom-panel
			</button>
			<BottomPanelHost scope={SCOPE} />
			{confirm ? (
				<div role="dialog" aria-label={confirm.title}>
					<p>{confirm.message}</p>
					<button type="button" onClick={() => confirm.onConfirm(false)}>
						{confirm.confirmLabel ?? "confirm"}
					</button>
					<button type="button" onClick={() => confirm.onCancel?.()}>
						cancel
					</button>
				</div>
			) : null}
		</>
	);
}

const SCOPE = { key: "/session.json", cwd: "/workspace", scenario: "project" as const };

function setup(panels: RegisteredBottomPanel[] = [makePanel()]) {
	const store = createStore();
	store.set(pluginBottomPanelsAtom, panels);
	const view = render(
		<Provider store={store}>
			<Harness />
		</Provider>,
	);
	return { store, user: userEvent.setup(), ...view };
}

function leafCount(store: ReturnType<typeof createStore>): number {
	return collectBottomPanelLeaves(store.get(bottomPanelStateAtomFamily(SCOPE.key)).root).length;
}

/**
 * 空态直接把可添加的面板摊平成一排，点一下就加——面板空着时唯一能做的事就是添加第一个 tab，
 * 再套一层「+」菜单纯属多余。面板非空之后才走 tab 条右侧的「+」菜单。
 */
async function addFromEmptyState(user: ReturnType<typeof userEvent.setup>): Promise<void> {
	await user.click(await screen.findByRole("button", { name: /^日志/ }));
}

async function addFromMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
	await user.click(screen.getAllByRole("button", { name: "bottomPanel.actions.add" })[0]!);
	await user.click(await screen.findByRole("button", { name: /^日志/ }));
}

beforeEach(() => {
	mountCounts = {};
	const storage = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		clear: () => storage.clear(),
		getItem: (key: string) => storage.get(key) ?? null,
		removeItem: (key: string) => void storage.delete(key),
		setItem: (key: string, value: string) => void storage.set(key, value),
	});
	Object.assign(window, {
		vetta: { terminal: { capabilities: async () => ({ localPty: false, unavailableReason: "no pty in test" }) } },
	});
});

describe("底部面板：常见使用流程", () => {
	it("默认收起，点右上角按钮出现空态，空态里列出可添加的面板、点一下即添加", async () => {
		const { user, store } = setup();
		expect(screen.queryByText("bottomPanel.empty.title")).toBeNull();

		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		expect(screen.getByText("bottomPanel.empty.title")).not.toBeNull();

		await addFromEmptyState(user);

		expect(await screen.findByRole("tab", { name: /日志/ })).not.toBeNull();
		expect(leafCount(store)).toBe(1);
	});

	it("同一个面板可以开多个实例，各自独立", async () => {
		const { user, store } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);
		await addFromMenu(user);

		expect(screen.getAllByRole("tab")).toHaveLength(2);
		const tabs = store.get(bottomPanelStateAtomFamily(SCOPE.key)).root;
		expect(collectBottomPanelLeaves(tabs)[0]?.tabs).toHaveLength(2);
	});

	it("实例能实时改名，但运行状态不在 tab 上展示", async () => {
		const { user } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);

		await user.click(screen.getByRole("button", { name: "rename" }));

		expect(await screen.findByRole("tab", { name: /改过的名字/ })).not.toBeNull();
		expect(document.querySelector("[data-status]")).toBeNull();
	});

	it("分屏后两格并存，关掉一格树会塌缩回单格", async () => {
		const { user, store } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);

		await user.click(screen.getAllByRole("button", { name: "bottomPanel.actions.splitRight" })[0]!);
		expect(leafCount(store)).toBe(2);
		expect(screen.getAllByRole("tab")).toHaveLength(2);

		await user.click(screen.getAllByRole("button", { name: /bottomPanel.closeTab/ })[1]!);

		await waitFor(() => expect(leafCount(store)).toBe(1));
	});

	it("贡献方装了关闭守卫时先弹确认：取消保留，确认才关", async () => {
		const { user, store } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);
		await user.click(screen.getByRole("button", { name: "guard" }));

		await user.click(screen.getByRole("button", { name: /bottomPanel.closeTab/ }));
		const dialog = await screen.findByRole("dialog", { name: "还在跑" });
		await user.click(screen.getByRole("button", { name: "cancel" }));
		expect(store.get(bottomPanelStateAtomFamily(SCOPE.key)).root).not.toBeNull();
		await waitFor(() => expect(dialog.isConnected).toBe(false));

		await user.click(screen.getByRole("button", { name: /bottomPanel.closeTab/ }));
		await user.click(await screen.findByRole("button", { name: "仍然关闭" }));

		await waitFor(() => expect(store.get(bottomPanelStateAtomFamily(SCOPE.key)).root).toBeNull());
	});

	it("关掉最后一个 tab 后面板自动收起，再点按钮回到空态", async () => {
		const { user, store } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);

		await user.click(screen.getByRole("button", { name: /bottomPanel.closeTab/ }));

		await waitFor(() => expect(document.querySelector("[data-bottom-panel-root]")).toBeNull());
		expect(store.get(bottomPanelStateAtomFamily(SCOPE.key)).collapsed).toBe(true);

		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		expect(screen.getByText("bottomPanel.empty.title")).not.toBeNull();
	});

	it("折叠只是藏起来：布局留着，内容组件不重挂", async () => {
		const { user, store } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);
		const tabId = collectBottomPanelLeaves(store.get(bottomPanelStateAtomFamily(SCOPE.key)).root)[0]?.tabs[0]?.tabId ?? "";
		expect(mountCounts[tabId]).toBe(1);

		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		// 折叠态下 tab 仍在 DOM 里，只是整块被 hidden 隐去（role 查询默认跳过隐藏内容）。
		expect(document.querySelector<HTMLElement>("[data-bottom-panel-root]")?.hidden).toBe(true);
		expect(screen.queryByRole("tab", { name: /日志/ })).toBeNull();
		expect(screen.getByRole("tab", { name: /日志/, hidden: true })).not.toBeNull();
		expect(store.get(bottomPanelStateAtomFamily(SCOPE.key)).root).not.toBeNull();

		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		// 折叠只是把面板藏起来：内容组件一旦重挂，里面的进程和滚动缓冲就全丢了。
		expect(mountCounts[tabId]).toBe(1);
	});

	it("布局写进了 localStorage，按会话主键分桶", async () => {
		const { user } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);

		const raw = localStorage.getItem("vetta-bottom-panel-layout");
		expect(raw).toContain("/session.json");
		expect(raw).toContain("plugin:demo:logs");
	});

	it("场景不匹配的插件面板不出现在可添加列表里（fail-closed）", async () => {
		const { user } = setup([makePanel({ scope_use: ["batch"] })]);
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));

		expect(screen.getByText("bottomPanel.empty.title")).not.toBeNull();
		expect(screen.queryByRole("button", { name: /^日志/ })).toBeNull();
	});

	it("单例面板开过一个之后菜单项被禁用", async () => {
		const { user } = setup([makePanel({ maxInstances: 1 })]);
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);

		await user.click(screen.getAllByRole("button", { name: "bottomPanel.actions.add" })[0]!);

		const row = await screen.findByRole("button", { name: /^日志/ });
		expect((row as HTMLButtonElement).disabled).toBe(true);
	});

	it("全屏空态提供可直接点选的启动器与返回对话按钮，并按右侧活动面板开合与屏幕宽度正确贴边/收卡", async () => {
		const user = userEvent.setup();
		const store = createStore();
		store.set(pluginBottomPanelsAtom, [makePanel()]);
		store.set(activityPanelOpenAtom, false);
		store.set(dispatchBottomPanelAtomFamily(SCOPE.key), { type: "set-filled", filled: true });
		Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
		render(
			<Provider store={store}>
				<BottomPanelHost scope={SCOPE} fill />
			</Provider>,
		);

		const rootEl = document.querySelector<HTMLElement>("[data-bottom-panel-root]");
		const frameEl = rootEl?.querySelector<HTMLElement>('[data-theme-surface-root="bottomPanel.panel"]');
		// 桌面端右侧活动面板收起时，沉浸页仅抵消与 0 宽 <aside> 之间的 gap-2，避免按钮被裁切。
		expect(rootEl?.className).toContain("[[data-header-overlay=true]_&]:-mr-2");
		expect(frameEl?.className).toContain("border-t");
		expect(frameEl?.className).not.toContain("rounded-xl");

		// 右侧活动面板展开时收成卡片，去掉右侧负外边距以便与活动面板保持清晰间距。
		act(() => {
			store.set(activityPanelOpenAtom, true);
		});
		expect(rootEl?.className).not.toContain("-mr-2");
		expect(rootEl?.className).toContain("[[data-header-overlay=true]_&]:mb-2");
		expect(frameEl?.className).toContain("rounded-xl");

		// 窄屏下活动面板走底部浮层，同行没有 <aside> 与 gap-2，沉浸页保持零外边距。
		act(() => {
			Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 520 });
			window.dispatchEvent(new Event("resize"));
		});
		expect(rootEl?.className).toContain("[[data-header-overlay=true]_&]:m-0");
		expect(frameEl?.className).toContain("border-t");
		expect(frameEl?.className).not.toContain("rounded-xl");

		act(() => {
			Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
			window.dispatchEvent(new Event("resize"));
		});

		expect(screen.getByText("externalInvocation.fullPageEmptyTitle")).toBeTruthy();
		expect(await screen.findByRole("button", { name: /^日志/ })).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "externalInvocation.backToChat" }));
		expect(store.get(bottomPanelStateAtomFamily(SCOPE.key)).filled).toBe(false);
	});

	it("多分屏下支持中键关闭、右上角固定面板操作、一键关闭其他分屏与右键关闭标签", async () => {
		const { user, store } = setup();
		await user.click(screen.getByRole("button", { name: "toggle-bottom-panel" }));
		await addFromEmptyState(user);

		// 单标签时无多余「更多操作」按钮，且全屏/收起按钮各只有一个。
		expect(screen.queryByRole("button", { name: "bottomPanel.actions.more" })).toBeNull();
		expect(screen.getAllByRole("button", { name: "bottomPanel.actions.fill" })).toHaveLength(1);

		// 连续向右分屏出 3 个分屏格子。
		await user.click(screen.getAllByRole("button", { name: "bottomPanel.actions.splitRight" })[0]!);
		await user.click(screen.getAllByRole("button", { name: "bottomPanel.actions.splitRight" })[1]!);
		expect(leafCount(store)).toBe(3);

		// 面板级按钮（全屏 / 收起）只挂在右上角格子，不在每个分屏重复占用宽度。
		expect(screen.getAllByRole("button", { name: "bottomPanel.actions.fill" })).toHaveLength(1);
		expect(screen.getAllByRole("button", { name: "bottomPanel.actions.collapse" })).toHaveLength(1);

		// 中键点击第 3 个分屏标签可直接关闭该分屏。
		const thirdTab = screen.getAllByRole("tab")[2]!;
		fireEvent(
			thirdTab.parentElement!,
			new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
		);
		await waitFor(() => expect(leafCount(store)).toBe(2));

		// 在第 1 个分屏点「更多操作」→「关闭其他分屏」，一步收拢回单格。
		await user.click(screen.getAllByRole("button", { name: "bottomPanel.actions.more" })[0]!);
		await user.click(await screen.findByRole("menuitem", { name: "bottomPanel.closeMenu.closeOtherPanes" }));
		await waitFor(() => expect(leafCount(store)).toBe(1));

		// 在单格内再加一个标签，右键第二个标签触发「关闭其他标签」。
		await addFromMenu(user);
		expect(screen.getAllByRole("tab")).toHaveLength(2);
		fireEvent.contextMenu(screen.getAllByRole("tab")[1]!.parentElement!, { clientX: 80, clientY: 40 });
		await user.click(await screen.findByRole("menuitem", { name: "bottomPanel.closeMenu.closeOtherTabs" }));
		await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
	});

	it("多外部调用分屏下可一键「关闭已结束」保留运行中调用，且「关闭全部」合并为单次确认并只停止运行中调用", async () => {
		const stoppedIds: string[] = [];
		Object.assign(window, {
			vetta: {
				terminal: { capabilities: async () => ({ localPty: false, unavailableReason: "no pty in test" }) },
				externalInvocations: {
					stop: async (invocationId: string) => {
						stoppedIds.push(invocationId);
					},
				},
			},
		});

		const { user, store } = setup();
		// 模拟截图场景：1 个运行中 Grok + 2 个已结束（含无载荷历史空分屏）外部调用分屏。
		act(() => {
			store.set(dispatchBottomPanelAtomFamily(SCOPE.key), {
				type: "open-external-invocation",
				tabId: "grok-live",
				newLeafId: "leaf-grok",
				payload: {
					invocationId: "grok-live",
					status: "running",
					agentId: "grok",
					agentLabel: "Grok",
					projectLabel: "open-vetta",
					sessionId: "rt-1",
				},
			});
			store.set(dispatchBottomPanelAtomFamily(SCOPE.key), {
				type: "split-leaf",
				leafId: "leaf-grok",
				direction: "row",
				newLeafId: "leaf-dead-1",
				newGroupId: "group-1",
				content: { kind: "new-tab", tabId: "dead-1", componentId: EXTERNAL_INVOCATION_COMPONENT_ID },
			});
			store.set(dispatchBottomPanelAtomFamily(SCOPE.key), {
				type: "split-leaf",
				leafId: "leaf-dead-1",
				direction: "column",
				newLeafId: "leaf-dead-2",
				newGroupId: "group-2",
				content: { kind: "new-tab", tabId: "dead-2", componentId: EXTERNAL_INVOCATION_COMPONENT_ID },
			});
		});

		expect(leafCount(store)).toBe(3);

		// 点「更多操作」→「关闭已结束」：直接清掉 2 个已结束分屏，不弹确认，也不影响运行中的 Grok。
		const moreButtons = await screen.findAllByRole("button", { name: "bottomPanel.actions.more" });
		await user.click(moreButtons[0]!);
		await user.click(await screen.findByRole("menuitem", { name: "bottomPanel.closeMenu.closeFinished" }));

		await waitFor(() =>
			expect(collectBottomPanelTabs(store.get(bottomPanelStateAtomFamily(SCOPE.key)).root).map((t) => t.tabId)).toEqual([
				"grok-live",
			]),
		);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(stoppedIds).toEqual([]);

		// 再加一个空分屏后点「关闭全部」：合并弹一次确认，确认后关闭全部且只 stop 运行中的 grok-live。
		act(() => {
			store.set(dispatchBottomPanelAtomFamily(SCOPE.key), {
				type: "split-leaf",
				leafId: "leaf-grok",
				direction: "row",
				newLeafId: "leaf-dead-3",
				newGroupId: "group-3",
				content: { kind: "new-tab", tabId: "dead-3", componentId: EXTERNAL_INVOCATION_COMPONENT_ID },
			});
		});
		await waitFor(() => expect(leafCount(store)).toBe(2));

		const moreButtonsAfterSplit = await screen.findAllByRole("button", { name: "bottomPanel.actions.more" });
		await user.click(moreButtonsAfterSplit[0]!);
		await user.click(await screen.findByRole("menuitem", { name: "bottomPanel.closeMenu.closeAll" }));

		const dialog = await screen.findByRole("dialog", { name: "bottomPanel.closeBatchConfirm.title" });
		expect(dialog).not.toBeNull();
		await user.click(screen.getByRole("button", { name: "bottomPanel.closeBatchConfirm.confirm" }));

		await waitFor(() => expect(store.get(bottomPanelStateAtomFamily(SCOPE.key)).root).toBeNull());
		expect(stoppedIds).toEqual(["grok-live"]);
	});

	it("全屏单个外部智能体标签时合并为单条紧凑栏，分屏后无损展开标签栏且单标签关闭仍触发运行中确认", async () => {
		const stoppedIds: string[] = [];
		Object.assign(window, {
			vetta: {
				terminal: { capabilities: async () => ({ localPty: false, unavailableReason: "no pty in test" }) },
				externalInvocations: {
					stop: async (invocationId: string) => {
						stoppedIds.push(invocationId);
					},
				},
			},
		});

		const { user, store } = setup();
		act(() => {
			store.set(dispatchBottomPanelAtomFamily(SCOPE.key), {
				type: "open-external-invocation",
				tabId: "codex-live",
				newLeafId: "leaf-codex",
				payload: {
					invocationId: "codex-live",
					status: "running",
					agentId: "codex",
					agentLabel: "codex",
					projectLabel: "open-vetta",
					sessionId: "rt-1",
				},
			});
			store.set(dispatchBottomPanelAtomFamily(SCOPE.key), { type: "set-filled", filled: true });
		});

		// 用全屏形态重新挂一个宿主检查合并后的单条顶栏。
		const { unmount } = render(
			<Provider store={store}>
				<BottomPanelHost scope={SCOPE} fill />
			</Provider>,
		);

		// 全屏单外部标签：不再额外渲染重复的 tablist，操作按钮并入单条状态栏。
		const fillRoot = document.querySelector<HTMLElement>('[data-bottom-panel-fill="true"]')!;
		expect(fillRoot.querySelector('[role="tablist"]')).toBeNull();
		expect(fillRoot.querySelector('[data-external-compact-bar="true"]')).not.toBeNull();
		expect(fillRoot.querySelector('button[aria-label="bottomPanel.actions.add"]')).not.toBeNull();
		expect(fillRoot.querySelector('button[aria-label="bottomPanel.actions.splitRight"]')).not.toBeNull();
		expect(fillRoot.querySelector('button[aria-label="bottomPanel.actions.exitFill"]')).not.toBeNull();
		expect(fillRoot.querySelector('button[aria-label^="bottomPanel.closeTab"]')).not.toBeNull();

		// 点击单标签关闭按钮仍走运行中关闭确认守卫。
		await user.click(fillRoot.querySelector<HTMLButtonElement>('button[aria-label^="bottomPanel.closeTab"]')!);
		const dialog = await screen.findByRole("dialog", { name: "externalInvocation.closeConfirm.title" });
		await user.click(screen.getByRole("button", { name: "cancel" }));
		await waitFor(() => expect(dialog.isConnected).toBe(false));
		expect(stoppedIds).toEqual([]);

		// 向右分屏后立即展开 tablist 以管理多格，退出分屏后又自动收回单条紧凑栏。
		await user.click(fillRoot.querySelector<HTMLButtonElement>('button[aria-label="bottomPanel.actions.splitRight"]')!);
		expect(leafCount(store)).toBe(2);
		expect(fillRoot.querySelectorAll('[role="tablist"]').length).toBe(2);
		expect(fillRoot.querySelector('[data-external-compact-bar="true"]')).toBeNull();

		unmount();
	});
});
