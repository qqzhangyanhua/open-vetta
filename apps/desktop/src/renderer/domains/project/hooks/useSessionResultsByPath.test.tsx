// @vitest-environment jsdom
import { defaultConversationCwdAtom, sessionsMapAtom } from "@shared/store/atoms";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
	DesktopSessionSearchEvent,
	DesktopSessionSearchRequest,
	DesktopSessionSearchResult,
} from "@/shared/session-search";
import { useSessionResultsByPath } from "./useSessionResultsByPath";

interface SearchCall {
	readonly request: DesktopSessionSearchRequest;
	readonly emit: (event: DesktopSessionSearchEvent) => void;
}

const calls: SearchCall[] = [];

function searchResult(path: string, name: string): DesktopSessionSearchResult {
	return {
		session: {
			id: path,
			path,
			cwd: "/w/proj",
			name,
			firstMessage: "",
			modifiedAt: 1,
			access: { readHistory: true, resume: true, rename: true, delete: true },
		},
		sourceCwd: "/w/proj",
		sourceKind: "project",
		sourceName: "proj",
		match: { field: "title", snippet: name },
	};
}

function renderLookup(store: ReturnType<typeof createStore>, paths: readonly string[]) {
	return renderHook(({ watched, enabled }) => useSessionResultsByPath(watched, enabled), {
		initialProps: { watched: paths, enabled: true },
		wrapper: ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>,
	});
}

beforeEach(() => {
	calls.length = 0;
	vi.useFakeTimers();
	vi.stubGlobal("vetta", {
		session: {
			searchSessions: (request: DesktopSessionSearchRequest, emit: (event: DesktopSessionSearchEvent) => void) => {
				calls.push({ request, emit });
				return () => undefined;
			},
		},
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("serves sessions already loaded in the sidebar without searching", async () => {
	const store = createStore();
	store.set(defaultConversationCwdAtom, "/chat");
	store.set(
		sessionsMapAtom,
		new Map([["/chat", [{ id: "a", path: "/s/a.jsonl", cwd: "/chat/a", name: "Story", firstMessage: "", modifiedAt: 1 }]]]),
	);
	const { result } = renderLookup(store, ["/s/a.jsonl"]);
	await act(() => vi.runAllTimersAsync());

	expect(calls).toHaveLength(0);
	expect(result.current.results.get("/s/a.jsonl")).toMatchObject({ sourceKind: "conversation", sourceCwd: "/chat" });
	expect(result.current.pendingPaths).toBeUndefined();
});

it("counts a session missing from the sidebar as pending from the first render until search finds it", async () => {
	const store = createStore();
	const { result } = renderLookup(store, ["/w/run.jsonl"]);
	// 检索要到 effect 里才发出；首帧就得知道还在等，界面才不会先闪一下「没有」。
	expect(calls).toHaveLength(0);
	expect(result.current.pendingPaths).toEqual(["/w/run.jsonl"]);

	await act(() => vi.runAllTimersAsync());
	expect(calls[0].request).toMatchObject({ query: "", activePaths: ["/w/run.jsonl"] });
	act(() => calls[0].emit({ requestId: "1", results: [searchResult("/w/run.jsonl", "Run")], done: false }));
	expect(result.current.results.get("/w/run.jsonl")?.session.name).toBe("Run");
	expect(result.current.pendingPaths).toBeUndefined();
});

it("stops waiting for a session the search cannot find and never searches for it again", async () => {
	const store = createStore();
	const paths = ["/s/gone.jsonl"];
	const { result, rerender } = renderLookup(store, paths);
	await act(() => vi.runAllTimersAsync());
	act(() => calls[0].emit({ requestId: "1", done: true }));
	expect(result.current.pendingPaths).toBeUndefined();

	rerender({ watched: paths, enabled: false });
	rerender({ watched: paths, enabled: true });
	await act(() => vi.runAllTimersAsync());
	expect(calls).toHaveLength(1);
	expect(result.current.pendingPaths).toBeUndefined();
	expect(result.current.results.has("/s/gone.jsonl")).toBe(false);
});
