// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { createConversationUserMessage } from "@shared/conversation";
import {
	activeSessionAtom,
	type OpenSessionOptions,
	selectedModelAtom,
	type SessionExecutionMode,
	type StagedSendInput,
} from "@shared/store/atoms";
import { getDefaultStore } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useNewSessionSend } from "./useNewSessionSend";

const perf = vi.hoisted(() => ({
	begin: () => "00000000-0000-4000-8000-000000000001",
	mark: () => {},
}));

const stagedSend = vi.hoisted(() => ({
	stageCalls: [] as Array<{ overrideText?: string; interactionId?: string }>,
	restoredInputs: [] as unknown[],
	nextStageResults: [] as Array<StagedSendInput | null>,
	defaultStaged: (): StagedSendInput => ({
		draftKey: "new:C:/workspace",
		rawText: "hello",
		inputSegments: [{ kind: "text", text: "hello" }],
		hasOverride: false,
		attachedImages: [],
		mentionedFiles: [],
		appshot: null,
		selectedModel: null,
		optimisticMessage: createConversationUserMessage({ id: "user-staged", text: "hello" }),
	}),
}));

vi.mock("@shared/lib/perf-send", () => ({
	perfSendBegin: perf.begin,
	perfSendMark: perf.mark,
}));

vi.mock("../../services/staged-new-session-send", () => ({
	restoreStagedNewSessionSend: (input: unknown) => {
		stagedSend.restoredInputs.push(input);
	},
	stageNewSessionSend: (overrideText?: string, interactionId?: string): StagedSendInput | null => {
		stagedSend.stageCalls.push({ overrideText, interactionId });
		if (stagedSend.nextStageResults.length > 0) {
			return stagedSend.nextStageResults.shift() ?? null;
		}
		return stagedSend.defaultStaged();
	},
}));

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

interface OpenedCall {
	cwd: string;
	sessionPath?: string;
	mode?: SessionExecutionMode;
	options?: OpenSessionOptions;
}

interface SentMessageCall {
	text?: string;
	options?: unknown;
}

describe("useNewSessionSend", () => {
	beforeEach(() => {
		stagedSend.stageCalls.length = 0;
		stagedSend.restoredInputs.length = 0;
		stagedSend.nextStageResults.length = 0;
	});

	it("hands worktree preparation to openSession so navigation is not blocked before worktree setup", async () => {
		const order: string[] = [];
		const progressSeen: (string | null)[] = [];
		const opened: OpenedCall[] = [];
		const openSession = async (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
			order.push("openSession");
			const prepared = await options?.prepareWorktree?.((label) => progressSeen.push(label));
			order.push(`prepared:${prepared ?? "none"}`);
		};
		const prepareWorktree = async (cwd: string, onProgress?: (label: string | null) => void) => {
			order.push(`prepareWorktree:${cwd}`);
			onProgress?.("Creating worktree…");
			onProgress?.(null);
			return "/home/.vetta/worktrees/repo/vetta-abc";
		};
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "/repo",
				executionMode: "sandbox",
				prepareWorktree,
				openSession,
				sendMessage: async () => undefined,
			}),
		);
		await act(async () => {
			await result.current.send();
		});
		expect(order).toEqual([
			"openSession",
			"prepareWorktree:/repo",
			"prepared:/home/.vetta/worktrees/repo/vetta-abc",
		]);
		expect(progressSeen).toEqual(["Creating worktree…", null]);
		expect(opened[0]?.cwd).toBe("/repo");
		expect(opened[0]?.options).toMatchObject({ navigateBeforeCreate: true });
	});

	it("does not run prepareWorktree when staging finds no sendable input", async () => {
		const calls: string[] = [];
		const prepareWorktree = async () => {
			calls.push("prepareWorktree");
			return "/home/.vetta/worktrees/repo/vetta-abc";
		};
		const openSession = async () => {
			calls.push("openSession");
		};
		stagedSend.nextStageResults.push(null);
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "/repo",
				executionMode: "sandbox",
				prepareWorktree,
				openSession,
				sendMessage: async () => undefined,
			}),
		);
		await act(async () => {
			await result.current.send();
		});
		expect(calls).toEqual([]);
	});

	it("omits prepareWorktree from openSession options when none was provided", async () => {
		const opened: OpenedCall[] = [];
		const openSession = async (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
		};
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "/repo",
				executionMode: "sandbox",
				openSession,
				sendMessage: async () => undefined,
			}),
		);
		await act(async () => {
			await result.current.send();
		});
		expect(opened[0]?.options).not.toHaveProperty("prepareWorktree");
		expect(opened[0]?.options).not.toHaveProperty("worktreePath");
	});

	it("creates the session without a swarm only when the user chose so", async () => {
		const opened: OpenedCall[] = [];
		const openSession = async (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
		};
		const { result, rerender } = renderHook(
			({ withoutSwarm }: { withoutSwarm: boolean }) =>
				useNewSessionSend({
					cwd: "/repo",
					executionMode: "sandbox",
					withoutSwarm,
					openSession,
					sendMessage: async () => undefined,
				}),
			{ initialProps: { withoutSwarm: true } },
		);
		await act(async () => {
			await result.current.send();
			await result.current.startGoal("ship it");
		});
		rerender({ withoutSwarm: false });
		await act(async () => {
			await result.current.send();
		});
		expect(opened.map((call) => call.options?.withoutSwarm)).toEqual([true, true, undefined]);
	});

	it("leaves Agent configuration to the host when creating a conversation", async () => {
		const opened: OpenedCall[] = [];
		const openSession = async (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
		};
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "C:/workspace",
				executionMode: "sandbox",
				openSession,
				sendMessage: async () => undefined,
			}),
		);
		await act(async () => {
			await result.current.send();
		});
		expect(opened).toHaveLength(1);
		expect(opened[0]?.options).not.toHaveProperty("agentConfiguration");
	});

	it("dispatches at prompt-ready before hydration finishes and suppresses duplicate submits", async () => {
		const openedDeferred = deferred<void>();
		const opened: OpenedCall[] = [];
		const sent: SentMessageCall[] = [];
		const openSession = (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
			options?.onPromptReady?.("runtime-1");
			return openedDeferred.promise;
		};
		const sendMessage = async (text?: string, options?: unknown) => {
			sent.push({ text, options });
			return { status: "sent" as const };
		};
		const { result } = renderHook(() =>
			useNewSessionSend({ cwd: "C:/workspace", executionMode: "sandbox", openSession, sendMessage }),
		);

		let firstSend: Promise<void> | undefined;
		act(() => {
			firstSend = result.current.send();
			void result.current.send();
		});

		expect(opened).toEqual([
			{
				cwd: "C:/workspace",
				sessionPath: undefined,
				mode: "sandbox",
				options: expect.objectContaining({
					interactionId: "00000000-0000-4000-8000-000000000001",
					navigateBeforeCreate: true,
					preserveMessagesBeforeCreate: true,
				}),
			},
		]);
		expect(sent).toEqual([
			{
				text: undefined,
				options: {
					interactionId: "00000000-0000-4000-8000-000000000001",
					stagedInput: expect.objectContaining({ optimisticMessage: expect.objectContaining({ id: "user-staged" }) }),
					stagedInputOrigin: "new-session",
				},
			},
		]);

		await act(async () => {
			openedDeferred.resolve(undefined);
			await firstSend;
		});
	});

	it("does not dispatch and releases the duplicate guard after a create failure", async () => {
		const opened: OpenedCall[] = [];
		const sent: SentMessageCall[] = [];
		const openSession = async (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
			const error = new Error("create failed");
			options?.onCreateError?.(error);
			throw error;
		};
		const sendMessage = async (text?: string, options?: unknown) => {
			sent.push({ text, options });
		};
		const { result } = renderHook(() =>
			useNewSessionSend({ cwd: "C:/workspace", executionMode: "full-access", openSession, sendMessage }),
		);

		await act(async () => {
			await expect(result.current.send()).rejects.toThrow("create failed");
		});

		expect(sent).toEqual([]);
		expect(stagedSend.restoredInputs).toHaveLength(1);
		await expect(result.current.send()).rejects.toThrow("create failed");
		expect(opened).toHaveLength(2);
	});

	it("先跑完准备步骤再开会话：待创建项目落盘后用真实 cwd 发送", async () => {
		let prepareCount = 0;
		const opened: OpenedCall[] = [];
		const sent: SentMessageCall[] = [];
		const prepareCwd = async () => {
			prepareCount += 1;
			return "/w/created";
		};
		const openSession = (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
			options?.onPromptReady?.("runtime-1");
			return Promise.resolve();
		};
		const sendMessage = async (text?: string, options?: unknown) => {
			sent.push({ text, options });
			return { status: "sent" as const };
		};
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "C:/workspace",
				executionMode: "sandbox",
				prepareCwd,
				openSession,
				sendMessage,
			}),
		);

		await act(async () => {
			await result.current.send("你好");
		});

		expect(prepareCount).toBe(1);
		expect(opened).toEqual([
			{ cwd: "/w/created", sessionPath: undefined, mode: "sandbox", options: expect.anything() },
		]);
		expect(sent).toEqual([{ text: undefined, options: expect.objectContaining({ stagedInput: expect.anything() }) }]);
	});

	it("准备步骤放弃（返回 null）时既不开会话也不发消息，且闸门已释放", async () => {
		let prepareCount = 0;
		const opened: OpenedCall[] = [];
		const sent: SentMessageCall[] = [];
		const prepareCwd = async () => {
			prepareCount += 1;
			return null;
		};
		const openSession = async (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
		};
		const sendMessage = async (text?: string, options?: unknown) => {
			sent.push({ text, options });
			return { status: "sent" as const };
		};
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "C:/workspace",
				executionMode: "sandbox",
				prepareCwd,
				openSession,
				sendMessage,
			}),
		);

		await act(async () => {
			await result.current.send("你好");
		});

		expect(opened).toEqual([]);
		expect(sent).toEqual([]);

		// 闸门释放后仍可重试（用户改个名字再发一次）。
		await act(async () => {
			await result.current.send("你好");
		});
		expect(prepareCount).toBe(2);
	});

	it("does not create a runtime when staging finds no sendable input", async () => {
		stagedSend.nextStageResults.push(null);
		const opened: OpenedCall[] = [];
		const sent: SentMessageCall[] = [];
		const openSession = async (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
		};
		const sendMessage = async (text?: string, options?: unknown) => {
			sent.push({ text, options });
			return { status: "sent" as const };
		};
		const { result } = renderHook(() =>
			useNewSessionSend({ cwd: "C:/workspace", executionMode: "sandbox", openSession, sendMessage }),
		);

		await act(async () => {
			await result.current.send();
		});

		expect(opened).toEqual([]);
		expect(sent).toEqual([]);
	});

	it("准备期间连点第二次发送不会重复触发准备步骤，避免创建出两个项目", async () => {
		const prepared = deferred<string | null>();
		let prepareCount = 0;
		const opened: OpenedCall[] = [];
		const prepareCwd = () => {
			prepareCount += 1;
			return prepared.promise;
		};
		const openSession = (
			cwd: string,
			sessionPath?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			opened.push({ cwd, sessionPath, mode, options });
			options?.onPromptReady?.("runtime-1");
			return Promise.resolve();
		};
		const sendMessage = async () => ({ status: "sent" as const });
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "C:/workspace",
				executionMode: "sandbox",
				prepareCwd,
				openSession,
				sendMessage,
			}),
		);

		let firstSend: Promise<void> | undefined;
		act(() => {
			firstSend = result.current.send();
			void result.current.send();
		});

		expect(prepareCount).toBe(1);

		await act(async () => {
			prepared.resolve("/w/created");
			await firstSend;
		});
		expect(opened).toHaveLength(1);
	});

	it("opens a session without sending a penguin prompt so the first message can go to Grok", async () => {
		const store = getDefaultStore();
		const openedCalls: Array<{ cwd: string; mode?: SessionExecutionMode; options?: OpenSessionOptions }> = [];
		let sentPrompts = 0;
		const openSession = async (
			cwd: string,
			_path?: string,
			mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			openedCalls.push({ cwd, mode, options });
			store.set(activeSessionAtom, {
				cwd: "C:/workspace",
				sessionPath: "/sessions/new.jsonl",
				runtimeId: "runtime-1",
			});
			options?.onPromptReady?.("runtime-1");
		};
		const sendMessage = async () => {
			sentPrompts += 1;
		};
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "C:/workspace",
				executionMode: "sandbox",
				openSession,
				sendMessage,
			}),
		);

		let created: { sessionId: string; cwd: string } | null = null;
		await act(async () => {
			created = await result.current.ensureSession();
		});

		expect(created).toEqual({ sessionId: "runtime-1", cwd: "C:/workspace" });
		expect(sentPrompts).toBe(0);
		expect(stagedSend.stageCalls).toEqual([]);
		expect(openedCalls).toEqual([
			{
				cwd: "C:/workspace",
				mode: "sandbox",
				options: expect.objectContaining({ navigateBeforeCreate: true }),
			},
		]);
		expect(openedCalls[0]?.options).not.toHaveProperty("preserveMessagesBeforeCreate");
		store.set(activeSessionAtom, null);
	});

	it("resolves ensureSession immediately at onPromptReady without waiting for trailing hydration", async () => {
		const store = getDefaultStore();
		const trailingHydration = deferred<void>();
		const openSession = (
			_cwd: string,
			_path?: string,
			_mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			store.set(activeSessionAtom, {
				cwd: "C:/workspace",
				sessionPath: "/sessions/fast.jsonl",
				runtimeId: "runtime-fast",
			});
			options?.onPromptReady?.("runtime-fast");
			return trailingHydration.promise;
		};
		const { result } = renderHook(() =>
			useNewSessionSend({
				cwd: "C:/workspace",
				executionMode: "sandbox",
				openSession,
				sendMessage: async () => undefined,
			}),
		);

		let created: { sessionId: string; cwd: string } | null = null;
		await act(async () => {
			created = await result.current.ensureSession();
		});
		// 即使 openSession 尾部仍在等待 getState/loadSessions，ensureSession 已先行返回，外部 CLI 可立即启动。
		expect(created).toEqual({ sessionId: "runtime-fast", cwd: "C:/workspace" });
		trailingHydration.resolve(undefined);
		store.set(activeSessionAtom, null);
	});

	it("applies the chosen model before starting the new session's first goal", async () => {
		const order: string[] = [];
		const pendingUpdate = deferred<void>();
		const updateSettings = async (sessionId: string, settings: { modelKey?: string }) => {
			order.push(`model:${sessionId}:${settings.modelKey}`);
			await pendingUpdate.promise;
		};
		const startGoal = async (sessionId: string, objective: string) => {
			order.push(`goal:${sessionId}:${objective}`);
			return {
				goalId: "goal-1",
				objective,
				status: "active" as const,
				tokensUsed: 0,
				timeUsedSeconds: 0,
				continuationCount: 0,
				createdAt: "t",
				updatedAt: "t",
			};
		};
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: { session: { startGoal, updateSettings } },
		});
		const openSession = async (
			_cwd: string,
			_path?: string,
			_mode?: SessionExecutionMode,
			options?: OpenSessionOptions,
		) => {
			order.push("session");
			expect(options?.initialGoalModelKey).toBe("test/chosen");
			void options?.onPromptReady?.("runtime-goal");
		};
		const sent: SentMessageCall[] = [];
		const sendMessage = async (text?: string, options?: unknown) => {
			sent.push({ text, options });
		};
		const { result } = renderHook(() =>
			useNewSessionSend({ cwd: "C:/workspace", executionMode: "sandbox", openSession, sendMessage }),
		);

		let started: Awaited<ReturnType<typeof result.current.startGoal>> | undefined;
		const store = getDefaultStore();
		const before = store.get(selectedModelAtom);
		store.set(selectedModelAtom, "test/chosen");
		try {
			let promise: Promise<Awaited<ReturnType<typeof result.current.startGoal>>>;
			await act(async () => {
				promise = result.current.startGoal("Finish the release");
				await Promise.resolve();
			});
			expect(order).toEqual(["session", "model:runtime-goal:test/chosen"]);
			await act(async () => {
				pendingUpdate.resolve();
				started = await promise;
			});
		} finally {
			store.set(selectedModelAtom, before);
		}

		expect(order).toEqual(["session", "model:runtime-goal:test/chosen", "goal:runtime-goal:Finish the release"]);
		expect(started).toMatchObject({ sessionId: "runtime-goal", state: { status: "active" } });
		expect(sent).toEqual([]);
		expect(stagedSend.stageCalls).toEqual([]);
	});
});
