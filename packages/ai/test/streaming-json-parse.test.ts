import { describe, expect, it } from "vitest";
import { EventStream } from "../src/utils/event-stream.js";
import { parseStreamingJson, StreamingToolArgsParser } from "../src/utils/json-parse.js";

describe("StreamingToolArgsParser and EventStream", () => {
	it("surfaces settled top-level keys immediately and finalizes large payloads accurately", () => {
		const parser = new StreamingToolArgsParser();
		const largeBody = "const line = 1;\\n".repeat(1500);
		const full = `{"path":"src/app.ts","content":"${largeBody}","mode":"overwrite"}`;
		let partial = "";
		let sawPathBeforeEnd = false;
		let sawContentAndModeOnClose = false;

		for (let offset = 0; offset < full.length; offset += 17) {
			const delta = full.slice(offset, offset + 17);
			partial += delta;
			const parsed = parser.push(partial, delta);
			if (parsed.path === "src/app.ts" && partial.length < full.length) {
				sawPathBeforeEnd = true;
			}
			if (partial.length === full.length) {
				sawContentAndModeOnClose = parsed.mode === "overwrite" && typeof parsed.content === "string";
			}
		}

		expect(sawPathBeforeEnd).toBe(true);
		expect(sawContentAndModeOnClose).toBe(true);
		expect(parseStreamingJson('{"a": 1, "b": "inc')).toEqual({ a: 1, b: "inc" });
		expect(parseStreamingJson("   ")).toEqual({});
	});

	it("preserves FIFO ordering in EventStream across large backlogged queues", async () => {
		const stream = new EventStream<number, number>(
			(event) => event === 250,
			(event) => event,
		);
		for (let index = 1; index <= 250; index += 1) {
			stream.push(index);
		}
		const received: number[] = [];
		for await (const value of stream) received.push(value);

		expect(received).toHaveLength(250);
		expect(received[0]).toBe(1);
		expect(received[249]).toBe(250);
		expect(await stream.result()).toBe(250);
	});
});
