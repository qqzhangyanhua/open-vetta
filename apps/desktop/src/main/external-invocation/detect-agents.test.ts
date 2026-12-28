import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	createCachedExternalAgentDetector,
	detectExternalAgentsOnPath,
	detectExternalAgentsOnPathAsync,
} from "./detect-agents.js";

describe("detectExternalAgentsOnPath", () => {
	it("lists only the CLIs whose command is on PATH", () => {
		const pathValue = ["/usr/bin", "/opt/bin"].join(delimiter);
		const present = new Set([
			join("/usr/bin", "omp"),
			join("/opt/bin", "codex"),
			join("/opt/bin", "pi"),
			join("/opt/bin", "droid"),
			join("/usr/bin", "opencode"),
		]);
		expect(
			detectExternalAgentsOnPath(pathValue, (candidate) => present.has(candidate)).map((agent) => ({
				id: agent.id,
				executable: agent.executable,
				processForm: agent.processForm,
			})),
		).toEqual([
			{ id: "omp", executable: "omp", processForm: "interactive" },
			{ id: "codex", executable: "codex", processForm: "interactive" },
			{ id: "pi", executable: "pi", processForm: "interactive" },
			{ id: "droid", executable: "droid", processForm: "interactive" },
			{ id: "opencode", executable: "opencode", processForm: "interactive" },
		]);
	});

	it("hides every agent when none of the detectCmds are executable", () => {
		expect(detectExternalAgentsOnPath(["/usr/bin"].join(delimiter), () => false)).toEqual([]);
	});
});

describe("detectExternalAgentsOnPathAsync", () => {
	it("detects executable agents asynchronously and deduplicates repeated PATH directories", async () => {
		const checked: string[] = [];
		const pathValue = ["/usr/bin", "/opt/bin", "/usr/bin"].join(delimiter);
		const present = new Set([join("/usr/bin", "claude"), join("/opt/bin", "codex")]);
		const detected = await detectExternalAgentsOnPathAsync(pathValue, async (candidate) => {
			checked.push(candidate);
			return present.has(candidate);
		});

		expect(detected.map((agent) => agent.id)).toEqual(["claude-code", "codex"]);
		expect(checked.filter((candidate) => candidate === join("/usr/bin", "grok"))).toHaveLength(1);
	});
});

describe("createCachedExternalAgentDetector", () => {
	it("deduplicates concurrent calls, reuses cached agents within TTL, and refreshes after expiry or invalidation", async () => {
		let now = 1_000;
		let detectCalls = 0;
		let resolveFirst:
			| ((
					agents: readonly { id: "codex"; label: "codex"; executable: "codex"; processForm: "interactive" }[],
			  ) => void)
			| undefined;
		const detect = async () => {
			detectCalls += 1;
			if (detectCalls === 1) {
				return await new Promise<
					readonly { id: "codex"; label: "codex"; executable: "codex"; processForm: "interactive" }[]
				>((resolve) => {
					resolveFirst = resolve;
				});
			}
			if (detectCalls === 2) {
				return [
					{ id: "claude-code", label: "Claude Code", executable: "claude", processForm: "interactive" },
				] as const;
			}
			return [{ id: "grok", label: "Grok", executable: "grok", processForm: "interactive" }] as const;
		};

		const detector = createCachedExternalAgentDetector({ detect, ttlMs: 10_000, now: () => now });
		const first = detector.list();
		const second = detector.list();
		expect(detectCalls).toBe(1);

		resolveFirst?.([{ id: "codex", label: "codex", executable: "codex", processForm: "interactive" }]);
		const [a, b] = await Promise.all([first, second]);
		expect(a.map((item) => item.id)).toEqual(["codex"]);
		expect(b).toBe(a);

		now += 5_000;
		expect((await detector.list()).map((item) => item.id)).toEqual(["codex"]);
		expect(detectCalls).toBe(1);

		now += 5_001;
		expect((await detector.list()).map((item) => item.id)).toEqual(["claude-code"]);
		expect(detectCalls).toBe(2);

		detector.invalidate();
		expect((await detector.list()).map((item) => item.id)).toEqual(["grok"]);
		expect(detectCalls).toBe(3);
	});
});
