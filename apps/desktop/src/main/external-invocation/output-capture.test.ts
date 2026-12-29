import { describe, expect, it } from "vitest";
import { ExternalInvocationOutputCapture, extractPlainExternalOutput } from "./output-capture.js";

describe("extractPlainExternalOutput", () => {
	it("strips ANSI CSI/OSC sequences and collapses carriage-return progress overwrites", () => {
		const raw = [
			"\u001b]0;Claude Code\u0007",
			"\u001b[32mRunning tests...\u001b[0m\r\n",
			"progress 10%\rprogress 50%\rprogress 100%\r\n",
			"\u001b[1;34mAll 12 tests passed.\u001b[0m\n",
		].join("");

		expect(extractPlainExternalOutput({ head: raw, tail: "", discardedBytes: 0 })).toBe(
			"Running tests...\nprogress 100%\nAll 12 tests passed.",
		);
	});

	it("preserves truncation notice between head and tail and caps overly long output from the tail", () => {
		const capture = new ExternalInvocationOutputCapture(20);
		capture.push("HEAD_12345_MIDDLE_DISCARDED_TAIL_67890");
		const extracted = extractPlainExternalOutput(capture.parts());
		expect(extracted).toContain("HEAD_12345");
		expect(extracted).toContain("TAIL_67890");
		expect(extracted).toContain("bytes omitted");

		const long = `${"a".repeat(200)}\nFINAL_SUMMARY`;
		const capped = extractPlainExternalOutput({ head: long, tail: "", discardedBytes: 0 }, { maxChars: 60 });
		expect(capped.length).toBeLessThanOrEqual(60);
		expect(capped).toContain("FINAL_SUMMARY");
	});
});

describe("ExternalInvocationOutputCapture ring buffer", () => {
	it("matches exact head/tail slicing across small chunks, multiple wrap-arounds, and oversized chunks", () => {
		const limit = 21; // headLen=10, tailCap=11
		const capture = new ExternalInvocationOutputCapture(limit);
		const chunks = [
			"0123",
			"456789",
			"abcdefgh",
			"ijk", // exactly full (21 bytes, discarded = 0)
			"LMNOP", // first wrap into ring
			"QRSTUVWX", // wrap again
			"yz", // partial wrap
			"0123456789ABCDEFGH", // chunk larger than tailCap
			"__END",
		];
		const full = chunks.join("");
		for (const chunk of chunks) capture.push(chunk);

		const expectedHead = full.slice(0, 10);
		const expectedTail = full.slice(-11);
		const expectedDiscarded = full.length - limit;

		expect(capture.stats()).toEqual({ discardedBytes: expectedDiscarded, headBytes: 10 });
		expect(capture.parts()).toEqual({
			head: expectedHead,
			tail: expectedTail,
			discardedBytes: expectedDiscarded,
			headBytes: 10,
		});
		const snap = capture.snapshot();
		expect(snap.discardedBytes).toBe(expectedDiscarded);
		expect(snap.body.toString("utf8")).toBe(expectedHead + expectedTail);
	});

	it("reports exact stats before truncation and handles zero limit safely", () => {
		const capture = new ExternalInvocationOutputCapture(16);
		capture.push("hello ");
		capture.push("world");
		expect(capture.stats()).toEqual({ discardedBytes: 0, headBytes: 11 });
		expect(capture.parts()).toEqual({ head: "hello world", tail: "", discardedBytes: 0, headBytes: 11 });

		const zero = new ExternalInvocationOutputCapture(0);
		zero.push("ignored");
		expect(zero.stats()).toEqual({ discardedBytes: 7, headBytes: 0 });
		expect(zero.snapshot().body.length).toBe(0);
	});
});
