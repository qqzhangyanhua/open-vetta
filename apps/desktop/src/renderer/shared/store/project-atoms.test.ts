// @vitest-environment jsdom
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_CONVERSATION_CWD_STORAGE_KEY,
	isUsableFirstMessage,
	PROJECTS_CACHE_STORAGE_KEY,
	parseCachedProjects,
	persistCachedProjects,
	persistDefaultConversationCwd,
	readCachedProjects,
	sessionDisplayLabel,
	UNNAMED_SESSION_LABEL,
} from "./project-atoms";

afterEach(() => {
	localStorage.clear();
	vi.resetModules();
});

describe("project-atoms cold-start cache", () => {
	it("hydrates defaultConversationCwdAtom and projectsAtom from localStorage on cold start", async () => {
		persistDefaultConversationCwd("/home/user/.vetta/conversation");
		persistCachedProjects([
			{ cwd: "/home/user/.vetta/conversation", name: "对话", sessionCount: 0, type: "normal", isDefault: true },
			{ cwd: "/work/repo", name: "repo", sessionCount: 4, type: "normal" },
		]);

		vi.resetModules();
		const fresh = await import("./project-atoms");
		const store = createStore();

		expect(store.get(fresh.defaultConversationCwdAtom)).toBe("/home/user/.vetta/conversation");
		expect(store.get(fresh.projectsInitializedAtom)).toBe(true);
		expect(store.get(fresh.projectsAtom)).toEqual([
			{ cwd: "/home/user/.vetta/conversation", name: "对话", sessionCount: 0, type: "normal", isDefault: true },
			{ cwd: "/work/repo", name: "repo", sessionCount: 0, type: "normal" },
		]);
	});

	it("keeps projectsInitializedAtom false when localStorage is empty or corrupted", async () => {
		expect(localStorage.getItem(DEFAULT_CONVERSATION_CWD_STORAGE_KEY)).toBeNull();
		expect(localStorage.getItem(PROJECTS_CACHE_STORAGE_KEY)).toBeNull();

		vi.resetModules();
		const empty = await import("./project-atoms");
		const store = createStore();
		expect(store.get(empty.defaultConversationCwdAtom)).toBe("");
		expect(store.get(empty.projectsInitializedAtom)).toBe(false);
		expect(store.get(empty.projectsAtom)).toEqual([]);

		localStorage.setItem(PROJECTS_CACHE_STORAGE_KEY, "{not-valid-json");
		expect(readCachedProjects()).toBeNull();
		expect(parseCachedProjects({ schemaVersion: 999, projects: [] })).toBeNull();
		expect(parseCachedProjects({ schemaVersion: 1, projects: [{ cwd: "" }] })).toBeNull();
	});
});

describe("sessionDisplayLabel external instruction sanitization", () => {
	it("ignores polluted AGENTS.md / environment_context titles and preserves normal prompts mentioning AGENTS.md", () => {
		expect(
			sessionDisplayLabel({
				name: "# AGENTS.md instructions for /Users/zhangyanhua/orca/open-vetta <INSTRUCTIONS> #",
				firstMessage: "这个项目架构设计如何",
			}),
		).toBe("这个项目架构设计如何");
		expect(
			sessionDisplayLabel({
				name: "# AGENTS.md instructions for /Users/zhangyanhua/orca/open-vetta <INSTRUCTIONS> #",
				firstMessage: "<environment_context><cwd>/repo</cwd></environment_context>",
			}),
		).toBe(UNNAMED_SESSION_LABEL);
		expect(isUsableFirstMessage("# AGENTS.md instructions for /repo <INSTRUCTIONS> #")).toBe(false);
		expect(
			sessionDisplayLabel({
				firstMessage: "帮我检查 AGENTS.md 里的架构规则",
			}),
		).toBe("帮我检查 AGENTS.md 里的架构规则");
	});
});
