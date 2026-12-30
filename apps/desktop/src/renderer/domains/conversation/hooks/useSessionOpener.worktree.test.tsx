// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import {
	activeInputDraftKeyAtom,
	bottomPanelStateAtomFamily,
	collectBottomPanelTabs,
	dispatchBottomPanelAtomFamily,
	pendingSessionCreationAtom,
} from "@shared/store/atoms";
import { clearExternalRecipients, externalRecipientFor, rememberExternalRecipient } from "@shared/store/external-recipient";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelPendingSessionOpen } from "../services/active-session-stream";
import { useSessionOpener } from "./useSessionOpener";

interface Deferred<T> {
	readonly promise: Promise<T>;
	resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
	let resolvePromise: ((value: T) => void) | undefined;
	const promise = new Promise<T>((resolve) => {
		resolvePromise = resolve;
	});
	return { promise, resolve: (value) => resolvePromise?.(value) };
}

const mocks = vi.hoisted(() => ({
	navigations: [] as unknown[],
	paint: { current: null as Deferred<"painted"> | null },
}));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => async (opts: unknown) => {
		mocks.navigations.push(opts);
	},
}));

vi.mock("@shared/lib/committed-paint", () => ({
	waitForCommittedPaint: () => mocks.paint.current?.promise ?? Promise.resolve("painted"),
}));

vi.mock("@domains/project/hooks/useProjects", () => ({
	useProjectActions: () => ({
		loadSessions: async () => {},
		ensureLocalSession: () => {},
	}),
}));

describe("useSessionOpener UI-first worktree preparation", () => {
	const store = getDefaultStore();
	let createdSessions: Array<{ input: { cwd: string; worktreePath?: string }; kind: string; meta?: unknown }>;

	beforeEach(() => {
		mocks.navigations.length = 0;
		mocks.paint.current = null;
		createdSessions = [];
		store.set(pendingSessionCreationAtom, null);
		vi.stubGlobal("vetta", {
			session: {
				create: async (input: { cwd: string; worktreePath?: string }, kind: string, meta?: unknown) => {
					createdSessions.push({ input, kind, meta });
					return {
						sessionId: "runtime-wt-1",
						sessionPath: "/sessions/wt-1.jsonl",
						cwd: input.worktreePath ?? input.cwd,
					};
				},
				attach: async () => () => {},
				getState: async () => ({
					activeToolNames: [],
					contextPercent: 0,
					contextTokens: 0,
					contextWindow: 100_000,
					executionMode: "sandbox",
					isStreaming: false,
					scenario: "project",
				}),
				getQueueState: async () => ({ entries: [], paused: false }),
			},
			config: { get: async () => ({ experimental: { promptPrediction: false } }) },
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		store.set(pendingSessionCreationAtom, null);
	});

	it("navigates and commits paint before running prepareWorktree, then streams live progress into pendingSessionCreation", async () => {
		const paintGate = deferred<"painted">();
		const worktreeGate = deferred<string>();
		mocks.paint.current = paintGate;
		const timeline: string[] = [];
		const statusSnapshots: (string | undefined)[] = [];

		let emitProgress: ((label: string | null) => void) | undefined;
		const prepareWorktree = async (onProgress: (label: string | null) => void) => {
			timeline.push("prepareWorktree:start");
			emitProgress = onProgress;
			onProgress("正在创建 worktree…");
			statusSnapshots.push(store.get(pendingSessionCreationAtom)?.statusLabel);
			return await worktreeGate.promise;
		};

		const { result } = renderHook(() => useSessionOpener());

		let openPromise: Promise<void> | undefined;
		act(() => {
			openPromise = result.current.openSession("/repo", undefined, "sandbox", {
				interactionId: "int-1",
				navigateBeforeCreate: true,
				preserveMessagesBeforeCreate: true,
				prepareWorktree,
			});
		});

		// Flush navigate() microtask; paint barrier has not resolved yet.
		await act(async () => {
			await Promise.resolve();
		});
		expect(mocks.navigations).toEqual([{ to: "/" }]);
		expect(timeline).toEqual([]);
		expect(store.get(pendingSessionCreationAtom)).toEqual({ cwd: "/repo", interactionId: "int-1" });

		// Release paint barrier -> prepareWorktree starts and reports live setup command progress.
		await act(async () => {
			paintGate.resolve("painted");
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(timeline).toEqual(["prepareWorktree:start"]);
		expect(statusSnapshots).toEqual(["正在创建 worktree…"]);

		act(() => {
			emitProgress?.("正在初始化 worktree（1/2）：bun install");
		});
		expect(store.get(pendingSessionCreationAtom)?.statusLabel).toBe("正在初始化 worktree（1/2）：bun install");

		// Finish worktree preparation -> session.create receives the prepared worktreePath.
		await act(async () => {
			worktreeGate.resolve("/repo/.vetta/worktrees/vetta-1");
			await openPromise;
		});
		expect(createdSessions).toEqual([
			{
				input: expect.objectContaining({ cwd: "/repo", worktreePath: "/repo/.vetta/worktrees/vetta-1" }),
				kind: "conversation",
				meta: { interactionId: "int-1" },
			},
		]);
		expect(store.get(pendingSessionCreationAtom)).toBeNull();
	});

	it("restores draft and navigates back to new-session when prepareWorktree is cancelled or fails", async () => {
		const errors: unknown[] = [];
		const { result } = renderHook(() => useSessionOpener());

		await act(async () => {
			await result.current.openSession("/repo", undefined, "sandbox", {
				interactionId: "int-cancel",
				navigateBeforeCreate: true,
				preserveMessagesBeforeCreate: true,
				onCreateError: (error) => errors.push(error),
				prepareWorktree: async () => null,
			});
		});

		expect(createdSessions).toEqual([]);
		expect(errors).toHaveLength(1);
		expect(store.get(pendingSessionCreationAtom)).toBeNull();
		expect(mocks.navigations).toEqual([
			{ to: "/" },
			{ to: "/new-session/$cwd", params: { cwd: encodeURIComponent("/repo") } },
		]);
	});

	it("drops a stale prepareWorktree result if the user switched away while it was running", async () => {
		const worktreeGate = deferred<string>();
		const { result } = renderHook(() => useSessionOpener());

		let openPromise: Promise<void> | undefined;
		act(() => {
			openPromise = result.current.openSession("/repo", undefined, "sandbox", {
				interactionId: "int-stale",
				navigateBeforeCreate: true,
				prepareWorktree: () => worktreeGate.promise,
			});
		});

		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		// Simulate the user switching away before worktree preparation completes.
		cancelPendingSessionOpen();

		await act(async () => {
			worktreeGate.resolve("/repo/.vetta/worktrees/vetta-stale");
			await openPromise;
		});

		expect(createdSessions).toEqual([]);
	});

	it("preserves the previous session bottom panel and external recipient when creating a brand-new session from inside an existing session", async () => {
		clearExternalRecipients();
		const existingPath = "/sessions/existing-agy.jsonl";
		store.set(activeInputDraftKeyAtom, existingPath);
		rememberExternalRecipient(existingPath, "agy");
		store.set(dispatchBottomPanelAtomFamily(existingPath), {
			type: "open-external-invocation",
			tabId: "inv-agy",
			newLeafId: "leaf-agy",
			payload: { invocationId: "inv-agy", status: "running", agentId: "agy", agentLabel: "agy", sessionId: "rt-agy" },
		});
		store.set(dispatchBottomPanelAtomFamily(existingPath), { type: "set-filled", filled: true });

		const { result } = renderHook(() => useSessionOpener());
		await act(async () => {
			await result.current.openSession("/repo", undefined, "sandbox", { navigateBeforeCreate: true });
		});

		// 原会话的底部面板（agy 标签与全屏状态）和接收方必须完整留在原会话上，不能被新建会话夺走。
		const existingPanel = store.get(bottomPanelStateAtomFamily(existingPath));
		expect(existingPanel.filled).toBe(true);
		expect(collectBottomPanelTabs(existingPanel.root).map((t) => t.tabId)).toEqual(["inv-agy"]);
		expect(externalRecipientFor(existingPath)).toBe("agy");

		// 新建会话 /sessions/wt-1.jsonl 拥有干净的空底部面板与独立的草稿作用域。
		const createdPanel = store.get(bottomPanelStateAtomFamily("/sessions/wt-1.jsonl"));
		expect(createdPanel.root).toBeNull();
		expect(store.get(activeInputDraftKeyAtom)).toBe("/sessions/wt-1.jsonl");
		clearExternalRecipients();
	});
});
