import type { HistoryEntry } from "@vetta/runtime-core";
import { describe, expect, it } from "vitest";
import { fullHistoryToChat, historyToChat, isUserMessageAttachmentPath, parseUserPrefixes } from "./chat-service";

const LEGACY_TEXT = "/skill:review\n@/workspace/src/app.ts\n@/Users/me/.vetta/image-cache/s1/shot.png\n检查这两个文件";
const RESTORED_USER = {
	kind: "user",
	text: LEGACY_TEXT,
	promptRef: { kind: "skill", name: "review" },
	mentionedFiles: [{ path: "/workspace/src/app.ts", name: "app.ts", isDirectory: false }],
};

describe("legacy user message prefixes", () => {
	it("restores the skill and panel file badges when a legacy session is reopened", () => {
		const entries: HistoryEntry[] = [
			{ type: "message", entryId: "user-1", message: { role: "user", content: LEGACY_TEXT, timestamp: 1 } },
		];

		expect(fullHistoryToChat(entries)).toEqual([expect.objectContaining(RESTORED_USER)]);
		expect(historyToChat([{ role: "user", content: LEGACY_TEXT }])).toEqual([expect.objectContaining(RESTORED_USER)]);
	});

	it("reads a legacy scene prefix as a skill and keeps hand-typed @ lines in the body", () => {
		expect(parseUserPrefixes("/scene:legacy\n@/abs/a.ts\n@src/b.ts\n@/abs/c.ts\nbody")).toEqual({
			skillName: "legacy",
			skillType: "skill",
			files: ["/abs/a.ts"],
			body: "@src/b.ts\n@/abs/c.ts\nbody",
		});
		expect(parseUserPrefixes("@/abs/only-line")).toEqual({
			skillName: null,
			skillType: null,
			files: [],
			body: "@/abs/only-line",
		});
	});

	it("treats only absolute paths as attachment prefixes", () => {
		const paths = ["/workspace/a.ts", "C:\\work\\a.ts", "D:/work/a.ts", "\\\\server\\share\\a.ts", "src/a.ts", ""];

		expect(paths.map((path) => isUserMessageAttachmentPath(path))).toEqual([true, true, true, true, false, false]);
	});
});
