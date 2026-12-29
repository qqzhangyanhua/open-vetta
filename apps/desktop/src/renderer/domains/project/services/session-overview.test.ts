// @vitest-environment jsdom
import type { SessionActivity } from "@shared/store/session-activity-atoms";
import { describe, expect, it } from "vitest";
import type { DesktopSessionSearchResult } from "@/shared/session-search";
import { activeSessionPaths, buildSessionOverview } from "./session-overview";

function result(
	path: string,
	modifiedAt: number,
	source: Pick<DesktopSessionSearchResult, "sourceKind" | "sourceCwd"> & { sourceName?: string },
): DesktopSessionSearchResult {
	return {
		session: {
			id: path,
			path,
			cwd: source.sourceCwd,
			name: path,
			firstMessage: "",
			modifiedAt,
			access: { readHistory: true, resume: true, rename: true, delete: true },
		},
		...source,
		match: { field: "title", snippet: path },
	};
}

function activity(partial: Partial<SessionActivity>): SessionActivity {
	return {
		runningPaths: new Set(),
		waitingPaths: new Map(),
		attentionPaths: new Set(),
		...partial,
	};
}

const alpha = { sourceKind: "project", sourceCwd: "/w/alpha", sourceName: "alpha" } as const;
const beta = { sourceKind: "project", sourceCwd: "/w/beta", sourceName: "beta" } as const;
const chat = { sourceKind: "conversation", sourceCwd: "/chat" } as const;

describe("activeSessionPaths", () => {
	it("collects running, waiting and finished-but-unseen sessions once each, ignoring answered requests", () => {
		const paths = activeSessionPaths(
			activity({
				runningPaths: new Set(["/b", "/a"]),
				waitingPaths: new Map([
					["/a", 1],
					["/answered", 0],
					["/c", 2],
				]),
				attentionPaths: new Set(["/d", "/b"]),
			}),
		);
		expect(paths).toEqual(["/a", "/b", "/c", "/d"]);
	});
});

describe("buildSessionOverview", () => {
	it("counts each session under one status and puts sessions that need the user first", () => {
		const state = activity({
			runningPaths: new Set(["/run-old", "/run-new", "/both"]),
			waitingPaths: new Map([["/both", 1]]),
			attentionPaths: new Set(["/done"]),
		});
		const results = new Map([
			["/run-old", result("/run-old", 1, alpha)],
			["/run-new", result("/run-new", 5, beta)],
			["/both", result("/both", 2, beta)],
			["/done", result("/done", 9, chat)],
		]);

		const overview = buildSessionOverview(activeSessionPaths(state), results, state);

		expect(overview.counts).toEqual({ active: 4, running: 2, waiting: 1, unread: 1 });
		// 等回答的会话所在项目排第一；同状态按最近活动。
		expect(
			overview.groups.map((group) => [group.key, group.entries.map((entry) => entry.result.session.path)]),
		).toEqual([
			["project:/w/beta", ["/both", "/run-new"]],
			["project:/w/alpha", ["/run-old"]],
			["conversation:/chat", ["/done"]],
		]);
		expect(overview.groups[0].entries[0].status).toBe("waiting");
	});

	it("leaves out sessions whose details are not known yet and ones no longer in progress", () => {
		const state = activity({ runningPaths: new Set(["/known", "/unknown"]) });
		const results = new Map([
			["/known", result("/known", 1, alpha)],
			["/stopped", result("/stopped", 1, alpha)],
		]);

		const overview = buildSessionOverview(["/known", "/unknown", "/stopped"], results, state);

		expect(overview.counts).toEqual({ active: 1, running: 1, waiting: 0, unread: 0 });
		expect(overview.groups.map((group) => group.entries.length)).toEqual([1]);
	});

	it("keeps a project and a batch task that share a folder apart", () => {
		const state = activity({ runningPaths: new Set(["/p", "/b"]) });
		const results = new Map([
			["/p", result("/p", 2, { sourceKind: "project", sourceCwd: "/w/shared" })],
			["/b", result("/b", 1, { sourceKind: "batch", sourceCwd: "/w/shared" })],
		]);

		const overview = buildSessionOverview(["/b", "/p"], results, state);

		expect(overview.groups.map((group) => group.key)).toEqual(["project:/w/shared", "batch:/w/shared"]);
	});
});
