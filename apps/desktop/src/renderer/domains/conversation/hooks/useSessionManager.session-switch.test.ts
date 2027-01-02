// @vitest-environment jsdom

import { createConversationUserMessage } from "@shared/conversation";
import { type InputSegment, segmentsToText } from "@shared/lib/input-tokens";
import type { ChatConversationItem, OpenSessionOptions, SessionExecutionMode } from "@shared/store/atoms";
import { getDefaultStore } from "jotai";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withSessionAttach } from "./session-attach.fixture";

const mocks = vi.hoisted(() => {
	const state = {
		navigateTargets: [] as unknown[],
		navigateHandler: null as ((target?: unknown) => Promise<void>) | null,
		perfBegins: [] as unknown[][],
		perfCompletes: [] as unknown[][],
		perfMarks: [] as unknown[][],
		promptCalls: [] as unknown[][],
		promptHandler: null as (() => Promise<void>) | null,
		applyLocalRename: vi.fn(),
		ensureLocalSession: vi.fn(),
		loadSessions: vi.fn(async (_cwd?: string) => undefined),
		navigate: async (target?: unknown) => {
			state.navigateTargets.push(target);
			if (state.navigateHandler) return state.navigateHandler(target);
			return undefined;
		},
		perfSessionSwitchBegin: (...args: unknown[]) => {
			state.perfBegins.push(args);
			return "00000000-0000-4000-8000-000000000001";
		},
		perfSessionSwitchComplete: (...args: unknown[]) => {
			state.perfCompletes.push(args);
		},
		perfSessionSwitchMark: (...args: unknown[]) => {
			state.perfMarks.push(args);
		},
		prompt: (...args: unknown[]) => {
			state.promptCalls.push(args);
			return state.promptHandler ? state.promptHandler() : Promise.resolve();
		},
	};
	return state;
});

function visibleTexts(messages: readonly ChatConversationItem[]): Array<string | undefined> {
	return messages.flatMap((message) => (message.kind === "event" ? [] : [message.text]));
}

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => mocks.navigate,
}));

vi.mock("@domains/project/hooks/useProjects", () => ({
	useProjectActions: () => ({
		applyLocalRename: mocks.applyLocalRename,
		ensureLocalSession: mocks.ensureLocalSession,
		loadSessions: mocks.loadSessions,
	}),
}));

vi.mock("@domains/plugins/runtime/plugin-events", () => ({
	waitForPluginHostReady: async () => undefined,
	waitForPluginHostFirstReady: async () => undefined,
}));

vi.mock("@domains/plugins/runtime/plugin-host-bridge", () => ({
	pluginSendMessageRef: { current: null },
}));

vi.mock("@shared/i18n", () => ({
	i18n: { t: (key: string) => key },
}));

vi.mock("@shared/lib/app-monitor-events", () => ({
	BUILTIN_KNOWLEDGE_RETRIEVAL_ACTION_ID: "builtin:knowledge-retrieval",
	recordInputActionsUsed: vi.fn(),
	recordInputContextUsed: vi.fn(),
}));

vi.mock("@shared/lib/perf-session-switch", () => ({
	perfSessionSwitchBegin: mocks.perfSessionSwitchBegin,
	perfSessionSwitchComplete: mocks.perfSessionSwitchComplete,
	perfSessionSwitchMark: mocks.perfSessionSwitchMark,
}));

vi.mock("../services/context-composition-cache", () => ({
	resolveSessionContextComposition: () => undefined,
	writeCachedContextComposition: vi.fn(),
}));

interface SessionManagerProbe {
	openSession(
		cwd: string,
		sessionPath?: string,
		executionMode?: SessionExecutionMode,
		options?: OpenSessionOptions,
	): Promise<void>;
	sendMessage(): Promise<unknown>;
}

interface Deferred<T> {
	promise: Promise<T>;
	resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
	let resolvePromise: ((value: T) => void) | undefined;
	const promise = new Promise<T>((resolve) => {
		resolvePromise = resolve;
	});
	return {
		promise,
		resolve(value) {
			resolvePromise?.(value);
		},
	};
}

function installStorage(): void {
	const values = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		clear: () => values.clear(),
		getItem: (key: string) => values.get(key) ?? null,
		removeItem: (key: string) => void values.delete(key),
		setItem: (key: string, value: string) => void values.set(key, value),
	});
}

function userHistory(text: string, entryId: string) {
	return [
		{
			type: "message" as const,
			entryId,
			message: { role: "user" as const, content: text, timestamp: 1 },
		},
	];
}

const cwd = "C:\\workspace";
const firstSessionPath = "C:\\sessions\\first.jsonl";
const firstCanonicalPath = "C:\\sessions\\first.conversation.jsonl";
const secondSessionPath = "C:\\sessions\\second.jsonl";

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let manager: SessionManagerProbe | null = null;
let pendingPrompt: Deferred<void> | null = null;

beforeEach(() => {
	installStorage();
	vi.resetModules();
	vi.clearAllMocks();
	mocks.navigateTargets.length = 0;
	mocks.navigateHandler = null;
	mocks.perfBegins.length = 0;
	mocks.perfCompletes.length = 0;
	mocks.perfMarks.length = 0;
	mocks.promptCalls.length = 0;
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	container = document.createElement("div");
	document.body.append(container);
	pendingPrompt = deferred<void>();
	mocks.promptHandler = () => pendingPrompt?.promise ?? Promise.resolve();
});

afterEach(async () => {
	pendingPrompt?.resolve(undefined);
	await act(async () => {
		await Promise.resolve();
		root?.unmount();
	});
	container?.remove();
	root = null;
	container = null;
	manager = null;
	pendingPrompt = null;
	vi.unstubAllGlobals();
});

it("切回仍在执行的会话时保留尚未进入历史快照的乐观用户消息", { timeout: 30_000 }, async () => {
	const { activeSessionAtom, chatMessagesAtom, inputSegmentsAtom, inputValueAtom, mentionedFilesAtom } = await import(
		"@shared/store/atoms"
	);
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const inputSegments: InputSegment[] = [
		{ kind: "text", text: "keep " },
		{ kind: "file", path: "C:/workspace/screenshot.png" },
		{ kind: "text", text: " as a file" },
	];
	const inputText = segmentsToText(inputSegments);
	store.set(activeSessionAtom, {
		cwd,
		runtimeId: "runtime-first",
		sessionPath: firstSessionPath,
	});
	store.set(chatMessagesAtom, []);
	store.set(inputValueAtom, inputText);
	store.set(inputSegmentsAtom, inputSegments);
	store.set(mentionedFilesAtom, [{ path: "C:/workspace/screenshot.png", name: "screenshot.png", isDirectory: false }]);

	const getFullHistory = vi.fn(async () => []);
	const createCalls: unknown[][] = [];
	const sessionApi = {
		autoTitle: vi.fn(),
		create: async (config: { sessionPath?: string }, ...rest: unknown[]) => {
			createCalls.push([config, ...rest]);
			return {
				cwd,
				sessionId: config.sessionPath === firstSessionPath ? "runtime-first" : "runtime-second",
				sessionPath: config.sessionPath === firstSessionPath ? firstCanonicalPath : secondSessionPath,
			};
		},
		getFullHistory,
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async (sessionId: string) =>
			sessionId === "runtime-first" ? firstSessionPath : secondSessionPath,
		),
		openViewer: vi.fn(async () => ({ history: [] })),
		getState: vi.fn(async (sessionId: string) => ({
			activeToolNames: [],
			contextPercent: null,
			contextWindow: 128_000,
			executionMode: "full-access" as const,
			isStreaming: sessionId === "runtime-first",
			messageCount: 0,
			model: null,
			scenario: "project" as const,
		})),
		prompt: mocks.prompt,
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let sendPromise: Promise<unknown> | undefined;
	await act(async () => {
		sendPromise = manager?.sendMessage();
		await Promise.resolve();
	});
	expect(mocks.promptCalls).toEqual([
		[
			"runtime-first",
			expect.objectContaining({
				text: inputText,
				attachments: [{ kind: "file", path: "C:/workspace/screenshot.png" }],
			}),
			undefined,
		],
	]);
	expect(visibleTexts(store.get(chatMessagesAtom))).toContain(inputText);
	expect(store.get(chatMessagesAtom).find((message) => message.kind === "user")).toMatchObject({
		inputSegments,
		attachments: [{ kind: "file", path: "C:/workspace/screenshot.png" }],
	});

	await act(async () => {
		await manager?.openSession(cwd, secondSessionPath);
		await manager?.openSession(cwd, firstSessionPath);
	});

	// canonical 历史仍为空，但按 runtimeId 保存的待确认气泡必须跨过会话水合继续显示。
	expect(visibleTexts(store.get(chatMessagesAtom))).toContain(inputText);
	expect(store.get(activeSessionAtom)?.sessionPath).toBe(firstCanonicalPath);
	expect(mocks.perfBegins).toHaveLength(2);
	expect(createCalls).toEqual([
		[
			expect.objectContaining({ sessionPath: secondSessionPath }),
			"conversation",
			{ interactionId: "00000000-0000-4000-8000-000000000001" },
		],
		[
			expect.objectContaining({ sessionPath: firstSessionPath }),
			"conversation",
			{ interactionId: "00000000-0000-4000-8000-000000000001" },
		],
	]);
	expect(mocks.perfCompletes).toContainEqual(["completed", "00000000-0000-4000-8000-000000000001"]);

	pendingPrompt?.resolve(undefined);
	await sendPromise;
});

it("普通发送后立即进入忙碌态，整轮结束才退出", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, chatMessagesAtom, inputValueAtom, isConversationBusyAtom, isStreamingAtom } =
		await import("@shared/store/atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	store.set(activeSessionAtom, { cwd, runtimeId: "runtime-first", sessionPath: firstSessionPath });
	store.set(chatMessagesAtom, []);
	store.set(inputValueAtom, "halo");
	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(),
		getFullHistory: vi.fn(async () => []),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => firstSessionPath),
		getState: vi.fn(),
		openViewer: vi.fn(async () => ({ history: [] })),
		prompt: mocks.prompt,
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let sendPromise: Promise<unknown> | undefined;
	await act(async () => {
		sendPromise = manager?.sendMessage();
		await Promise.resolve();
	});

	// prompt IPC 尚未返回（admission/整轮仍在进行），界面已经显示正在回复与停止按钮。
	expect(store.get(isStreamingAtom)).toBe(true);
	expect(store.get(isConversationBusyAtom)).toBe(true);

	pendingPrompt?.resolve(undefined);
	await act(async () => {
		await sendPromise;
	});
	expect(store.get(isStreamingAtom)).toBe(false);
});

it("新会话先导航并完成一帧绘制，再创建 runtime，同时保留暂存消息", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, chatMessagesAtom, pendingSessionCreationAtom } = await import("@shared/store/atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const frames: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		frames.push(callback);
		return frames.length;
	});
	let promptReadyCount = 0;
	let createCount = 0;
	const onPromptReady = () => {
		promptReadyCount += 1;
	};
	const sessionApi = {
		autoTitle: vi.fn(),
		create: async () => {
			createCount += 1;
			return {
				cwd,
				sessionId: "runtime-new",
				sessionPath: firstCanonicalPath,
			};
		},
		getFullHistory: vi.fn(async () => []),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => firstCanonicalPath),
		getState: vi.fn(async () => ({
			activeToolNames: [],
			contextPercent: null,
			contextWindow: 128_000,
			executionMode: "sandbox" as const,
			isStreaming: false,
			messageCount: 0,
			model: null,
			scenario: "project" as const,
		})),
		prompt: vi.fn(),
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, null);
	const stagedUser = createConversationUserMessage({ id: "staged-user", text: "hello" });
	store.set(chatMessagesAtom, [stagedUser]);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let opening: Promise<void> | undefined;
	await act(async () => {
		opening = manager?.openSession(cwd, undefined, "sandbox", {
			navigateBeforeCreate: true,
			preserveMessagesBeforeCreate: true,
			onPromptReady,
			interactionId: "interaction-new",
		});
		await Promise.resolve();
	});

	expect(mocks.navigateTargets).toContainEqual({ to: "/" });
	expect(createCount).toBe(0);
	expect(store.get(pendingSessionCreationAtom)).toEqual({ cwd, interactionId: "interaction-new" });
	expect(store.get(chatMessagesAtom)).toEqual([stagedUser]);

	await act(async () => {
		frames.shift()?.(0);
		frames.shift()?.(16);
		await opening;
	});

	expect(createCount).toBe(1);
	expect(promptReadyCount).toBe(1);
	expect(store.get(pendingSessionCreationAtom)).toBeNull();
	expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-new");
	expect(store.get(chatMessagesAtom)).toEqual([stagedUser]);
});

it("新会话没有 interactionId 时，创建完成后不再停在正在创建", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, pendingSessionCreationAtom } = await import("@shared/store/atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const frames: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		frames.push(callback);
		return frames.length;
	});
	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(async () => ({
			cwd,
			sessionId: "runtime-new",
			sessionPath: firstCanonicalPath,
		})),
		getFullHistory: vi.fn(async () => []),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => firstCanonicalPath),
		getState: vi.fn(async () => ({
			activeToolNames: [],
			contextPercent: null,
			contextWindow: 128_000,
			executionMode: "sandbox" as const,
			isStreaming: false,
			messageCount: 0,
			model: null,
			scenario: "project" as const,
		})),
		prompt: vi.fn(),
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, null);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let opening: Promise<void> | undefined;
	await act(async () => {
		opening = manager?.openSession(cwd, undefined, "sandbox", { navigateBeforeCreate: true });
		await Promise.resolve();
	});

	expect(store.get(pendingSessionCreationAtom)).toEqual({ cwd, interactionId: "" });

	await act(async () => {
		frames.shift()?.(0);
		frames.shift()?.(16);
		await opening;
	});

	expect(store.get(pendingSessionCreationAtom)).toBeNull();
	expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-new");
});

it("已有会话先提交加载态，快速切换时只有最后一次打开可以提交", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, chatMessagesAtom, pendingSessionOpenAtom } = await import("@shared/store/atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const frames: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		frames.push(callback);
		return frames.length;
	});
	const firstCreate = deferred<{ cwd: string; sessionId: string; sessionPath: string }>();
	const secondCreate = deferred<{ cwd: string; sessionId: string; sessionPath: string }>();
	const firstViewer = deferred<{ history: ReturnType<typeof userHistory> }>();
	const secondViewer = deferred<{ history: ReturnType<typeof userHistory> }>();
	const createCalls: unknown[][] = [];
	const openViewerPaths: string[] = [];
	const sessionApi = {
		autoTitle: vi.fn(),
		create: (config: { sessionPath?: string }, ...rest: unknown[]) => {
			createCalls.push([config, ...rest]);
			return config.sessionPath === firstSessionPath ? firstCreate.promise : secondCreate.promise;
		},
		getFullHistory: vi.fn(async (sessionId: string) =>
			sessionId === "runtime-second" ? userHistory("second preview", "second-preview") : [],
		),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async (sessionId: string) =>
			sessionId === "runtime-first" ? firstCanonicalPath : secondSessionPath,
		),
		openViewer: (path: string) => {
			openViewerPaths.push(path);
			return path === firstSessionPath ? firstViewer.promise : secondViewer.promise;
		},
		getState: vi.fn(async () => ({
			activeToolNames: [],
			contextPercent: null,
			contextWindow: 128_000,
			executionMode: "full-access" as const,
			isStreaming: false,
			messageCount: 0,
			model: null,
			scenario: "project" as const,
		})),
		prompt: vi.fn(),
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, { cwd, runtimeId: "runtime-current", sessionPath: "C:\\sessions\\current.jsonl" });
	store.set(chatMessagesAtom, [createConversationUserMessage({ id: "old", text: "old session" })]);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let firstOpening: Promise<void> | undefined;
	await act(async () => {
		firstOpening = manager?.openSession(cwd, firstSessionPath, undefined, { interactionId: "open-first" });
		await Promise.resolve();
		await Promise.resolve();
	});

	expect(store.get(pendingSessionOpenAtom)).toEqual({
		cwd,
		interactionId: "open-first",
		sessionPath: firstSessionPath,
	});
	expect(store.get(activeSessionAtom)).toBeNull();
	expect(store.get(chatMessagesAtom)).toEqual([]);
	expect(createCalls).toEqual([]);
	expect(openViewerPaths).toEqual([firstSessionPath]);

	let secondOpening: Promise<void> | undefined;
	await act(async () => {
		secondOpening = manager?.openSession(cwd, secondSessionPath, undefined, { interactionId: "open-second" });
		await Promise.resolve();
		await Promise.resolve();
	});
	expect(store.get(pendingSessionOpenAtom)?.interactionId).toBe("open-second");

	await act(async () => {
		secondViewer.resolve({ history: userHistory("second preview", "second-preview") });
		await Promise.resolve();
	});
	expect(store.get(activeSessionAtom)).toBeNull();
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["second preview"]);
	expect(mocks.perfMarks).toContainEqual(["session-preview-history-committed", "open-second"]);
	expect(mocks.perfMarks).not.toContainEqual(["session-create-end", "open-second"]);
	expect(createCalls).toEqual([]);
	const previewMessages = store.get(chatMessagesAtom);

	await act(async () => {
		frames.shift()?.(0);
		frames.shift()?.(16);
		await Promise.resolve();
	});
	expect(createCalls).toEqual([
		[expect.objectContaining({ sessionPath: secondSessionPath }), "conversation", { interactionId: "open-second" }],
	]);

	await act(async () => {
		secondCreate.resolve({ cwd, sessionId: "runtime-second", sessionPath: secondSessionPath });
		await secondOpening;
	});
	expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-second");
	expect(store.get(pendingSessionOpenAtom)).toBeNull();
	expect(store.get(chatMessagesAtom)).toBe(previewMessages);
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(mocks.perfMarks).toContainEqual(["session-history-commit-skipped-equivalent", "open-second"]);

	await act(async () => {
		firstViewer.resolve({ history: userHistory("stale first preview", "first-preview") });
		firstCreate.resolve({ cwd, sessionId: "runtime-first", sessionPath: firstCanonicalPath });
		await firstOpening;
	});

	expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-second");
	expect(store.get(chatMessagesAtom)).toBe(previewMessages);
	expect(mocks.perfCompletes).toContainEqual(["cancelled", "open-first"]);
	expect(mocks.perfCompletes).toContainEqual(["completed", "open-second"]);
});

it("会话恢复期间立即接受发送并在订阅就绪后派发到目标 Runtime", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, chatMessagesAtom, inputValueAtom, pendingSessionOpenAtom } = await import(
		"@shared/store/atoms"
	);
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const frames: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		frames.push(callback);
		return frames.length;
	});
	const subscribeCalls: unknown[][] = [];
	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(async () => ({ cwd, sessionId: "runtime-second", sessionPath: secondSessionPath })),
		getFullHistory: vi.fn(async () => userHistory("history", "history-user")),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => secondSessionPath),
		getState: vi.fn(async () => ({
			activeToolNames: [],
			contextPercent: null,
			contextWindow: 128_000,
			executionMode: "full-access" as const,
			isStreaming: false,
			messageCount: 1,
			model: null,
			scenario: "project" as const,
		})),
		openViewer: vi.fn(async () => ({ history: userHistory("history", "history-user") })),
		prompt: mocks.prompt,
		subscribe: async (...args: unknown[]) => {
			subscribeCalls.push(args);
			return () => {};
		},
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn(async () => []) },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, { cwd, runtimeId: "runtime-current", sessionPath: firstSessionPath });
	store.set(chatMessagesAtom, []);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let opening: Promise<void> | undefined;
	let sending: Promise<unknown> | undefined;
	await act(async () => {
		opening = manager?.openSession(cwd, secondSessionPath, undefined, { interactionId: "open-send" });
		await Promise.resolve();
		await Promise.resolve();
		store.set(inputValueAtom, "send while restoring");
		sending = manager?.sendMessage();
		await Promise.resolve();
	});

	expect(store.get(pendingSessionOpenAtom)?.interactionId).toBe("open-send");
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["history", "send while restoring"]);
	expect(store.get(inputValueAtom)).toBe("");
	expect(mocks.promptCalls).toEqual([]);

	await act(async () => {
		frames.shift()?.(0);
		frames.shift()?.(16);
		await opening;
		await Promise.resolve();
	});
	expect(subscribeCalls).toContainEqual(["runtime-second", expect.any(Function)]);
	expect(mocks.promptCalls).toEqual([
		["runtime-second", expect.objectContaining({ text: "send while restoring" }), undefined],
	]);
	const messagesAfterDispatch = store.get(chatMessagesAtom);
	expect(visibleTexts(messagesAfterDispatch)).toEqual(["history", "send while restoring", ""]);
	expect(messagesAfterDispatch.at(-1)).toMatchObject({
		kind: "agent",
		role: "assistant",
		phase: "streaming",
	});

	pendingPrompt?.resolve(undefined);
	await sending;
});

it("已有会话创建失败时退出加载态并保留可诊断错误", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, chatMessagesAtom, pendingSessionOpenAtom } = await import("@shared/store/atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const failure = new Error("restore failed");
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: {
				autoTitle: vi.fn(),
				create: vi.fn(async () => Promise.reject(failure)),
				openViewer: vi.fn(async () => ({ history: [] })),
				prompt: vi.fn(),
			},
		},
	});
	store.set(activeSessionAtom, { cwd, runtimeId: "runtime-current", sessionPath: firstSessionPath });
	store.set(chatMessagesAtom, []);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});
	await act(async () => {
		await manager?.openSession(cwd, secondSessionPath, undefined, { interactionId: "open-failed" });
	});

	expect(store.get(pendingSessionOpenAtom)).toBeNull();
	expect(store.get(activeSessionAtom)).toBeNull();
	expect(store.get(chatMessagesAtom).at(-1)).toMatchObject({
		kind: "agent",
		blocks: [expect.objectContaining({ type: "error", text: failure.message })],
	});
	expect(mocks.perfCompletes).toContainEqual(["failed", "open-failed"]);
});

it(
	"worktree 已删除的会话：跳到项目新会话页落地前一直算「正在打开」，落地后才弹说明舞台",
	{ timeout: 10_000 },
	async () => {
		const { activeSessionAtom, chatMessagesAtom, pendingSessionOpenAtom } = await import("@shared/store/atoms");
		const { removedWorktreeSessionAtom } = await import("../components/RemovedWorktreeSessionStage");
		const { useSessionManager } = await import("./useSessionManager");
		const store = getDefaultStore();
		const worktree = "C:\\vetta\\worktrees\\widgets-1\\vetta-gone";
		const failure = new Error(
			`Error invoking remote method 'vetta:session:create': Error: The worktree this conversation ran in has been removed: ${worktree}`,
		);
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				batchTasks: { resumeTaskWithText: vi.fn() },
				config: { get: vi.fn() },
				dialog: { persistImages: vi.fn() },
				session: {
					autoTitle: vi.fn(),
					create: vi.fn(async () => Promise.reject(failure)),
					openViewer: vi.fn(async () => ({ history: [] })),
					prompt: vi.fn(),
				},
			},
		});
		store.set(activeSessionAtom, { cwd, runtimeId: "runtime-current", sessionPath: firstSessionPath });
		store.set(chatMessagesAtom, []);
		store.set(removedWorktreeSessionAtom, null);
		const landing = deferred<undefined>();
		const targets: unknown[] = [];
		mocks.navigateHandler = async (target?: unknown) => {
			targets.push(target);
			if ((target as { to?: string }).to === "/new-session/$cwd") await landing.promise;
			return undefined;
		};

		function Probe() {
			manager = useSessionManager();
			return null;
		}

		await act(async () => {
			root = createRoot(container as HTMLDivElement);
			root.render(createElement(Probe));
		});
		await act(async () => {
			await manager?.openSession(cwd, secondSessionPath, undefined, { interactionId: "open-removed-worktree" });
		});

		expect(targets.at(-1)).toEqual({ to: "/new-session/$cwd", params: { cwd: encodeURIComponent(cwd) } });
		// 根路由守卫只在没有「正在打开」时才把「/」带去「对话」；跳转落地前必须还挂着。
		expect(store.get(pendingSessionOpenAtom)?.sessionPath).toBe(secondSessionPath);
		expect(store.get(removedWorktreeSessionAtom)).toBeNull();

		await act(async () => {
			landing.resolve(undefined);
			await landing.promise;
		});

		expect(store.get(pendingSessionOpenAtom)).toBeNull();
		expect(store.get(removedWorktreeSessionAtom)).toEqual({
			sessionPath: secondSessionPath,
			worktreeCwd: worktree,
			projectCwd: cwd,
		});
		mocks.navigateHandler = null;
	},
);

it("只读历史预览失败时回退到 Runtime 历史水合", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, chatMessagesAtom, pendingSessionOpenAtom } = await import("@shared/store/atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(async () => ({
			cwd,
			sessionId: "runtime-fallback",
			sessionPath: firstCanonicalPath,
		})),
		// The attach snapshot carries the Runtime history.
		getFullHistory: vi.fn(async () => userHistory("runtime fallback", "fallback-user")),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => firstCanonicalPath),
		getState: vi.fn(async () => ({
			activeToolNames: [],
			contextPercent: null,
			contextWindow: 128_000,
			executionMode: "full-access" as const,
			isStreaming: false,
			messageCount: 1,
			model: null,
			scenario: "project" as const,
		})),
		openViewer: vi.fn(async () => Promise.reject(new Error("preview unavailable"))),
		prompt: vi.fn(),
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, null);
	store.set(chatMessagesAtom, []);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});
	await act(async () => {
		await manager?.openSession(cwd, firstSessionPath, undefined, { interactionId: "open-fallback" });
	});

	expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-fallback");
	expect(store.get(pendingSessionOpenAtom)).toBeNull();
	// The whole history is mapped when the renderer is idle.
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["runtime fallback"]);
	expect(mocks.perfMarks).toContainEqual(["session-preview-history-failed", "open-fallback"]);
	expect(mocks.perfCompletes).toContainEqual(["completed", "open-fallback"]);
});

// 回归：session.prompt 的 IPC 直到整轮 turn 结束才 resolve。首发派发一旦被 await，
// getState 回填（scenario / activeToolNames / 上下文用量）与 pending 过渡的结束都会
// 被推迟到本轮流式输出之后，期间 scenario=null 会让插件页签与输入栏动作整体消失。
it("新会话首发不等整轮 prompt 跑完就回填会话状态", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, activeToolNamesAtom, chatMessagesAtom, currentScenarioAtom, pendingSessionCreationAtom } =
		await import("@shared/store/atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const frames: FrameRequestCallback[] = [];
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		frames.push(callback);
		return frames.length;
	});
	// 整轮 turn 尚未结束：onPromptReady 永不 resolve。
	const runningTurn = deferred<void>();
	let promptReadyCount = 0;
	const onPromptReady = async () => {
		promptReadyCount += 1;
		await runningTurn.promise;
	};
	const getStateIds: string[] = [];
	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(async () => ({ cwd, sessionId: "runtime-new", sessionPath: firstCanonicalPath })),
		getFullHistory: vi.fn(async () => []),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => firstCanonicalPath),
		getState: async (sessionId: string) => {
			getStateIds.push(sessionId);
			return {
				activeToolNames: ["read_file"],
				contextPercent: null,
				contextWindow: 128_000,
				executionMode: "sandbox" as const,
				isStreaming: true,
				messageCount: 0,
				model: null,
				scenario: "conversation" as const,
			};
		},
		prompt: vi.fn(),
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, null);
	store.set(chatMessagesAtom, [createConversationUserMessage({ id: "staged-user", text: "design something" })]);
	store.set(currentScenarioAtom, "conversation");
	store.set(activeToolNamesAtom, new Set(["read_file"]));

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let opening: Promise<void> | undefined;
	await act(async () => {
		opening = manager?.openSession(cwd, undefined, "sandbox", {
			navigateBeforeCreate: true,
			preserveMessagesBeforeCreate: true,
			onPromptReady,
			interactionId: "interaction-running-turn",
		});
		await Promise.resolve();
	});

	await act(async () => {
		frames.shift()?.(0);
		frames.shift()?.(16);
		await opening;
	});

	expect(promptReadyCount).toBe(1);
	// 首条 Prompt 仍在跑，但会话状态必须已经回填，插件插槽不能因 scenario=null 消失。
	expect(getStateIds).toContain("runtime-new");
	expect(store.get(currentScenarioAtom)).toBe("conversation");
	expect(store.get(activeToolNamesAtom)).toEqual(new Set(["read_file"]));
	// pending 过渡也不能挂到整轮结束，否则本轮内的后续发送会一直等下去。
	expect(store.get(pendingSessionCreationAtom)).toBeNull();

	runningTurn.resolve(undefined);
});

it("新会话首发在建会话途中被切走时不留下全局忙碌态", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, inputValueAtom, isConversationBusyAtom, pendingSessionSendAtom } = await import(
		"@shared/store/atoms"
	);
	const { useSessionManager } = await import("./useSessionManager");
	const { useNewSessionSend } = await import("../components/new-session/useNewSessionSend");
	const store = getDefaultStore();
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
	const newRuntimeCreated = deferred<{ cwd: string; sessionId: string; sessionPath: string }>();
	// 记录派发到 Runtime 的首条消息；被取代的会话不应收到任何一条。
	const dispatchedPrompts: unknown[][] = [];
	const prompt = async (...args: unknown[]) => {
		dispatchedPrompts.push(args);
	};
	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(async (config: { sessionPath?: string }) =>
			config.sessionPath === undefined
				? newRuntimeCreated.promise
				: { cwd, sessionId: "runtime-second", sessionPath: secondSessionPath },
		),
		getFullHistory: vi.fn(async () => userHistory("older", "entry-1")),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => secondSessionPath),
		openViewer: vi.fn(async () => ({ history: userHistory("older", "entry-1") })),
		getState: vi.fn(async () => ({
			activeToolNames: [],
			contextPercent: null,
			contextWindow: 128_000,
			executionMode: "full-access" as const,
			isStreaming: false,
			messageCount: 1,
			model: null,
			scenario: "project" as const,
		})),
		prompt,
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, null);
	store.set(pendingSessionSendAtom, null);
	store.set(inputValueAtom, "hello");

	let send: ((text?: string) => Promise<void>) | undefined;
	function Probe() {
		manager = useSessionManager();
		const newSession = useNewSessionSend({
			cwd,
			executionMode: "full-access",
			openSession: manager.openSession,
			sendMessage: manager.sendMessage,
		});
		send = newSession.send;
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	let sending: Promise<void> | undefined;
	await act(async () => {
		sending = send?.();
		await new Promise((resolve) => setTimeout(resolve, 20));
	});
	// 建会话已在途：首发挂起，还没有任何消息派发出去。
	expect(store.get(pendingSessionSendAtom)).not.toBeNull();
	expect(dispatchedPrompts).toEqual([]);

	// 用户在 session.create 返回前切到另一个已有会话。
	await act(async () => {
		await manager?.openSession(cwd, secondSessionPath);
	});
	await act(async () => {
		newRuntimeCreated.resolve({ cwd, sessionId: "runtime-new", sessionPath: firstCanonicalPath });
		await sending;
		await new Promise((resolve) => setTimeout(resolve, 20));
	});

	expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-second");
	expect(store.get(pendingSessionSendAtom)).toBeNull();
	expect(store.get(isConversationBusyAtom)).toBe(false);
	// 首条消息不会派发到被取代的 Runtime，也不会写进切到的会话的输入框。
	expect(dispatchedPrompts).toEqual([]);
	expect(store.get(inputValueAtom)).toBe("");
});

it(
	"打开尚未出现在列表里的远端分叉会话时，在 session.create 阻塞期间就会先刷新侧边栏列表",
	{ timeout: 10_000 },
	async () => {
		const { activeSessionAtom, pendingSessionOpenAtom, sessionsMapAtom } = await import("@shared/store/atoms");
		const { useSessionManager } = await import("./useSessionManager");
		const store = getDefaultStore();
		const remoteCwd = "ssh://host-1/srv/app";
		const sourcePath = "C:\\sessions\\--ssh---host-1-srv-app--\\source.conversation.jsonl";
		const forkedPath = "C:\\sessions\\--ssh---host-1-srv-app--\\forked.conversation.jsonl";
		const frames: FrameRequestCallback[] = [];
		vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
			frames.push(callback);
			return frames.length;
		});
		const createDeferred = deferred<{ cwd: string; sessionId: string; sessionPath: string }>();
		const createdRequests: Array<{ cwd?: string; sessionPath?: string }> = [];
		const reloadedCwds: string[] = [];
		mocks.loadSessions.mockImplementationOnce(async (targetCwd?: string) => {
			if (!targetCwd) return;
			reloadedCwds.push(targetCwd);
			if (targetCwd === remoteCwd) {
				store.set(sessionsMapAtom, (prev) => {
					const next = new Map(prev);
					next.set(remoteCwd, [
						{
							id: "forked",
							path: forkedPath,
							cwd: remoteCwd,
							firstMessage: "forked message",
							modifiedAt: 2,
							parentSessionPath: sourcePath,
							parentEntryId: "entry-1",
						},
						...(prev.get(remoteCwd) ?? []),
					]);
					return next;
				});
			}
		});
		const sessionApi = {
			autoTitle: vi.fn(),
			create: vi.fn((config: { cwd?: string; sessionPath?: string }) => {
				createdRequests.push(config);
				return createDeferred.promise;
			}),
			getFullHistory: vi.fn(async () => userHistory("forked message", "entry-1")),
			getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
			getSessionPath: vi.fn(async () => forkedPath),
			openViewer: vi.fn(async () => ({ history: userHistory("forked message", "entry-1") })),
			getState: vi.fn(async () => ({
				activeToolNames: [],
				contextPercent: null,
				contextWindow: 128_000,
				executionMode: "full-access" as const,
				isStreaming: false,
				messageCount: 1,
				model: null,
				scenario: "project" as const,
				parentSessionPath: sourcePath,
				parentEntryId: "entry-1",
			})),
			prompt: vi.fn(),
			subscribe: vi.fn(async () => vi.fn()),
			updateSettings: vi.fn(async () => undefined),
		};
		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				batchTasks: { resumeTaskWithText: vi.fn() },
				config: { get: vi.fn() },
				dialog: { persistImages: vi.fn() },
				session: withSessionAttach(sessionApi),
			},
		});
		store.set(activeSessionAtom, { cwd: remoteCwd, runtimeId: "runtime-source", sessionPath: sourcePath });
		store.set(
			sessionsMapAtom,
			new Map([
				[
					remoteCwd,
					[
						{
							id: "source",
							path: sourcePath,
							cwd: remoteCwd,
							firstMessage: "source",
							modifiedAt: 1,
						},
					],
				],
			]),
		);

		function Probe() {
			manager = useSessionManager();
			return null;
		}

		await act(async () => {
			root = createRoot(container as HTMLDivElement);
			root.render(createElement(Probe));
		});

		let opening: Promise<void> | undefined;
		await act(async () => {
			opening = manager?.openSession(remoteCwd, forkedPath, undefined, { interactionId: "open-remote-fork" });
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => {
			frames.shift()?.(0);
			frames.shift()?.(16);
			await Promise.resolve();
		});

		// 远端 session.create 仍在途，但侧边栏已先刷出新分叉条目且 pending 选择态已指向它。
		expect(createdRequests).toHaveLength(1);
		expect(store.get(activeSessionAtom)).toBeNull();
		expect(store.get(pendingSessionOpenAtom)?.sessionPath).toBe(forkedPath);
		expect(reloadedCwds).toEqual([remoteCwd]);
		expect(
			store
				.get(sessionsMapAtom)
				.get(remoteCwd)
				?.map((item) => item.path),
		).toEqual([forkedPath, sourcePath]);

		await act(async () => {
			createDeferred.resolve({ cwd: remoteCwd, sessionId: "runtime-forked", sessionPath: forkedPath });
			await opening;
		});
		expect(store.get(activeSessionAtom)?.sessionPath).toBe(forkedPath);
	},
);

it("启动恢复指向已删除的会话时清掉旧位置并静默退回", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, lastActiveSessionAtom } = await import("@shared/store/atoms");
	const { INITIAL_SPACES, spacesAtom } = await import("@shared/store/spaces");
	const { toastsAtom } = await import("@shared/store/toast-atoms");
	const { useSessionManager } = await import("./useSessionManager");
	const store = getDefaultStore();
	const missingPath = "C:\\sessions\\deleted.conversation.jsonl";
	const savedLocation = { kind: "conversation" as const, cwd, path: missingPath };
	const failure = new Error(
		`Error invoking remote method 'vetta:session:create': Error: No RuntimeHost session backend owns ${missingPath}`,
	);
	store.set(spacesAtom, { ...INITIAL_SPACES, locations: { main: savedLocation } });
	store.set(lastActiveSessionAtom, { cwd, sessionPath: missingPath });
	store.set(activeSessionAtom, null);
	store.set(toastsAtom, []);
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: {
				autoTitle: vi.fn(),
				create: vi.fn(async () => Promise.reject(failure)),
				openViewer: vi.fn(async () => ({ history: [] })),
				prompt: vi.fn(),
			},
		},
	});

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});
	await act(async () => {
		await manager?.openSession(cwd, missingPath, undefined, {
			interactionId: "restore-missing",
			quietMissingSession: true,
		});
	});

	expect(store.get(activeSessionAtom)).toBeNull();
	expect(store.get(lastActiveSessionAtom)).toBeNull();
	expect(store.get(spacesAtom).locations).toEqual({});
	expect(store.get(toastsAtom)).toEqual([]);
});

it("在会话 A 与 B 之间往返切换时命中热缓存：零空屏闪动并跳过二次 openViewer", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, activeToolNamesAtom, chatMessagesAtom, currentScenarioAtom } = await import(
		"@shared/store/atoms"
	);
	const { clearSessionSwitchCache } = await import("@shared/store/session-switch-cache");
	const { useSessionManager } = await import("./useSessionManager");
	clearSessionSwitchCache();
	const store = getDefaultStore();
	const createSecond = deferred<{ cwd: string; sessionId: string; sessionPath: string }>();
	const createReturnFirst = deferred<{ cwd: string; sessionId: string; sessionPath: string }>();
	const openViewerPaths: string[] = [];
	let createCount = 0;

	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(async (config: { sessionPath?: string }) => {
			createCount += 1;
			if (createCount === 1) {
				return { cwd, sessionId: "runtime-first", sessionPath: firstCanonicalPath };
			}
			if (config.sessionPath === secondSessionPath) return createSecond.promise;
			return createReturnFirst.promise;
		}),
		getFullHistory: vi.fn(async (sessionId: string) =>
			sessionId === "runtime-first"
				? userHistory("message from A", "entry-a")
				: userHistory("message from B", "entry-b"),
		),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async (sessionId: string) =>
			sessionId === "runtime-first" ? firstCanonicalPath : secondSessionPath,
		),
		openViewer: async (path: string) => {
			openViewerPaths.push(path);
			return {
				history:
					path === firstCanonicalPath
						? userHistory("message from A", "entry-a")
						: userHistory("message from B", "entry-b"),
			};
		},
		getState: vi.fn(async (sessionId: string) => ({
			activeToolNames: sessionId === "runtime-first" ? ["read_file", "bash"] : ["read_file"],
			contextPercent: 18,
			contextWindow: 128_000,
			executionMode: "full-access" as const,
			isStreaming: false,
			messageCount: 1,
			model: null,
			scenario: sessionId === "runtime-first" ? ("project" as const) : ("conversation" as const),
		})),
		prompt: vi.fn(),
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: withSessionAttach(sessionApi),
		},
	});
	store.set(activeSessionAtom, null);
	store.set(chatMessagesAtom, []);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});

	// 1. 首次冷打开会话 A
	await act(async () => {
		await manager?.openSession(cwd, firstCanonicalPath, undefined, { interactionId: "open-a-cold" });
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["message from A"]);
	expect(store.get(currentScenarioAtom)).toBe("project");
	expect(store.get(activeToolNamesAtom)).toEqual(new Set(["read_file", "bash"]));
	expect(openViewerPaths).toEqual([firstCanonicalPath]);

	// 2. 切到会话 B（冷打开会触发第二次 openViewer，同时把 A 写入 LRU 热缓存）
	let openB: Promise<void> | undefined;
	await act(async () => {
		openB = manager?.openSession(cwd, secondSessionPath, undefined, { interactionId: "open-b-cold" });
		createSecond.resolve({ cwd, sessionId: "runtime-second", sessionPath: secondSessionPath });
		await openB;
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["message from B"]);
	expect(openViewerPaths).toEqual([firstCanonicalPath, secondSessionPath]);

	// 3. 切回会话 A：session.create 尚未返回时，A 的消息和状态已同步从缓存恢复，不出现空列表闪动，也不再调 openViewer
	const observedCountsDuringReturn: number[] = [];
	const unsubObserved = store.sub(chatMessagesAtom, () => {
		observedCountsDuringReturn.push(store.get(chatMessagesAtom).length);
	});
	let openAReturn: Promise<void> | undefined;
	await act(async () => {
		openAReturn = manager?.openSession(cwd, firstCanonicalPath, undefined, { interactionId: "open-a-warm" });
		await Promise.resolve();
	});
	unsubObserved();

	expect(observedCountsDuringReturn).not.toContain(0);
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["message from A"]);
	expect(store.get(currentScenarioAtom)).toBe("project");
	expect(store.get(activeToolNamesAtom)).toEqual(new Set(["read_file", "bash"]));
	expect(openViewerPaths).toEqual([firstCanonicalPath, secondSessionPath]);
	expect(mocks.perfMarks).toContainEqual(["session-cache-hit", "open-a-warm"]);

	await act(async () => {
		createReturnFirst.resolve({ cwd, sessionId: "runtime-first", sessionPath: firstCanonicalPath });
		await openAReturn;
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-first");
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["message from A"]);
});

it("attach 快照携带 state 时单次 IPC 完成水合并跳过单独的 getState", { timeout: 10_000 }, async () => {
	const { activeSessionAtom, activeToolNamesAtom, chatMessagesAtom, currentScenarioAtom, pendingSessionOpenAtom } =
		await import("@shared/store/atoms");
	const { clearSessionSwitchCache } = await import("@shared/store/session-switch-cache");
	const { useSessionManager } = await import("./useSessionManager");
	clearSessionSwitchCache();
	const store = getDefaultStore();
	const attachedSessionIds: string[] = [];
	let getStateCalls = 0;

	const sessionApi = {
		autoTitle: vi.fn(),
		create: vi.fn(async () => ({
			cwd,
			sessionId: "runtime-merged",
			sessionPath: firstCanonicalPath,
		})),
		attach: async (
			sessionId: string,
			handlers: {
				onSnapshot: (snapshot: {
					history: ReturnType<typeof userHistory>;
					state: {
						activeToolNames: string[];
						contextPercent: number;
						contextWindow: number;
						executionMode: "full-access";
						isStreaming: boolean;
						messageCount: number;
						model: null;
						scenario: "project";
					};
				}) => void;
			},
		) => {
			attachedSessionIds.push(sessionId);
			handlers.onSnapshot({
				history: userHistory("merged attach history", "entry-merged"),
				state: {
					activeToolNames: ["read_file", "edit"],
					contextPercent: 25,
					contextWindow: 128_000,
					executionMode: "full-access",
					isStreaming: false,
					messageCount: 1,
					model: null,
					scenario: "project",
				},
			});
			return vi.fn();
		},
		getFullHistory: vi.fn(async () => userHistory("merged attach history", "entry-merged")),
		getQueueState: vi.fn(async () => ({ paused: false, entries: [] })),
		getSessionPath: vi.fn(async () => firstCanonicalPath),
		openViewer: vi.fn(async () => ({ history: userHistory("merged attach history", "entry-merged") })),
		getState: async () => {
			getStateCalls += 1;
			throw new Error("getState must not be called when attach snapshot already carries state");
		},
		prompt: vi.fn(),
		subscribe: vi.fn(async () => vi.fn()),
		updateSettings: vi.fn(async () => undefined),
	};
	Object.defineProperty(window, "vetta", {
		configurable: true,
		value: {
			batchTasks: { resumeTaskWithText: vi.fn() },
			config: { get: vi.fn() },
			dialog: { persistImages: vi.fn() },
			session: sessionApi,
		},
	});
	store.set(activeSessionAtom, null);
	store.set(chatMessagesAtom, []);

	function Probe() {
		manager = useSessionManager();
		return null;
	}

	await act(async () => {
		root = createRoot(container as HTMLDivElement);
		root.render(createElement(Probe));
	});
	await act(async () => {
		await manager?.openSession(cwd, firstCanonicalPath, undefined, { interactionId: "open-merged-attach" });
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	expect(attachedSessionIds).toEqual(["runtime-merged"]);
	expect(getStateCalls).toBe(0);
	expect(store.get(activeSessionAtom)).toMatchObject({
		cwd,
		runtimeId: "runtime-merged",
		sessionPath: firstCanonicalPath,
	});
	expect(store.get(currentScenarioAtom)).toBe("project");
	expect(store.get(activeToolNamesAtom)).toEqual(new Set(["read_file", "edit"]));
	expect(store.get(pendingSessionOpenAtom)).toBeNull();
	expect(visibleTexts(store.get(chatMessagesAtom))).toEqual(["merged attach history"]);
});
