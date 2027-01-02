import type { WorkingCopy, WorkingCopyChange, WorkingCopyPort } from "@vetta/runtime-node/working-copy";
import { describe, expect, it } from "vitest";
import {
	discardExternalWorkingCopy,
	externalWorkingCopyId,
	landExternalWorkingCopy,
	restoreExternalWorkingCopy,
	reviewExternalWorkingCopy,
} from "./working-copy.js";

const COPY: WorkingCopy = {
	id: "external-inv-1",
	kind: "git-worktree",
	coordinatorDir: "/work/app",
	path: "/copies/external-inv-1/app",
	cwd: "/copies/external-inv-1/app",
	status: "open",
};

function text(content: string) {
	return { content: Buffer.from(content), executable: false };
}

function copies(copy: WorkingCopy | undefined, changes: readonly WorkingCopyChange[] = []) {
	const asked: string[] = [];
	const port: Pick<WorkingCopyPort, "get" | "changes"> = {
		get: async (id) => {
			asked.push(id);
			return copy;
		},
		changes: async () => changes,
	};
	return { port, asked };
}

describe("external working copies", () => {
	it("names the copy after the invocation", () => {
		expect(externalWorkingCopyId("inv-1")).toBe("external-inv-1");
	});

	it("lists each changed file with a diff, and only the name for binary or oversized ones", async () => {
		const { port, asked } = copies(COPY, [
			{ path: "a.txt", before: text("one\ntwo\n"), after: text("one\nthree\n") },
			{ path: "big.txt", before: null, after: text("x\n".repeat(40_000)) },
			{ path: "gone.txt", before: text("bye\n"), after: null },
			{ path: "img.png", before: null, after: { content: Buffer.from([0x89, 0x00, 0x01]), executable: false } },
		]);

		const review = await reviewExternalWorkingCopy(port, "inv-1");

		expect(asked).toEqual(["external-inv-1"]);
		if (review.state !== "open") throw new Error(`expected an open copy, got ${review.state}`);
		expect(review.files.map(({ path, change, omitted }) => ({ path, change, omitted }))).toEqual([
			{ path: "a.txt", change: "modified", omitted: null },
			{ path: "big.txt", change: "added", omitted: "too-large" },
			{ path: "gone.txt", change: "deleted", omitted: null },
			{ path: "img.png", change: "added", omitted: "binary" },
		]);
		expect(review.files[0]?.diff?.split("\n")).toEqual([" 1 one", "-2 two", "+2 three"]);
		expect(review.files[2]?.diff).toBe("-1 bye");
		expect(review.files[1]?.diff).toBeNull();
	});

	it("tells a discarded copy from one that is gone", async () => {
		expect(await reviewExternalWorkingCopy(copies({ ...COPY, status: "discarded" }).port, "inv-1")).toEqual({
			state: "discarded",
		});
		expect(await reviewExternalWorkingCopy(copies(undefined).port, "inv-1")).toEqual({ state: "gone" });
	});

	it("reports a landing by the files it wrote or the files that conflict", async () => {
		const landed = await landExternalWorkingCopy(
			{ land: async () => ({ status: "landed", files: ["a.txt"], landingId: "l-1" }) },
			"inv-1",
		);
		const conflicted = await landExternalWorkingCopy(
			{
				land: async () => ({
					status: "conflicted",
					conflicts: [
						{ path: "a.txt", kind: "text" },
						{ path: "img.png", kind: "whole-file", copyVersion: null },
					],
				}),
			},
			"inv-1",
		);

		expect(landed).toEqual({ status: "landed", files: ["a.txt"] });
		expect(conflicted).toEqual({ status: "conflicted", files: ["a.txt", "img.png"] });
	});

	it("stops the terminal before it discards the copy", async () => {
		const steps: string[] = [];
		await discardExternalWorkingCopy(
			{
				stop: (invocationId) => steps.push(`stop ${invocationId}`),
				copies: {
					discard: async (id) => {
						steps.push(`discard ${id}`);
						return { ...COPY, status: "discarded" };
					},
				},
			},
			"inv-1",
		);

		expect(steps).toEqual(["stop inv-1", "discard external-inv-1"]);
	});

	it("restores a discarded copy by its external invocation id", async () => {
		const restored: string[] = [];
		await restoreExternalWorkingCopy(
			{
				restore: async (id) => {
					restored.push(id);
					return { ...COPY, status: "open" };
				},
			},
			"inv-1",
		);

		expect(restored).toEqual(["external-inv-1"]);
	});
});
