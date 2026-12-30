import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import {
	canGoBackNavigationAtom,
	canGoForwardNavigationAtom,
	INITIAL_NAVIGATION_HISTORY,
	MAX_NAVIGATION_HISTORY_ENTRIES,
	type NavigationHistoryEntry,
	navigationHistoryAtom,
	pushNavigationHistory,
	recordNavigationHistoryVisitAtom,
	stepNavigationHistory,
	stepNavigationHistoryAtom,
} from "./navigation-history-atoms";

describe("navigation history pure transitions", () => {
	it("deduplicates consecutive identical visits and truncates forward stack on a new branch", () => {
		const sessionA: NavigationHistoryEntry = { kind: "session", sessionPath: "/s/a.jsonl", cwd: "/repo" };
		const sessionB: NavigationHistoryEntry = { kind: "session", sessionPath: "/s/b.jsonl", cwd: "/repo" };
		const abilities: NavigationHistoryEntry = { kind: "route", href: "/abilities" };
		const sessionC: NavigationHistoryEntry = { kind: "session", sessionPath: "/s/c.jsonl", cwd: "/repo" };

		let state = pushNavigationHistory(INITIAL_NAVIGATION_HISTORY, sessionA);
		// 重复记录同一会话不会增长历史栈。
		expect(pushNavigationHistory(state, sessionA)).toBe(state);

		state = pushNavigationHistory(state, sessionB);
		state = pushNavigationHistory(state, abilities);
		expect(state.index).toBe(2);

		const backOnce = stepNavigationHistory(state, -1);
		expect(backOnce.target).toEqual(sessionB);
		expect(backOnce.state.index).toBe(1);

		// 从中间位置打开新会话 C：截断原本的前进项 /abilities。
		const branched = pushNavigationHistory(backOnce.state, sessionC);
		expect(branched.entries).toEqual([sessionA, sessionB, sessionC]);
		expect(branched.index).toBe(2);
		expect(stepNavigationHistory(branched, 1).target).toBeNull();
	});

	it("caps the history buffer at MAX_NAVIGATION_HISTORY_ENTRIES keeping the newest visits", () => {
		let state = INITIAL_NAVIGATION_HISTORY;
		for (let i = 0; i < MAX_NAVIGATION_HISTORY_ENTRIES + 12; i += 1) {
			state = pushNavigationHistory(state, { kind: "route", href: `/route/${i}` });
		}
		expect(state.entries).toHaveLength(MAX_NAVIGATION_HISTORY_ENTRIES);
		expect(state.index).toBe(MAX_NAVIGATION_HISTORY_ENTRIES - 1);
		expect(state.entries[0]).toEqual({ kind: "route", href: "/route/12" });
		expect(state.entries[state.index]).toEqual({
			kind: "route",
			href: `/route/${MAX_NAVIGATION_HISTORY_ENTRIES + 11}`,
		});
	});
});

describe("navigation history Jotai atoms", () => {
	it("suppresses replay echo when stepping back and forward across sessions and routes", () => {
		const store = createStore();
		const sessionA: NavigationHistoryEntry = { kind: "session", sessionPath: "/s/a.jsonl", cwd: "/repo" };
		const sessionB: NavigationHistoryEntry = { kind: "session", sessionPath: "/s/b.jsonl", cwd: "/repo" };
		const settings: NavigationHistoryEntry = { kind: "route", href: "/settings/models" };

		expect(store.get(canGoBackNavigationAtom)).toBe(false);
		expect(store.get(canGoForwardNavigationAtom)).toBe(false);

		store.set(recordNavigationHistoryVisitAtom, sessionA);
		store.set(recordNavigationHistoryVisitAtom, sessionB);
		store.set(recordNavigationHistoryVisitAtom, settings);
		expect(store.get(canGoBackNavigationAtom)).toBe(true);
		expect(store.get(canGoForwardNavigationAtom)).toBe(false);

		// 后退到 sessionB；回放到达后 record 不应破坏前进栈。
		const backTarget = store.set(stepNavigationHistoryAtom, -1);
		expect(backTarget).toEqual(sessionB);
		store.set(recordNavigationHistoryVisitAtom, sessionB);
		expect(store.get(navigationHistoryAtom).entries).toEqual([sessionA, sessionB, settings]);
		expect(store.get(navigationHistoryAtom).index).toBe(1);
		expect(store.get(canGoBackNavigationAtom)).toBe(true);
		expect(store.get(canGoForwardNavigationAtom)).toBe(true);

		// 前进回 settings。
		const forwardTarget = store.set(stepNavigationHistoryAtom, 1);
		expect(forwardTarget).toEqual(settings);
		store.set(recordNavigationHistoryVisitAtom, settings);
		expect(store.get(navigationHistoryAtom).index).toBe(2);
		expect(store.get(canGoForwardNavigationAtom)).toBe(false);
	});
});
