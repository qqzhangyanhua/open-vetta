import { describe, expect, it } from "vitest";
import { extractToolImagePreview } from "./chat-service";

describe("single tool image preview", () => {
	it("returns the first renderable image of a tool result with the result's image details", () => {
		expect(
			extractToolImagePreview(
				{
					content: [
						{ type: "text", text: "captured" },
						{ type: "image", data: "Zmlyc3Q=", mimeType: "image/png" },
						{ type: "image", data: "c2Vjb25k", mimeType: "image/jpeg" },
					],
					details: {
						image: { originalPath: "/tmp/shot.png", originalWidth: 2400, processedWidth: 1200, wasResized: true },
					},
				},
				undefined,
			),
		).toEqual({
			data: "Zmlyc3Q=",
			mimeType: "image/png",
			originalPath: "/tmp/shot.png",
			originalWidth: 2400,
			processedSizeBytes: 5,
			processedWidth: 1200,
			wasResized: true,
		});
	});

	it("returns undefined when the result carries no renderable image", () => {
		expect(
			extractToolImagePreview(
				{
					content: [
						{ type: "text", text: "done" },
						{ type: "image", data: "PHN2Zz4=", mimeType: "image/svg+xml" },
					],
				},
				undefined,
			),
		).toBeUndefined();
	});
});
