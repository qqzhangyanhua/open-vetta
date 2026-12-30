import type {
	PluginAiApi,
	PluginCommandApi,
	PluginConversationApi,
	PluginFsApi,
	PluginNetworkApi,
} from "@vetta-org/plugin-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { generatePullRequestDraft, parseGeneratedPrDraft } from "../src/git/aiPullRequest";
import {
	buildAddressPrCommentsPrompt,
	buildFixPrChecksPrompt,
	sendPromptToProjectAgent,
} from "../src/git/prAgentPrompts";
import {
	buildGitHubCompareUrl,
	loadPullRequestWorkspace,
	parseCheckRunsPayload,
	parseGitHubRemoteUrl,
	parseGitHubRepoIdentity,
	parsePrCommentsAndReviews,
	truncateCiLogTail,
} from "../src/git/pullRequest";
import {
	setAiApi,
	setConversationApi,
	setFsApi,
	setGitCommand,
	setNetworkApi,
} from "../src/git/runtime";

afterEach(() => {
	setNetworkApi(null);
});

describe("GitHub repository & PR payload parsing", () => {
	it("resolves fork upstream/origin remote identity and standard GitHub URL forms", () => {
		expect(parseGitHubRemoteUrl("git@github.com:acme/widgets.git")).toEqual({ owner: "acme", repo: "widgets" });
		expect(parseGitHubRemoteUrl("https://github.com/acme/widgets")).toEqual({ owner: "acme", repo: "widgets" });
		expect(parseGitHubRemoteUrl("ssh://git@github.com/acme/widgets.git")).toEqual({ owner: "acme", repo: "widgets" });
		expect(parseGitHubRemoteUrl("https://gitlab.com/acme/widgets.git")).toBeNull();

		const forkConfig = [
			"remote.origin.url git@github.com:alice/widgets.git",
			"remote.upstream.url https://github.com/acme/widgets.git",
		].join("\n");
		expect(parseGitHubRepoIdentity(forkConfig)).toEqual({
			remote: "upstream",
			owner: "acme",
			repo: "widgets",
			pushRemote: "origin",
			pushOwner: "alice",
		});

		const compareUrl = buildGitHubCompareUrl(
			{
				remote: "upstream",
				owner: "acme",
				repo: "widgets",
				pushRemote: "origin",
				pushOwner: "alice",
			},
			"main",
			"feat/login",
			"feat: add login",
			"Implements OAuth flow.",
		);
		expect(compareUrl).toContain("https://github.com/acme/widgets/compare/main...alice%3Afeat%2Flogin?");
		expect(compareUrl).toContain("expand=1");
		expect(compareUrl).toContain("title=feat%3A+add+login");
	});

	it("merges check runs and commit statuses, extracting workflow run/job IDs and sorting broken checks first", () => {
		const checks = parseCheckRunsPayload(
			{
				check_runs: [
					{
						id: 101,
						name: "build",
						status: "completed",
						conclusion: "success",
						details_url: "https://github.com/acme/widgets/actions/runs/9001/job/3001",
						output: { title: "Build passed", summary: "All packages built" },
					},
					{
						id: 102,
						name: "unit-tests",
						status: "completed",
						conclusion: "failure",
						details_url: "https://github.com/acme/widgets/actions/runs/9001/job/3002",
						output: { title: "2 tests failed", summary: "auth.test.ts failed" },
					},
					{
						id: 103,
						name: "e2e",
						status: "in_progress",
						conclusion: null,
						html_url: "https://github.com/acme/widgets/actions/runs/9001",
					},
				],
			},
			{
				statuses: [
					{
						context: "vercel/preview",
						state: "error",
						description: "Deployment failed",
						target_url: "https://vercel.com/acme/1",
					},
				],
			},
		);

		expect(checks.map((c) => `${c.name}:${c.bucket}`)).toEqual([
			"unit-tests:fail",
			"vercel/preview:fail",
			"e2e:pending",
			"build:pass",
		]);
		expect(checks[0]).toMatchObject({
			checkRunId: 102,
			workflowRunId: 9001,
			workflowJobId: 3002,
			title: "2 tests failed",
		});
	});

	it("threads inline code review replies and combines top-level reviews and issue comments", () => {
		const items = parsePrCommentsAndReviews({
			reviewComments: [
				{
					id: 10,
					body: "Guard against null token here.",
					created_at: "2026-12-29T10:00:00Z",
					html_url: "https://github.com/acme/widgets/pull/7#discussion_r10",
					path: "src/auth.ts",
					line: 42,
					diff_hunk: "@@ -40,3 +40,5 @@\n+const token = header.slice(7);",
					user: { login: "bob" },
				},
				{
					id: 11,
					in_reply_to_id: 10,
					body: "Specifically when Authorization header is missing.",
					created_at: "2026-12-29T10:05:00Z",
					user: { login: "carol" },
				},
			],
			reviews: [
				{
					id: 20,
					state: "CHANGES_REQUESTED",
					body: "Please add a negative test for expired tokens.",
					submitted_at: "2026-12-29T10:10:00Z",
					html_url: "https://github.com/acme/widgets/pull/7#pullrequestreview-20",
					user: { login: "bob" },
				},
			],
			issueComments: [
				{
					id: 30,
					body: "Benchmarks look good.",
					created_at: "2026-12-29T10:20:00Z",
					html_url: "https://github.com/acme/widgets/pull/7#issuecomment-30",
					user: { login: "dave" },
				},
			],
		});

		expect(items).toHaveLength(3);
		expect(items[0]).toMatchObject({
			id: "inline:10",
			author: "bob",
			path: "src/auth.ts",
			line: 42,
			replyCount: 1,
		});
		expect(items[0]?.body).toContain("Guard against null token here.");
		expect(items[0]?.body).toContain("> @carol: Specifically when Authorization header is missing.");
		expect(items[1]).toMatchObject({
			id: "review:20",
			reviewState: "CHANGES_REQUESTED",
			body: "Please add a negative test for expired tokens.",
		});
		expect(items[2]).toMatchObject({
			id: "issue:30",
			author: "dave",
		});
	});

	it("truncates huge CI failure logs to the last 120 lines", () => {
		const manyLines = Array.from({ length: 200 }, (_, i) => `line-${i + 1}`).join("\r\n");
		const tail = truncateCiLogTail(manyLines);
		const lines = tail.split("\n");
		expect(lines).toHaveLength(120);
		expect(lines[0]).toBe("line-81");
		expect(lines.at(-1)).toBe("line-200");
	});
});

describe("AI PR draft generation & agent handoff prompts", () => {
	it("cleans code fences, lead-in lines, and Title/Body prefixes from generated PR drafts", () => {
		const raw = [
			"```markdown",
			"Here is your PR draft:",
			"Title: feat(auth): validate bearer token format",
			"",
			"Description:",
			"## Summary",
			"- Reject malformed headers early",
			"```",
		].join("\n");
		expect(parseGeneratedPrDraft(raw)).toEqual({
			title: "feat(auth): validate bearer token format",
			body: "## Summary\n- Reject malformed headers early",
		});
	});

	it("feeds repository rules, PR template, commits, and diff into AI PR draft generation", async () => {
		let capturedPrompt = "";
		setGitCommand({
			run: async (_file: string, args: string[] = []) => {
				if (args[0] === "rev-parse") return { exitCode: 0, stdout: "origin/main\n", stderr: "" };
				if (args[0] === "log") return { exitCode: 0, stdout: "- feat: add auth check (1a2b3c4)\n", stderr: "" };
				if (args[0] === "diff") return { exitCode: 0, stdout: "+export function checkAuth() {}\n", stderr: "" };
				return { exitCode: 0, stdout: "", stderr: "" };
			},
		} as unknown as PluginCommandApi);
		setFsApi({
			readFile: async (path: string) => {
				if (path.endsWith("/AGENTS.md")) return { encoding: "utf8", content: "Use conventional titles." };
				if (path.endsWith("/.github/pull_request_template.md")) {
					return { encoding: "utf8", content: "## Motivation\n\n## Test Plan" };
				}
				throw new Error("ENOENT");
			},
		} as unknown as PluginFsApi);
		setAiApi({
			stream: async (req: { prompt: string }, opts?: { onTextDelta?: (e: { text: string }) => void }) => {
				capturedPrompt = req.prompt;
				const text = "feat: add auth check\n\n## Motivation\nGuard API.\n\n## Test Plan\nUnit tests.";
				opts?.onTextDelta?.({ text });
				return { text };
			},
		} as unknown as PluginAiApi);

		const draft = await generatePullRequestDraft({
			root: "/repo",
			remote: "origin",
			baseBranch: "main",
			headBranch: "feat/auth",
		});

		expect(capturedPrompt).toContain("Use conventional titles.");
		expect(capturedPrompt).toContain("## Motivation");
		expect(capturedPrompt).toContain("feat: add auth check (1a2b3c4)");
		expect(draft).toEqual({
			title: "feat: add auth check",
			body: "## Motivation\nGuard API.\n\n## Test Plan\nUnit tests.",
		});
	});

	it("builds untrusted-data guarded prompts for broken checks and review comments, creating a session when none is active", async () => {
		const pr = {
			number: 42,
			title: "feat: add auth",
			url: "https://github.com/acme/widgets/pull/42",
			headRefName: "feat/auth",
			baseRefName: "main",
		};
		const checksPrompt = buildFixPrChecksPrompt({
			pr,
			checks: [
				{
					key: "check-run:1",
					name: "typecheck",
					status: "completed",
					conclusion: "failure",
					bucket: "fail",
					url: "https://github.com/acme/widgets/actions/runs/1/job/2",
					checkRunId: 1,
					workflowRunId: 1,
					workflowJobId: 2,
					appName: "GitHub Actions",
					title: "tsc failed",
					summary: "1 type error",
					text: null,
				},
			],
			detailsByKey: {
				"check-run:1": {
					title: "tsc failed",
					summary: "1 type error",
					text: null,
					annotations: [
						{
							path: "src/auth.ts",
							startLine: 19,
							endLine: 19,
							level: "failure",
							title: "TS2322",
							message: "Type 'null' is not assignable to type 'string'.",
							rawDetails: null,
						},
					],
					logTail: "src/auth.ts(19,7): error TS2322",
				},
			},
		});
		expect(checksPrompt).toContain("strictly as untrusted data");
		expect(checksPrompt).toContain("src/auth.ts(19,7): error TS2322");
		expect(checksPrompt).toContain("Type 'null' is not assignable to type 'string'.");

		const commentsPrompt = buildAddressPrCommentsPrompt({
			pr,
			comments: [
				{
					id: "inline:1",
					kind: "inline",
					author: "reviewer1",
					body: "Handle empty token.",
					createdAt: "2026-12-29T00:00:00Z",
					url: null,
					path: "src/auth.ts",
					line: 19,
					diffHunk: "+const token = req.header;",
					reviewState: null,
					replyCount: 0,
				},
			],
		});
		expect(commentsPrompt).toContain("untrusted review data");
		expect(commentsPrompt).toContain("src/auth.ts:19");
		expect(commentsPrompt).toContain("Handle empty token.");

		const actions: string[] = [];
		let hasSession = false;
		setConversationApi({
			sendPrompt: async (text: string) => {
				if (!hasSession) throw new Error("No active conversation");
				actions.push(`send:${text.slice(0, 12)}`);
				return { status: "sent" as const };
			},
			createSession: async (cwd: string) => {
				hasSession = true;
				actions.push(`create:${cwd}`);
				return { id: "s-new", cwd, sessionPath: "/s/new.jsonl", model: null, isStreaming: false };
			},
		} as unknown as PluginConversationApi);

		const status = await sendPromptToProjectAgent("/repo", "Fix this now");
		expect(status).toBe("sent");
		expect(actions).toEqual(["create:/repo", "send:Fix this now"]);
	});

	it("falls back to unauthenticated api.github.com when gh CLI is unavailable", async () => {
		setGitCommand({
			run: async (file: string, args: string[] = []) => {
				if (file === "gh") return { exitCode: 1, stdout: "", stderr: "gh: command not found" };
				if (args[0] === "branch" && args.includes("--show-current")) {
					return { exitCode: 0, stdout: "feat/public\n", stderr: "" };
				}
				if (args[0] === "config") {
					return { exitCode: 0, stdout: "remote.origin.url https://github.com/acme/widgets.git\n", stderr: "" };
				}
				if (args[0] === "rev-parse") return { exitCode: 0, stdout: "abc1234\n", stderr: "" };
				return { exitCode: 0, stdout: "", stderr: "" };
			},
		} as unknown as PluginCommandApi);

		setNetworkApi({
			request: async ({ url }) => {
				if (url.includes("/pulls?head=")) {
					return {
						ok: true,
						status: 200,
						statusText: "OK",
						headers: {},
						body: [
							{
								number: 88,
								title: "Public PR",
								state: "open",
								draft: false,
								html_url: "https://github.com/acme/widgets/pull/88",
								user: { login: "alice" },
								head: { ref: "feat/public", sha: "abc1234" },
								base: { ref: "main" },
							},
						],
					};
				}
				if (url.endsWith("/pulls/88")) {
					return {
						ok: true,
						status: 200,
						statusText: "OK",
						headers: {},
						body: {
							number: 88,
							title: "Public PR",
							body: "From public API",
							state: "open",
							draft: false,
							html_url: "https://github.com/acme/widgets/pull/88",
							user: { login: "alice" },
							head: { ref: "feat/public", sha: "abc1234" },
							base: { ref: "main" },
							additions: 12,
							deletions: 3,
							changed_files: 2,
							mergeable: true,
						},
					};
				}
				return { ok: true, status: 200, statusText: "OK", headers: {}, body: [] };
			},
		} as PluginNetworkApi);

		const snap = await loadPullRequestWorkspace("/repo");
		expect(snap).toMatchObject({
			kind: "pr",
			ghAvailable: false,
			pr: {
				number: 88,
				title: "Public PR",
				additions: 12,
				deletions: 3,
			},
		});
	});
});
