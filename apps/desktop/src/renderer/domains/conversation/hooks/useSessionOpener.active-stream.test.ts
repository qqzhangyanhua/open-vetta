// @vitest-environment jsdom

/**
 * 当前会话事件流的特征测试：同一时刻只订阅一个会话、消息流只收当前会话的事件、
 * 被后来者超越或被作废的打开既不留下订阅，也不把迟到的结果写回界面。
 *
 * 这些不变量都取决于 openSession 里多个 await 之间的先后顺序，单测状态模块证明不了，
 * 所以走 useSessionOpener / useSpaceNavigation 的真实接线，只把 preload 的 session IPC
 * 换成内存 Runtime：attach 调用时就注册监听器，往返回来后先交快照、再重放缓冲事件。
 */

import { useSpaceNavigation } from "@domains/project/hooks/useSpaceNavigation";
import type { DesktopSessionAttachmentSnapshot, DesktopSessionStateSnapshot } from "@preload/api";
import {
	activeSessionAtom,
	type ChatConversationItem,
	chatMessagesAtom,
	contextUsageAtom,
	pendingSessionOpenAtom,
	projectsAtom,
	projectsInitializedAtom,
} from "@shared/store/atoms";
import { INITIAL_SPACES, spacesAtom } from "@shared/store/spaces";
import { act, renderHook } from "@testing-library/react";
import type { HistoryEntry, SessionEvent } from "@vetta/runtime-core";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseActiveSessionStream } from "../services/active-session-stream";
import { resetConversationFeed } from "../services/conversation-feed-store";
import { useSessionOpener } from "./useSessionOpener";

interface Gate {
	readonly promise: Promise<void>;
	open(): void;
}

function gate(): Gate {
	let release: (() => void) | undefined;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, open: () => release?.() };
}

interface Route {
	readonly to: string;
	readonly params?: Record<string, string>;
}

const router = vi.hoisted(() => ({
	navigations: [] as Route[],
	/** 非空时 navigate() 停在这里，模拟路由切换还没提交。 */
	pending: null as Promise<void> | null,
}));

vi.mock("@tanstack/react-router", () => ({
	useLocation: (options?: { select?: (location: { pathname: string }) => unknown }) => {
		const location = { pathname: "/" };
		return options?.select ? options.select(location) : location;
	},
	useNavigate: () => async (route: Route) => {
		router.navigations.push(route);
		await router.pending;
	},
}));

vi.mock("@shared/lib/committed-paint", () => ({
	waitForCommittedPaint: async () => "painted",
}));

vi.mock("@domains/project/hooks/useProjects", () => ({
	useProjectActions: () => ({ loadSessions: async () => {}, ensureLocalSession: () => {} }),
}));

/** 内存里的一个 Runtime：session.create 建出它，session.attach 订阅它。 */
interface FakeRuntime {
	/** 恢复的会话文件；缺省表示新建会话。 */
	readonly resumes?: string;
	readonly sessionId: string;
	readonly snapshot: DesktopSessionAttachmentSnapshot;
	/** 快照之后、attach 返回之前重放的事件。 */
	readonly replay?: readonly SessionEvent[];
	/** 拿住 session.create：Runtime 还没建好。 */
	readonly createGate?: Promise<void>;
	/** 拿住 attach 往返：监听器已注册，快照还没回来。 */
	readonly attachGate?: Promise<void>;
}

interface Listener {
	readonly sessionId: string;
	readonly onEvent: (event: SessionEvent) => void;
}

const CWD = "/work/repo";
const PROJECT_CWD = "/work/other-project";
const store = getDefaultStore();
let listeners: Listener[] = [];
let eventCount = 0;

function installRuntimes(...runtimes: FakeRuntime[]): void {
	vi.stubGlobal("vetta", {
		config: { get: async () => ({ experimental: { promptPrediction: false } }) },
		session: {
			openViewer: async () => ({ history: [] }),
			create: async (input: { cwd: string; sessionPath?: string }) => {
				const runtime = runtimes.find((candidate) => candidate.resumes === input.sessionPath);
				if (!runtime) throw new Error(`unexpected session.create for ${input.sessionPath ?? "a new session"}`);
				await runtime.createGate;
				const sessionPath = runtime.resumes ?? `/sessions/${runtime.sessionId}.jsonl`;
				return { sessionId: runtime.sessionId, sessionPath, cwd: input.cwd };
			},
			attach: async (
				sessionId: string,
				handlers: {
					readonly onSnapshot: (snapshot: DesktopSessionAttachmentSnapshot) => void;
					readonly onEvent: (event: SessionEvent) => void;
				},
			) => {
				const runtime = runtimes.find((candidate) => candidate.sessionId === sessionId);
				if (!runtime) throw new Error(`unexpected session.attach for ${sessionId}`);
				const listener: Listener = { sessionId, onEvent: handlers.onEvent };
				listeners.push(listener);
				await runtime.attachGate;
				handlers.onSnapshot(runtime.snapshot);
				for (const event of runtime.replay ?? []) handlers.onEvent(event);
				return () => {
					listeners = listeners.filter((candidate) => candidate !== listener);
				};
			},
			getQueueState: async () => ({ entries: [], paused: false }),
			updateSettings: async () => {},
		},
	});
}

/** 仍挂着事件监听器的会话；同一会话订阅了两次就出现两次。 */
function liveSessions(): string[] {
	return listeners.map((listener) => listener.sessionId);
}

/** Runtime 推送实时事件：只送达仍在订阅的监听器。 */
function emit(sessionId: string, events: readonly SessionEvent[]): void {
	act(() => {
		for (const listener of listeners.filter((candidate) => candidate.sessionId === sessionId)) {
			for (const event of events) listener.onEvent(event);
		}
	});
}

/** 跑完排队中的 Promise 续体和零延迟计时器（空闲会话的历史回填排在 setTimeout(0) 上）。 */
async function settle(): Promise<void> {
	await act(async () => {
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
	});
}

function runtimeState(sessionId: string, contextPercent: number): DesktopSessionStateSnapshot {
	return {
		sessionId,
		thinkingLevel: "off",
		executionMode: "sandbox",
		isStreaming: false,
		messageCount: 0,
		contextPercent,
		contextWindow: 100_000,
		activeToolNames: [],
		scenario: "project",
	};
}

function eventBase(sessionId: string) {
	eventCount += 1;
	return {
		schemaVersion: 1 as const,
		channel: "runtime" as const,
		sessionId,
		eventId: `event-${eventCount}`,
		timestamp: 1_000 + eventCount,
		source: "agent" as const,
	};
}

function turnStarted(sessionId: string, turnId: string): SessionEvent {
	return { ...eventBase(sessionId), type: "conversation.turn.started", turnId };
}

/** 工具开始执行并报告一个阶段；阶段标签就是用户在工具卡片上看到的进度。 */
function toolProgress(sessionId: string, toolCallId: string, label: string): SessionEvent[] {
	return [
		{ ...eventBase(sessionId), type: "tool.start", toolCallId, toolName: "write", args: {}, startedAt: 1_000 },
		{ ...eventBase(sessionId), type: "tool.phase", toolCallId, toolName: "write", label, atMs: 5 },
	];
}

function usageUpdate(sessionId: string, contextPercent: number): SessionEvent {
	return {
		...eventBase(sessionId),
		type: "usage.update",
		input: 10,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		costTotal: 0,
		contextPercent,
		contextWindow: 100_000,
	};
}

function userEntry(text: string): HistoryEntry {
	return {
		type: "message",
		entryId: `entry-${text}`,
		message: { role: "user", content: [{ type: "text", text }], timestamp: 1_000 },
	};
}

/** 消息流里各工具卡片当前显示的阶段。 */
function toolPhases(items: readonly ChatConversationItem[]): string[] {
	const phases: string[] = [];
	for (const item of items) {
		if (item.kind !== "agent") continue;
		for (const block of item.blocks) {
			if (block.type === "tool_call" && block.currentPhase) phases.push(block.currentPhase);
		}
	}
	return phases;
}

describe("useSessionOpener 当前会话事件流", () => {
	beforeEach(() => {
		listeners = [];
		router.navigations.length = 0;
		router.pending = null;
	});

	afterEach(async () => {
		await settle();
		act(() => releaseActiveSessionStream());
		resetConversationFeed();
		store.set(activeSessionAtom, null);
		store.set(pendingSessionOpenAtom, null);
		store.set(contextUsageAtom, null);
		store.set(spacesAtom, INITIAL_SPACES);
		store.set(projectsInitializedAtom, false);
		store.set(projectsAtom, []);
		vi.unstubAllGlobals();
	});

	it("先点的会话订阅反而后完成时立即退订，只留下后点会话的订阅", async () => {
		// Given：两个已有会话，attach 往返都还没回来。
		const firstAttach = gate();
		const secondAttach = gate();
		installRuntimes(
			{
				resumes: "/sessions/overlap-first.jsonl",
				sessionId: "runtime-first",
				snapshot: { history: [], state: runtimeState("runtime-first", 10) },
				attachGate: firstAttach.promise,
			},
			{
				resumes: "/sessions/overlap-second.jsonl",
				sessionId: "runtime-second",
				snapshot: { history: [], state: runtimeState("runtime-second", 20) },
				attachGate: secondAttach.promise,
			},
		);
		const { result } = renderHook(() => useSessionOpener());

		// When：用户点了 first，它订阅完成前又点了 second。
		let openingFirst: Promise<void> | undefined;
		let openingSecond: Promise<void> | undefined;
		await act(async () => {
			openingFirst = result.current.openSession(CWD, "/sessions/overlap-first.jsonl", undefined, {
				interactionId: "open-first",
			});
		});
		await settle();
		await act(async () => {
			openingSecond = result.current.openSession(CWD, "/sessions/overlap-second.jsonl", undefined, {
				interactionId: "open-second",
			});
		});
		await settle();
		expect(liveSessions()).toEqual(["runtime-first", "runtime-second"]);

		// second 先订阅完成，first 的订阅随后才回来。
		await act(async () => {
			secondAttach.open();
			await openingSecond;
		});
		await act(async () => {
			firstAttach.open();
			await openingFirst;
		});

		// Then：first 自己刚建好的订阅被立即退掉，界面停在 second。
		expect(liveSessions()).toEqual(["runtime-second"]);
		expect(store.get(activeSessionAtom)?.runtimeId).toBe("runtime-second");
		// 留下的正是当前订阅：离开会话视图时它被拆掉，不残留监听器。
		act(() => releaseActiveSessionStream());
		expect(liveSessions()).toEqual([]);
	});

	it("在运行中的会话里新开会话：路由切换期间旧会话的进度不进消息流，新会话接管后它的事件照常显示", async () => {
		// Given：会话 A 正在跑工具；打开 A 时 attach 重放了这一轮的进度。
		installRuntimes(
			{
				resumes: "/sessions/owner-a.jsonl",
				sessionId: "runtime-a",
				snapshot: {
					history: [],
					runningTurnId: "turn-a",
					state: { ...runtimeState("runtime-a", 10), isStreaming: true },
				},
				replay: [turnStarted("runtime-a", "turn-a"), ...toolProgress("runtime-a", "call-a1", "A 写入 a.ts")],
			},
			{ sessionId: "runtime-new", snapshot: { history: [], state: runtimeState("runtime-new", 0) } },
		);
		const { result } = renderHook(() => useSessionOpener());
		await act(async () => {
			await result.current.openSession(CWD, "/sessions/owner-a.jsonl", undefined, { interactionId: "open-a" });
		});
		expect(toolPhases(store.get(chatMessagesAtom))).toEqual(["A 写入 a.ts"]);

		// When：用户在 A 里发起新会话，路由切换还没提交，A 又报告了一步进度。
		const routeCommit = gate();
		router.pending = routeCommit.promise;
		let creating: Promise<void> | undefined;
		await act(async () => {
			creating = result.current.openSession(CWD, undefined, "sandbox", {
				interactionId: "new-from-a",
				navigateBeforeCreate: true,
				preserveMessagesBeforeCreate: true,
			});
		});
		expect(router.navigations.at(-1)).toEqual({ to: "/" });
		emit("runtime-a", toolProgress("runtime-a", "call-a2", "A 写入 b.ts"));

		// Then：A 的这一步进度没有写进消息流。
		expect(toolPhases(store.get(chatMessagesAtom))).toEqual(["A 写入 a.ts"]);

		// When：路由提交，新会话建好并接管，随后开始跑自己的工具。
		router.pending = null;
		await act(async () => {
			routeCommit.open();
			await creating;
		});
		emit("runtime-new", [
			turnStarted("runtime-new", "turn-new"),
			...toolProgress("runtime-new", "call-n1", "新会话 写入 c.ts"),
		]);

		// Then：A 的订阅已拆掉，消息流只显示新会话自己的进度。
		expect(liveSessions()).toEqual(["runtime-new"]);
		expect(toolPhases(store.get(chatMessagesAtom))).toEqual(["新会话 写入 c.ts"]);
	});

	it("会话还没打开完就进入新会话页：迟到的订阅被退掉，迟到的快照与事件不写回新页面", async () => {
		// Given：用户正看着会话 A，又点了会话 B，B 的 attach 往返还没回来。
		const lateAttach = gate();
		installRuntimes(
			{
				resumes: "/sessions/release-a.jsonl",
				sessionId: "runtime-a",
				snapshot: { history: [], state: runtimeState("runtime-a", 10) },
			},
			{
				resumes: "/sessions/release-b.jsonl",
				sessionId: "runtime-b",
				snapshot: { history: [userEntry("B 的历史")], state: runtimeState("runtime-b", 42) },
				replay: [usageUpdate("runtime-b", 55)],
				attachGate: lateAttach.promise,
			},
		);
		const { result } = renderHook(() => useSessionOpener());
		await act(async () => {
			await result.current.openSession(CWD, "/sessions/release-a.jsonl", undefined, { interactionId: "open-a" });
		});
		expect(store.get(contextUsageAtom)?.percent).toBe(10);
		let openingB: Promise<void> | undefined;
		await act(async () => {
			openingB = result.current.openSession(CWD, "/sessions/release-b.jsonl", undefined, {
				interactionId: "open-b",
			});
		});
		await settle();
		expect(liveSessions()).toEqual(["runtime-b"]);

		// When：新会话页挂载，按它的顺序释放会话事件流、清空消息流和上下文用量；之后 B 的往返才回来。
		act(() => {
			releaseActiveSessionStream();
			resetConversationFeed();
			store.set(contextUsageAtom, null);
		});
		await act(async () => {
			lateAttach.open();
			await openingB;
		});

		// Then：B 的订阅被立即退掉，它的快照和之后的用量事件都没有写回新页面。
		expect(liveSessions()).toEqual([]);
		expect(store.get(activeSessionAtom)).toBeNull();
		expect(store.get(contextUsageAtom)).toBeNull();
		expect(store.get(chatMessagesAtom)).toEqual([]);
	});

	it("会话还在打开时切换空间：这次打开作废，不再订阅、不成为当前会话，也不留下加载态", async () => {
		// Given：Work 空间记着一个项目页；用户点开会话 X，它的 Runtime 还没建好。
		store.set(spacesAtom, {
			...INITIAL_SPACES,
			spaces: [{ id: "work", name: "Work", icon: { kind: "solar", value: "code" } }],
			projects: { [PROJECT_CWD]: "work" },
			locations: { work: { kind: "project", cwd: PROJECT_CWD } },
		});
		store.set(projectsInitializedAtom, true);
		store.set(projectsAtom, [{ cwd: PROJECT_CWD, name: "Other project", type: "normal", sessionCount: 1 }]);
		const runtimeCreated = gate();
		installRuntimes({
			resumes: "/sessions/space-x.jsonl",
			sessionId: "runtime-x",
			snapshot: { history: [], state: runtimeState("runtime-x", 30) },
			createGate: runtimeCreated.promise,
		});
		const { result } = renderHook(() => ({ opener: useSessionOpener(), switchSpace: useSpaceNavigation() }));
		let opening: Promise<void> | undefined;
		await act(async () => {
			opening = result.current.opener.openSession(CWD, "/sessions/space-x.jsonl", undefined, {
				interactionId: "open-x",
			});
		});
		await settle();
		expect(store.get(pendingSessionOpenAtom)).toEqual({
			cwd: CWD,
			sessionPath: "/sessions/space-x.jsonl",
			interactionId: "open-x",
		});

		// When：用户切到 Work 空间，之后 X 的 Runtime 才建好。
		await act(async () => {
			await result.current.switchSpace("work");
		});
		await act(async () => {
			runtimeCreated.open();
			await opening;
		});

		// Then：界面停在 Work 的项目页，X 没有订阅、没有成为当前会话，加载态已清。
		expect(router.navigations.at(-1)).toEqual({
			to: "/project/$cwd",
			params: { cwd: encodeURIComponent(PROJECT_CWD) },
		});
		expect(liveSessions()).toEqual([]);
		expect(store.get(activeSessionAtom)).toBeNull();
		expect(store.get(pendingSessionOpenAtom)).toBeNull();
	});
});
