// @vitest-environment jsdom
import type { SessionActivity } from "@shared/store/session-activity-atoms";
import { describe, expect, it } from "vitest";
import { filterActiveSidebarSessions } from "./sidebar-session-scope";

const session = (path: string) => ({ path });

const IDLE_ACTIVITY: SessionActivity = {
	runningPaths: new Set(),
	waitingPaths: new Map(),
	attentionPaths: new Set(),
};

describe("filterActiveSidebarSessions", () => {
	it("keeps sessions that are running, waiting for the user or finished unseen, and drops the rest", () => {
		const activity: SessionActivity = {
			runningPaths: new Set(["/running"]),
			waitingPaths: new Map([
				["/waiting", 1],
				["/answered", 0],
			]),
			attentionPaths: new Set(["/unread"]),
		};
		const sessions = ["/idle", "/running", "/waiting", "/answered", "/unread"].map(session);

		const kept = filterActiveSidebarSessions(sessions, activity, { selectedPath: "", pinnedPaths: new Map() });

		expect(kept.map(({ path }) => path)).toEqual(["/running", "/waiting", "/unread"]);
	});

	it("keeps the session being viewed and pinned sessions even when nothing is in progress", () => {
		const sessions = ["/idle", "/open", "/pinned"].map(session);

		const kept = filterActiveSidebarSessions(sessions, IDLE_ACTIVITY, {
			selectedPath: "/open",
			pinnedPaths: new Map([["/pinned", 1]]),
		});

		expect(kept.map(({ path }) => path)).toEqual(["/open", "/pinned"]);
	});

	it("returns the same array when every session stays", () => {
		const sessions = ["/open"].map(session);

		expect(
			filterActiveSidebarSessions(sessions, IDLE_ACTIVITY, { selectedPath: "/open", pinnedPaths: new Map() }),
		).toBe(sessions);
	});
});
