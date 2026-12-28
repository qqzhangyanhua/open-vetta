import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXTERNAL_INVOCATION_CUSTOM_TYPE } from "@vetta/runtime-core/conversation";
import { describe, expect, it, vi } from "vitest";
import { createExternalInvocationEntryLedger } from "./entry-ledger.js";
import type { ExternalInvocationEntry } from "./service.js";

function makeEntry(sessionId: string, invocationId: string): ExternalInvocationEntry {
	return {
		sessionId,
		entryId: `entry-${invocationId}`,
		customType: EXTERNAL_INVOCATION_CUSTOM_TYPE,
		timestamp: "2026-12-28T00:00:00.000Z",
		data: {
			invocationId,
			agentId: "codex",
			prompt: "hi",
			cwd: "/work/app",
			status: "running",
			exitCode: null,
			failureReason: null,
			interruptReason: null,
			discardedBytes: 0,
			outputPath: `/tmp/${invocationId}.pty`,
			startedAt: "2026-12-28T00:00:00.000Z",
			endedAt: null,
			externalSessionId: null,
			ordinal: 1,
		},
	};
}

describe("createExternalInvocationEntryLedger", () => {
	it("caches loaded entries in memory and keeps cache synchronized across append and forget", async () => {
		const dir = mkdtempSync(join(tmpdir(), "vetta-ledger-"));
		const file = join(dir, "ledger.jsonl");
		try {
			const existing = makeEntry("s1", "inv-1");
			writeFileSync(file, `${JSON.stringify(existing)}\n`);
			const persist = vi.fn(async () => {});
			const ledger = createExternalInvocationEntryLedger(file, persist);

			const firstList = ledger.list();
			expect(firstList).toHaveLength(1);
			// 第二次 list 命中内存缓存（引用相同，不再同步重读磁盘）。
			expect(ledger.list()).toBe(firstList);

			const second = makeEntry("s2", "inv-2");
			await ledger.append(second);
			expect(ledger.list().map((entry) => entry.data.invocationId)).toEqual(["inv-1", "inv-2"]);
			expect(readFileSync(file, "utf8")).toContain("inv-2");

			ledger.forget("s1");
			expect(ledger.list().map((entry) => entry.data.invocationId)).toEqual(["inv-2"]);
			expect(readFileSync(file, "utf8")).not.toContain("inv-1");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
