// @vitest-environment jsdom

import { createConversationUserMessage } from "@shared/conversation";
import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import { forgetRemovedSessionReferences, forgetRemovedSessionReferencesInDirectory } from "./session-reference-cleanup";
import {
	clearSessionSwitchCache,
	createSessionSwitchCache,
	readCachedSessionPresentation,
	writeCachedSessionPresentation,
} from "./session-switch-cache";

function entry(sessionPath: string, cwd = "/work/app", text = sessionPath) {
	const message = createConversationUserMessage({ id: `msg:${sessionPath}`, text });
	return {
		sessionPath,
		cwd,
		items: [message],
		durableIds: new Set([message.id]),
	};
}

describe("createSessionSwitchCache", () => {
	it("retains the most recently read or written sessions up to maxEntries", () => {
		const cache = createSessionSwitchCache(2);
		cache.write(entry("/s/a.jsonl"));
		cache.write(entry("/s/b.jsonl"));
		// Touch A so B becomes the least-recently-used entry.
		expect(cache.read("/s/a.jsonl")?.sessionPath).toBe("/s/a.jsonl");

		cache.write(entry("/s/c.jsonl"));

		expect(cache.read("/s/b.jsonl")).toBeUndefined();
		expect(cache.read("/s/a.jsonl")?.sessionPath).toBe("/s/a.jsonl");
		expect(cache.read("/s/c.jsonl")?.sessionPath).toBe("/s/c.jsonl");
	});

	it("invalidates by session path and by directory across path separator styles", () => {
		const cache = createSessionSwitchCache(4);
		cache.write(entry("C:\\sessions\\a.jsonl", "C:\\workspace\\proj-a"));
		cache.write(entry("C:\\sessions\\b.jsonl", "C:\\workspace\\proj-a\\sub"));
		cache.write(entry("C:\\sessions\\c.jsonl", "C:\\workspace\\proj-b"));

		cache.invalidate(["C:\\sessions\\a.jsonl"]);
		expect(cache.read("C:\\sessions\\a.jsonl")).toBeUndefined();
		expect(cache.read("C:\\sessions\\b.jsonl")).toBeDefined();

		cache.invalidateDirectory("C:/workspace/proj-a");
		expect(cache.read("C:\\sessions\\b.jsonl")).toBeUndefined();
		expect(cache.read("C:\\sessions\\c.jsonl")).toBeDefined();
	});
});

describe("forgetRemovedSessionReferences cache invalidation", () => {
	it("evicts deleted session presentations from the shared switch cache", () => {
		clearSessionSwitchCache();
		const store = createStore();
		writeCachedSessionPresentation(entry("/sessions/one.jsonl", "/work/alpha"));
		writeCachedSessionPresentation(entry("/sessions/two.jsonl", "/work/beta"));

		forgetRemovedSessionReferences(store, ["/sessions/one.jsonl"]);
		expect(readCachedSessionPresentation("/sessions/one.jsonl")).toBeUndefined();
		expect(readCachedSessionPresentation("/sessions/two.jsonl")).toBeDefined();

		forgetRemovedSessionReferencesInDirectory(store, "/work/beta");
		expect(readCachedSessionPresentation("/sessions/two.jsonl")).toBeUndefined();
	});
});
