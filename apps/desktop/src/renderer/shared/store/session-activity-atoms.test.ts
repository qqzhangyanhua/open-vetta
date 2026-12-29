// @vitest-environment jsdom
import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import { type SessionInfo, sessionsMapAtom } from "./project-atoms";
import { externalInvocationRunningSessionIdsAtom, runningSessionPathsAtom } from "./running-sessions-atoms";
import { resolveSessionStatus, sessionActivityAtom } from "./session-activity-atoms";

function session(id: string, path: string, name: string): SessionInfo {
	return { id, path, cwd: "/chat", name, firstMessage: "", modifiedAt: 1 };
}

describe("sessionActivityAtom", () => {
	it("counts a session as running while an external agent runs in it", () => {
		const store = createStore();
		store.set(
			sessionsMapAtom,
			new Map([["/chat", [session("a", "/s/a.jsonl", "A"), session("b", "/s/b.jsonl", "B")]]]),
		);
		store.set(runningSessionPathsAtom, new Set(["/s/own.jsonl"]));
		expect(resolveSessionStatus("/s/a.jsonl", store.get(sessionActivityAtom))).toBeUndefined();

		store.set(externalInvocationRunningSessionIdsAtom, new Set(["a"]));
		const activity = store.get(sessionActivityAtom);
		expect([...activity.runningPaths].sort()).toEqual(["/s/a.jsonl", "/s/own.jsonl"]);
		expect(resolveSessionStatus("/s/a.jsonl", activity)).toBe("running");

		store.set(externalInvocationRunningSessionIdsAtom, new Set());
		expect(resolveSessionStatus("/s/a.jsonl", store.get(sessionActivityAtom))).toBeUndefined();
	});

	it("keeps the same activity while the session list changes in ways that do not touch who is running", () => {
		const store = createStore();
		store.set(
			sessionsMapAtom,
			new Map([["/chat", [session("a", "/s/a.jsonl", "A"), session("b", "/s/b.jsonl", "B")]]]),
		);
		store.set(externalInvocationRunningSessionIdsAtom, new Set(["a"]));
		const before = store.get(sessionActivityAtom);

		// 另一条会话改了标题：外部调用在跑的集合没变，下游不该收到新对象。
		store.set(
			sessionsMapAtom,
			new Map([["/chat", [session("a", "/s/a.jsonl", "A"), session("b", "/s/b.jsonl", "B2")]]]),
		);
		expect(store.get(sessionActivityAtom)).toBe(before);
	});
});
