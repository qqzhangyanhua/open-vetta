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
