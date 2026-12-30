// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	bottomPanelStateAtomFamily,
	defaultConversationCwdAtom,
	dispatchBottomPanelAtomFamily,
	type ExternalInvocationPanelPayload,
	externalInvocationProgramStatusByInvocationAtom,
} from "@shared/store/atoms";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BottomPanelFillProvider,
	BottomPanelInstanceProvider,
	BottomPanelScopeKeyProvider,
} from "../registry/instance-context";
import type { BottomPanelTabMeta } from "../registry/types";
import { ExternalInvocationSurface } from "./external-invocation-panel";

const poolMock = vi.hoisted(() => {
	let lastOnOutputChange: ((hasOutput: boolean) => void) | undefined;
	let clearCount = 0;
	const clear = () => {
		clearCount += 1;
	};
	const refit = () => undefined;
	const focus = () => undefined;
	const update = () => undefined;
	const detach = () => undefined;
	return {
		reset() {
			clearCount = 0;
			lastOnOutputChange = undefined;
		},
		clearCount() {
			return clearCount;
		},
		emitOutputChange(value: boolean) {
			lastOnOutputChange?.(value);
		},
		attach(options: { onOutputChange?: (hasOutput: boolean) => void }) {
			lastOnOutputChange = options.onOutputChange;
			return { clear, refit, focus, update, detach };
		},
	};
});

vi.mock("./external-invocation-terminal-pool", () => ({
	attachExternalInvocationTerminal: poolMock.attach,
}));

const SCOPE_KEY = "/sessions/chat.jsonl";

function renderSurface(options: {
	readonly payload: ExternalInvocationPanelPayload;
	readonly fill?: boolean;
	readonly cwd?: string;
	readonly onMeta?: (meta: Partial<BottomPanelTabMeta> | null) => void;
}) {
	const store = createStore();
	store.set(defaultConversationCwdAtom, "/home/.vetta/conversation");
	store.set(dispatchBottomPanelAtomFamily(SCOPE_KEY), {
		type: "open-external-invocation",
		tabId: options.payload.invocationId,
		newLeafId: "leaf-1",
		payload: options.payload,
	});
	const setMeta = vi.fn((meta: Partial<BottomPanelTabMeta> | null) => options.onMeta?.(meta));
	const setPayload = vi.fn((next: unknown) => {
		store.set(dispatchBottomPanelAtomFamily(SCOPE_KEY), {
			type: "set-payload",
			tabId: options.payload.invocationId,
			payload: next,
		});
	});
	function Wrapper(): JSX.Element {
		return (
			<Provider store={store}>
				<BottomPanelScopeKeyProvider value={SCOPE_KEY}>
					<BottomPanelFillProvider value={options.fill ?? true}>
						<BottomPanelInstanceProvider
							value={{
								tabId: options.payload.invocationId,
								cwd: options.cwd ?? "/home/.vetta/conversation/be613745-360e-4390-8dcb-9a482d750f57",
								active: true,
								payload: options.payload,
								setMeta,
								setCloseGuard: () => undefined,
								setPayload,
								openTerminal: () => "t-1",
								revealTab: () => false,
							}}
						>
							<ExternalInvocationSurface />
						</BottomPanelInstanceProvider>
					</BottomPanelFillProvider>
				</BottomPanelScopeKeyProvider>
			</Provider>
		);
	}
	return { store, setMeta, setPayload, ...render(<Wrapper />) };
}

beforeEach(async () => {
	poolMock.reset();
	initI18n();
	await i18n.changeLanguage("zh");
});

afterEach(() => cleanup());

describe("ExternalInvocationSurface", () => {
	it("sanitizes legacy UUID project labels, shows starting indicator until first output, and omits the stop button while running", async () => {
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {},
			},
		});
		const metaCalls: Array<Partial<BottomPanelTabMeta> | null> = [];

		renderSurface({
			fill: true,
			payload: {
				invocationId: "inv-codex",
				status: "running",
				agentId: "codex",
				agentLabel: "codex",
				projectLabel: "be613745-360e-4390-8dcb-9a482d750f57",
				sessionId: "rt-1",
			},
			onMeta: (meta) => metaCalls.push(meta),
		});

		// UUID 不应泄露到 tab 标签或状态栏。
		expect(metaCalls.at(-1)?.label).not.toContain("be613745");
		expect(metaCalls.at(-1)?.icon).toBeTruthy();
		expect(screen.queryByText(/be613745/)).toBeNull();

		// 尚未收到 PTY 首字节时，展示非阻塞「正在启动」提示。
		expect(screen.getByRole("status").textContent).toContain("正在启动 codex");
		expect(screen.getByText("启动中")).toBeTruthy();

		// 收到首字节输出后，提示立即消失并转为「运行中」。
		act(() => {
			poolMock.emitOutputChange(true);
		});
		expect(screen.queryByRole("status")).toBeNull();
		expect(screen.getByText("运行中")).toBeTruthy();

		// 运行中不提供「停止」按钮，由用户自行关闭标签或退出终端进程。
		expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
	});

	it("renders live OSC 7501 progress, blocked approval badge, and status message in the panel header", () => {
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {},
			},
		});

		const { store } = renderSurface({
			fill: true,
			cwd: "/work/my-repo",
			payload: {
				invocationId: "inv-claude",
				status: "running",
				agentId: "claude-code",
				agentLabel: "Claude Code",
				projectLabel: "my-repo",
				sessionId: "rt-1",
			},
		});

		act(() => {
			poolMock.emitOutputChange(true);
			store.set(
				externalInvocationProgramStatusByInvocationAtom,
				new Map([
					[
						"inv-claude",
						{ state: "working", progress: 65, message: "Running unit tests", observedAt: 1 },
					],
				]),
			);
		});
		expect(screen.getByText("运行中 · 65%")).toBeTruthy();
		expect(screen.getByText("Running unit tests")).toBeTruthy();

		act(() => {
			store.set(
				externalInvocationProgramStatusByInvocationAtom,
				new Map([
					[
						"inv-claude",
						{
							state: "blocked",
							kind: "permission",
							message: "approve Write: src/app.ts",
							observedAt: 2,
						},
					],
				]),
			);
		});
		expect(screen.getByText("需要批准")).toBeTruthy();
		expect(screen.getByText("approve Write: src/app.ts")).toBeTruthy();
	});

	it("shows failure badge with exit code on failed full-screen runs and restarts cleanly on click", async () => {
		const user = userEvent.setup();
		const startedRequests: Array<Record<string, unknown>> = [];
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {
					start: async (request: Record<string, unknown>) => {
						startedRequests.push(request);
						return { invocationId: "inv-codex-2" };
					},
				},
			},
		});

		const { store } = renderSurface({
			fill: true,
			cwd: "/work/my-repo",
			payload: {
				invocationId: "inv-codex-1",
				status: "finished",
				agentId: "codex",
				agentLabel: "codex",
				projectLabel: "my-repo",
				sessionId: "rt-1",
				exitCode: 1,
				failed: true,
			},
		});

		expect(screen.getByText(/失败 · 退出码 1/)).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "清屏" }));
		expect(poolMock.clearCount()).toBe(1);

		await user.click(screen.getByRole("button", { name: "重新启动" }));
		await waitFor(() =>
			expect(startedRequests).toEqual([
				{
					sessionId: "rt-1",
					cwd: "/work/my-repo",
					prompt: "",
					agentId: "codex",
					externalSessionId: null,
					newSession: true,
				},
			]),
		);
		const root = store.get(bottomPanelStateAtomFamily(SCOPE_KEY)).root;
		expect(root?.kind).toBe("leaf");
		if (root?.kind === "leaf") {
			expect(root.tabs[0]?.payload).toMatchObject({
				invocationId: "inv-codex-2",
				status: "running",
				failed: false,
			});
		}
	});
});
