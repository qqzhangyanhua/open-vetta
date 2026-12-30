// @vitest-environment jsdom

import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	bumpExternalInvocationAgentsVersion,
	ensureSessionExternalAgentsLoaded,
	externalInvocationAgentsRefreshKeyAtom,
	recordOptimisticSessionExternalAgent,
	sessionExternalAgentsAtom,
} from "./session-external-agents-atoms";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("sessionExternalAgentsAtom", () => {
	it("deduplicates concurrent loads in the same store and refreshes when the version bumps", async () => {
		let rows = [{ sessionId: "s1", agentId: "agy", externalSessionId: null as string | null }];
		let loadCount = 0;
		const sessionAgents = async () => {
			loadCount += 1;
			return rows;
		};
		vi.stubGlobal("vetta", { externalInvocations: { sessionAgents } });

		const store = createStore();
		expect(store.get(sessionExternalAgentsAtom)).toBeNull();

		const key0 = store.get(externalInvocationAgentsRefreshKeyAtom);
		ensureSessionExternalAgentsLoaded(store, key0);
		ensureSessionExternalAgentsLoaded(store, key0);
		expect(loadCount).toBe(1);

		await vi.waitFor(() => {
			expect(store.get(sessionExternalAgentsAtom)?.get("s1")).toEqual({
				agentId: "agy",
				externalSessionId: null,
			});
		});

		// 相同 refreshKey 不重复拉取。
		ensureSessionExternalAgentsLoaded(store, key0);
		expect(loadCount).toBe(1);

		// 外部调用结束推进版本号后，重新拉取并拿到落盘后的 externalSessionId。
		rows = [{ sessionId: "s1", agentId: "agy", externalSessionId: "agy-42" }];
		bumpExternalInvocationAgentsVersion(store);
		const key1 = store.get(externalInvocationAgentsRefreshKeyAtom);
		ensureSessionExternalAgentsLoaded(store, key1);
		expect(loadCount).toBe(2);

		await vi.waitFor(() => {
			expect(store.get(sessionExternalAgentsAtom)?.get("s1")).toEqual({
				agentId: "agy",
				externalSessionId: "agy-42",
			});
		});
	});

	it("immediately exposes optimistic agent assignment and reconciles with persisted records", async () => {
		type Row = { sessionId: string; agentId: string; externalSessionId: string | null };
		const pending: { resolve?: (rows: Row[]) => void } = {};
		const sessionAgents = () =>
			new Promise<Row[]>((resolve) => {
				pending.resolve = resolve;
			});
		vi.stubGlobal("vetta", { externalInvocations: { sessionAgents } });

		const store = createStore();
		recordOptimisticSessionExternalAgent("s-new", "codex", null, store);
		expect(store.get(sessionExternalAgentsAtom)?.get("s-new")).toEqual({
			agentId: "codex",
			externalSessionId: null,
		});

		ensureSessionExternalAgentsLoaded(store, store.get(externalInvocationAgentsRefreshKeyAtom));
		// 台账尚未落入 s-new 时，乐观条目继续保留不被冲掉。
		pending.resolve?.([{ sessionId: "s-old", agentId: "agy", externalSessionId: null }]);

		await vi.waitFor(() => {
			const agents = store.get(sessionExternalAgentsAtom);
			expect(agents?.get("s-old")).toEqual({ agentId: "agy", externalSessionId: null });
			expect(agents?.get("s-new")).toEqual({ agentId: "codex", externalSessionId: null });
		});
	});
});
