// @vitest-environment jsdom
import type { SessionActivity } from "@shared/store/session-activity-atoms";
import { describe, expect, it } from "vitest";
import { partitionActiveSidebarSessions } from "./sidebar-session-scope";

const session = (path: string) => ({ path });
const paths = (sessions: readonly { path: string }[]) => sessions.map(({ path }) => path);

const IDLE_ACTIVITY: SessionActivity = {
	runningPaths: new Set(),
	waitingPaths: new Map(),
	attentionPaths: new Set(),
};

describe("partitionActiveSidebarSessions", () => {
	it("keeps sessions that are running, waiting for the user or finished unseen, and folds the rest", () => {
		const activity: SessionActivity = {
			runningPaths: new Set(["/running"]),
			waitingPaths: new Map([
				["/waiting", 1],
				["/answered", 0],
			]),
			attentionPaths: new Set(["/unread"]),
		};
		const sessions = ["/idle", "/running", "/waiting", "/answered", "/unread"].map(session);

		const { active, completed } = partitionActiveSidebarSessions(sessions, activity, {
			openPath: "",
			pinnedPaths: new Map(),
		});

		expect(paths(active)).toEqual(["/running", "/waiting", "/unread"]);
		expect(paths(completed)).toEqual(["/idle", "/answered"]);
	});

	it("keeps the session open in the chat and pinned sessions even when nothing is in progress", () => {
		const sessions = ["/idle", "/open", "/pinned"].map(session);

		const { active, completed } = partitionActiveSidebarSessions(sessions, IDLE_ACTIVITY, {
			openPath: "/open",
			pinnedPaths: new Map([["/pinned", 1]]),
		});

		expect(paths(active)).toEqual(["/open", "/pinned"]);
		expect(paths(completed)).toEqual(["/idle"]);
	});

	it("returns the same array when every session stays", () => {
		const sessions = ["/open"].map(session);

		const { active, completed } = partitionActiveSidebarSessions(sessions, IDLE_ACTIVITY, {
			openPath: "/open",
			pinnedPaths: new Map(),
		});

		expect(active).toBe(sessions);
		expect(completed).toEqual([]);
	});
});
