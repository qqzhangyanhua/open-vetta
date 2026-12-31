// @vitest-environment jsdom

import { i18n, initI18n } from "@shared/i18n";
import {
	activityPanelOpenAtom,
	activityPanelTabByProjectAtom,
	bottomPanelStateAtomFamily,
	defaultConversationCwdAtom,
	dispatchBottomPanelAtomFamily,
	type ExternalInvocationPanelPayload,
	externalInvocationProgramStatusByInvocationAtom,
	inlineFilePreviewAtom,
} from "@shared/store/atoms";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AssistantMessage } from "@vetta/ai";
import type { HistoryEntry } from "@vetta/runtime-core";
import type { HistoryPatch } from "@vetta/runtime-core/conversation";
import { createStore, Provider } from "jotai";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalInvocationTranscript } from "../../../../shared/external-invocation-transcript";
import {
	BottomPanelCompactHeaderActionsProvider,
	BottomPanelFillProvider,
	BottomPanelInstanceProvider,
	BottomPanelScopeKeyProvider,
	BottomPanelWorkspaceIdProvider,
} from "../registry/instance-context";
import type { BottomPanelTabMeta } from "../registry/types";
import type { TerminalLinkActivateHandler, TerminalLinkActivationEvent, TerminalLinkTarget } from "../terminal/terminal-links";
import { ExternalInvocationSurface } from "./external-invocation-panel";

const poolMock = vi.hoisted(() => {
	let lastOnOutputChange: ((hasOutput: boolean) => void) | undefined;
	let lastOnActivateLink: TerminalLinkActivateHandler | undefined;
	let clearCount = 0;
	let attached = 0;
	let detached = 0;
	const clear = () => {
		clearCount += 1;
	};
	const refit = () => undefined;
	const focus = () => undefined;
	const update = () => undefined;
	const detach = () => {
		detached += 1;
	};
	return {
		reset() {
			clearCount = 0;
			attached = 0;
			detached = 0;
			lastOnOutputChange = undefined;
			lastOnActivateLink = undefined;
		},
		clearCount() {
			return clearCount;
		},
		lifecycle() {
			return { attached, detached };
		},
		emitOutputChange(value: boolean) {
			lastOnOutputChange?.(value);
		},
		emitActivateLink(target: TerminalLinkTarget, event: TerminalLinkActivationEvent = {}) {
			lastOnActivateLink?.(target, event);
		},
		attach(options: {
			onOutputChange?: (hasOutput: boolean) => void;
			onActivateLink?: TerminalLinkActivateHandler;
		}) {
			attached += 1;
			lastOnOutputChange = options.onOutputChange;
			lastOnActivateLink = options.onActivateLink;
			return { clear, refit, focus, update, detach };
		},
	};
});

vi.mock("./external-invocation-terminal-pool", () => ({
	attachExternalInvocationTerminal: poolMock.attach,
}));

vi.mock("../../conversation/components/TranscriptConversation", () => ({
	TranscriptConversation: ({ messages }: { messages: readonly { readonly text?: string }[] }) => (
		<section aria-label="transcript">
			{messages.map((message, index) => (
				<p key={`${index}:${message.text}`}>{message.text}</p>
			))}
		</section>
	),
}));

const SCOPE_KEY = "/sessions/chat.jsonl";

function renderSurface(options: {
	readonly payload: ExternalInvocationPanelPayload;
	readonly fill?: boolean;
	readonly cwd?: string;
	readonly workspaceId?: string;
	readonly compactHeaderActions?: JSX.Element | null;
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
		const effectiveCwd = options.cwd ?? "/home/.vetta/conversation/be613745-360e-4390-8dcb-9a482d750f57";
		return (
			<Provider store={store}>
				<BottomPanelScopeKeyProvider value={SCOPE_KEY}>
					<BottomPanelWorkspaceIdProvider value={options.workspaceId ?? effectiveCwd}>
						<BottomPanelFillProvider value={options.fill ?? true}>
							<BottomPanelCompactHeaderActionsProvider value={options.compactHeaderActions ?? null}>
								<BottomPanelInstanceProvider
									value={{
										tabId: options.payload.invocationId,
										cwd: effectiveCwd,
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
							</BottomPanelCompactHeaderActionsProvider>
						</BottomPanelFillProvider>
					</BottomPanelWorkspaceIdProvider>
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

	it("renders merged compact header actions without duplicating the agent label when project label is present", () => {
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: { externalInvocations: {} },
		});

		renderSurface({
			fill: true,
			cwd: "/work/open-vetta",
			compactHeaderActions: <button type="button">关闭当前终端</button>,
			payload: {
				invocationId: "inv-codex-compact",
				status: "running",
				agentId: "codex",
				agentLabel: "codex",
				projectLabel: "open-vetta",
				sessionId: "rt-1",
			},
		});

		act(() => {
			poolMock.emitOutputChange(true);
		});

		expect(document.querySelector('[data-external-compact-bar="true"]')).not.toBeNull();
		expect(screen.getByText("open-vetta")).toBeTruthy();
		expect(screen.queryByText("codex")).toBeNull();
		expect(screen.getByRole("button", { name: "关闭当前终端" })).toBeTruthy();
	});

	it("opens clicked terminal file links in the right ActivityPanel file preview", async () => {
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: () => ({
				matches: false,
				media: "",
				onchange: null,
				addEventListener: () => undefined,
				removeEventListener: () => undefined,
				addListener: () => undefined,
				removeListener: () => undefined,
				dispatchEvent: () => false,
			}),
		});
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				externalInvocations: {},
				fs: {
					stat: async (filePath: string) =>
						filePath === "/work/open-vetta/docs/plugins.md"
							? { size: 256, modifiedAt: 1, createdAt: 1 }
							: null,
				},
			},
		});

		const { store } = renderSurface({
			fill: true,
			cwd: "/work/open-vetta",
			workspaceId: "ws:open-vetta",
			payload: {
				invocationId: "inv-codex-links",
				status: "running",
				agentId: "codex",
				agentLabel: "codex",
				projectLabel: "open-vetta",
				sessionId: "rt-1",
			},
		});
		store.set(activityPanelOpenAtom, false);

		act(() => {
			poolMock.emitActivateLink({ kind: "file", path: "docs/plugins.md", line: 10 });
		});

		await waitFor(() => {
			expect(store.get(activityPanelOpenAtom)).toBe(true);
			expect(store.get(activityPanelTabByProjectAtom).get("ws:open-vetta")).toBe("file");
			expect(store.get(inlineFilePreviewAtom)).toEqual({
				name: "plugins.md",
				path: "/work/open-vetta/docs/plugins.md",
			});
		});
	});

	it("switches to the agent's own conversation and back without detaching its terminal", async () => {
		const user = userEvent.setup();
		const followed = stubTranscript({ state: "found", path: "/claude/projects/-work-app/called.jsonl" });
		renderSurface({
			fill: false,
			cwd: "/work/app",
			payload: {
				invocationId: "inv-transcript-1",
				status: "finished",
				agentId: "claude-code",
				agentLabel: "Claude Code",
				projectLabel: "app",
				sessionId: "rt-1",
			},
		});

		expect(screen.getByRole("button", { name: "清屏" })).toBeTruthy();
		expect(screen.queryByRole("region", { name: "transcript" })).toBeNull();

		await user.click(screen.getByRole("button", { name: "对话" }));
		expect(await screen.findByText("Added the test.")).toBeTruthy();
		expect(followed).toEqual(["/claude/projects/-work-app/called.jsonl"]);
		expect(screen.queryByRole("button", { name: "清屏" })).toBeNull();

		await user.click(screen.getByRole("button", { name: "终端" }));
		expect(screen.queryByRole("region", { name: "transcript" })).toBeNull();
		expect(screen.getByRole("button", { name: "清屏" })).toBeTruthy();
		expect(poolMock.lifecycle()).toEqual({ attached: 1, detached: 0 });
	});

	it("says when the agent has not written this run's session yet", async () => {
		const user = userEvent.setup();
		stubTranscript({ state: "waiting" });
		renderSurface({
			fill: true,
			cwd: "/work/app",
			payload: {
				invocationId: "inv-transcript-wait",
				status: "running",
				agentId: "claude-code",
				agentLabel: "Claude Code",
				projectLabel: "app",
				sessionId: "rt-1",
			},
		});

		await user.click(screen.getByRole("button", { name: "对话" }));
		expect(await screen.findByText("Claude Code 开始回复后，对话会显示在这里")).toBeTruthy();
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("points to the terminal when the run's session cannot be read", async () => {
		const user = userEvent.setup();
		stubTranscript({ state: "unavailable" });
		renderSurface({
			fill: true,
			cwd: "/work/app",
			payload: {
				invocationId: "inv-transcript-none",
				status: "finished",
				agentId: "claude-code",
				agentLabel: "Claude Code",
				projectLabel: "app",
				sessionId: "rt-1",
			},
		});

		await user.click(screen.getByRole("button", { name: "对话" }));
		expect(await screen.findByText("读不到 Claude Code 这次的会话记录，请在终端里查看")).toBeTruthy();
	});
});

function stubTranscript(transcript: ExternalInvocationTranscript): string[] {
	const followed: string[] = [];
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			externalInvocations: { transcript: async () => transcript },
			session: {
				subscribeViewer: async (path: string, push: (patch: HistoryPatch) => void) => {
					followed.push(path);
					push({ start: 0, entries: [taskEntry("Add a unit test for the date parser."), replyEntry("Added the test.")] });
					return () => undefined;
				},
			},
		},
	});
	return followed;
}

function taskEntry(text: string): HistoryEntry {
	return { type: "message", turnId: "turn-1", message: { role: "user", content: text, timestamp: 1 } };
}

function replyEntry(text: string): HistoryEntry {
	const message: AssistantMessage = {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "test",
		model: "test-model",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 2,
	};
	return { type: "message", turnId: "turn-1", message };
}
