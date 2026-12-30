import { afterEach, describe, expect, it, vi } from "vitest";
import { getSubscriptionUsage } from "./subscription-usage.js";
import { parseSubscriptionWindows } from "./subscription-windows.js";

const boundary = vi.hoisted(() => ({
	browser: vi.fn(),
	grok: vi.fn(),
	exec: vi.fn(),
}));
vi.mock("electron", () => ({
	session: {
		fromPartition: (partition: string) => {
			if (partition !== "persist:vetta-browser") throw new Error("Wrong browser partition");
			return {
				fetch: (url: string, options: RequestInit) => {
					if (
						url !== "https://cursor.com/api/usage-summary" ||
						options.credentials !== "include" ||
						options.redirect !== "manual"
					)
						return new Response(null, { status: 403 });
					return boundary.browser();
				},
			};
		},
	},
}));
vi.mock("../agent-runtime/host-services.js", () => ({ getSharedModelAuth: () => ({ get: boundary.grok }) }));
vi.mock("node:child_process", async (importOriginal) => {
	const original = await importOriginal<Record<string, unknown>>();
	return { ...original, execFile: boundary.exec };
});

afterEach(() => {
	vi.resetAllMocks();
	vi.unstubAllGlobals();
});

describe("subscription sources", () => {
	it("reads the signed-in browser's Cursor cycle, with no percentage for an empty budget", async () => {
		boundary.browser
			.mockResolvedValueOnce(
				Response.json({
					membershipType: "Plus",
					billingCycleStart: "2030-01-01",
					billingCycleEnd: "2030-01-08",
					individualUsage: { plan: { enabled: false }, overall: { used: 59, limit: 100 } },
				}),
			)
			.mockResolvedValueOnce(Response.json({ individualUsage: { plan: { used: 0, limit: 0 } } }))
			.mockResolvedValueOnce(new Response("Sign in", { headers: { "content-type": "text/html" } }));
		const read = () => getSubscriptionUsage("cursor", "", "main");
		expect(await read()).toMatchObject({
			status: "ok",
			plan: "Plus",
			windows: [{ usedPercent: 59, period: "weekly", resetsAt: Date.parse("2030-01-08") }],
		});
		expect(await read()).toEqual({ status: "unsupported" });
		expect(await read()).toEqual({ status: "login" });
	});

	it("excludes Grok API keys and reads only reported billing amounts from OAuth", async () => {
		const fetcher = vi
			.fn()
			.mockResolvedValue(
				Response.json({ config: { subscriptionTier: "SUBSCRIPTION_TIER_PLUS", creditUsagePercent: 59 } }),
			);
		const requests: string[] = [];
		vi.stubGlobal("fetch", (url: string) => {
			requests.push(url);
			return fetcher();
		});
		boundary.grok
			.mockReturnValueOnce({ type: "api_key", key: "fixture" })
			.mockReturnValue({ type: "oauth", access: "fixture", expires: Date.now() + 60000 });
		expect(await getSubscriptionUsage("grok", "", "main")).toEqual({ status: "apiKey" });
		expect(requests).toEqual([]);
		expect(await getSubscriptionUsage("grok", "", "main")).toMatchObject({
			status: "ok",
			plan: "PLUS",
			windows: [{ period: "weekly", usedPercent: 59 }],
		});
		expect(
			parseSubscriptionWindows("grok", { used: { val: "12" }, monthlyLimit: { val: "48" } }).windows,
		).toMatchObject([{ period: "monthly", usedPercent: 25 }]);
	});

	it("never invokes usage on an old agy and converts remaining fractions in enabled pools", async () => {
		const output = JSON.stringify({
			status: "SUCCESS",
			command: {
				name: "usage",
				data: {
					groups: [
						{
							name: "Gemini",
							buckets: [
								{ window: "weekly", remaining_fraction: 0.5, reset_time: "2030-01-01" },
								{ window: "weekly", disabled: true, remaining_fraction: 0 },
								{ window: "5h", remaining_fraction: 0.25 },
							],
						},
					],
				},
			},
		});
		const replies = ["agy 1.5.21", "agy 1.5.22", output];
		const commands: string[][] = [];
		boundary.exec.mockImplementation((_file, args, _options, done) => {
			commands.push(args);
			done(null, { stdout: replies.shift(), stderr: "" });
		});
		expect(await getSubscriptionUsage("agy", "", "main")).toEqual({ status: "cli" });
		expect(commands).toEqual([["--version"]]);
		expect(await getSubscriptionUsage("agy", "", "main")).toMatchObject({
			status: "ok",
			windows: [
				{ period: "weekly", usedPercent: 50, model: "Gemini", resetsAt: Date.parse("2030-01-01") },
				{ period: "fiveHour", usedPercent: 75 },
			],
		});
		expect(commands.at(-1)).toEqual(["usage", "--output-format", "json"]);
	});

	it("does not mistake invalid or missing quotas for zero usage", () => {
		expect(
			parseSubscriptionWindows("claude", { seven_day: { utilization: -1 }, five_hour: { utilization: "0" } })
				.windows,
		).toEqual([]);
		expect(
			parseSubscriptionWindows("codex", { rate_limit: { primary_window: { used_percent: null } } }).windows,
		).toEqual([]);
		expect(parseSubscriptionWindows("grok", { config: { currentPeriod: { end: "2030-01-01" } } }).windows).toEqual(
			[],
		);
	});
});
