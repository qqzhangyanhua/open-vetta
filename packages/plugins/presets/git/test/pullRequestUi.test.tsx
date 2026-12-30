// @vitest-environment jsdom
import type {
	PluginAiApi,
	PluginCommandApi,
	PluginConversationApi,
	PluginFsApi,
} from "@vetta-org/plugin-sdk";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitPanel } from "../src/components/GitPanel";
import {
	setAiApi,
	setConversationApi,
	setFsApi,
	setGitCommand,
	setNetworkApi,
	setPanelResizer,
} from "../src/git/runtime";

vi.mock("@vetta-org/plugin-sdk", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@vetta-org/plugin-sdk")>();
	return {
		...actual,
		useTranslation: () => ({
			t: (key: string, params?: Record<string, string | number>) =>
				params
					? `${key}(${Object.entries(params)
							.map(([k, v]) => `${k}=${v}`)
							.join(",")})`
					: key,
			locale: "en",
		}),
		useActivityTab: () => ({ cwd: "/repo" }),
		useActiveConversation: () => ({ id: "s1", cwd: "/repo", sessionPath: null, model: null, isStreaming: false }),
	};
});

beforeEach(() => {
	Object.defineProperty(CSSStyleSheet.prototype, "replaceSync", { configurable: true, value() {} });
	Element.prototype.scrollIntoView = vi.fn();
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 600));
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
	for (const name of ["ResizeObserver", "IntersectionObserver"]) {
		vi.stubGlobal(
			name,
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
	}
	setPanelResizer(() => {});
	setNetworkApi(null);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("GitPanel Pull Request lifecycle workflows", () => {
	it("drafts a new PR with AI, pushes the branch, creates the PR, and transitions into the live PR view", async () => {
		let prCreated = false;
		const executed: string[] = [];

		setFsApi({
			readFile: async (path: string) => {
				if (path.endsWith(".github/pull_request_template.md")) {
					return { encoding: "utf8", content: "## Summary\n" };
				}
				throw new Error("ENOENT");
			},
		} as unknown as PluginFsApi);

		setAiApi({
			stream: async (_req, opts) => {
				const text = "feat: add OAuth callback\n\n## Summary\nHandles state parameter verification.";
				opts?.onTextDelta?.({ text });
				return { text };
			},
		} as unknown as PluginAiApi);

		setGitCommand({
			run: async (file: string, args: string[] = []) => {
				if (file === "git") {
					if (args[0] === "rev-parse" && args.includes("--show-toplevel")) {
						return { exitCode: 0, stdout: "/repo\n", stderr: "" };
					}
					if (args[0] === "status") return { exitCode: 0, stdout: "", stderr: "" };
					if (args[0] === "branch" && args.includes("--show-current")) {
						return { exitCode: 0, stdout: "feat/oauth\n", stderr: "" };
					}
					if (args[0] === "config") {
						return { exitCode: 0, stdout: "remote.origin.url https://github.com/acme/widgets.git\n", stderr: "" };
					}
					if (args[0] === "for-each-ref") {
						return { exitCode: 0, stdout: "origin/main\nfeat/oauth\n", stderr: "" };
					}
					if (args[0] === "rev-list" && args.includes("--count")) {
						return { exitCode: 0, stdout: "2\n", stderr: "" };
					}
					if (args[0] === "rev-parse") return { exitCode: 0, stdout: "deadbeef\n", stderr: "" };
					if (args[0] === "log") return { exitCode: 0, stdout: "- feat: oauth (deadbee)\n", stderr: "" };
					if (args[0] === "diff") return { exitCode: 0, stdout: "+verifyState()\n", stderr: "" };
					if (args[0] === "push") {
						executed.push(`git ${args.join(" ")}`);
						return { exitCode: 0, stdout: "", stderr: "" };
					}
					return { exitCode: 0, stdout: "", stderr: "" };
				}

				if (file === "gh") {
					if (args[0] === "auth") return { exitCode: 0, stdout: "Logged in", stderr: "" };
					if (args[0] === "pr" && args[1] === "create") {
						executed.push(`gh ${args.slice(0, 8).join(" ")}`);
						prCreated = true;
						return { exitCode: 0, stdout: "https://github.com/acme/widgets/pull/51\n", stderr: "" };
					}
					if (args[0] === "api") {
						const apiPath = args[1] ?? "";
						if (apiPath.includes("/pulls?head=")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify(
									prCreated
										? [
												{
													number: 51,
													title: "feat: add OAuth callback",
													state: "open",
													draft: false,
													html_url: "https://github.com/acme/widgets/pull/51",
													user: { login: "alice" },
													head: { ref: "feat/oauth", sha: "deadbeef" },
													base: { ref: "main" },
												},
											]
										: [],
								),
								stderr: "",
							};
						}
						if (apiPath.endsWith("/pulls/51")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify({
									number: 51,
									title: "feat: add OAuth callback",
									body: "## Summary\nHandles state parameter verification.",
									state: "open",
									draft: false,
									html_url: "https://github.com/acme/widgets/pull/51",
									user: { login: "alice" },
									head: { ref: "feat/oauth", sha: "deadbeef" },
									base: { ref: "main" },
									additions: 28,
									deletions: 4,
									changed_files: 2,
									mergeable: true,
								}),
								stderr: "",
							};
						}
						if (apiPath.endsWith("repos/acme/widgets")) {
							return { exitCode: 0, stdout: JSON.stringify({ default_branch: "main" }), stderr: "" };
						}
						return { exitCode: 0, stdout: "[]", stderr: "" };
					}
				}
				return { exitCode: 0, stdout: "", stderr: "" };
			},
		} as unknown as PluginCommandApi);

		render(<GitPanel />);

		const prTab = await screen.findByRole("button", { name: "view.tabPr" });
		fireEvent.click(prTab);

		expect(await screen.findByText("pr.createHeading")).toBeTruthy();
		expect(screen.getByText("pr.aheadOfBase(count=2)")).toBeTruthy();

		// Click "Draft for me" (AI draft)
		fireEvent.click(screen.getByRole("button", { name: /pr\.aiDraft/ }));
		await waitFor(() =>
			expect((screen.getByLabelText("pr.titleLabel") as HTMLInputElement).value).toBe("feat: add OAuth callback"),
		);
		expect((screen.getByLabelText("pr.bodyLabel") as HTMLTextAreaElement).value).toContain(
			"Handles state parameter verification.",
		);

		// Submit PR creation -> pushes branch and runs gh pr create, then transitions to PR #51
		fireEvent.click(screen.getByRole("button", { name: "pr.submitCreate" }));

		expect(await screen.findByText("#51")).toBeTruthy();
		expect(screen.getByText("feat: add OAuth callback")).toBeTruthy();
		expect(executed).toEqual([
			"git push -u origin feat/oauth",
			"gh pr create --repo acme/widgets --base main --head feat/oauth",
		]);
	});

	it("expands failing CI check logs & annotations and sends broken checks and review comments to the agent", async () => {
		const sentPrompts: string[] = [];
		setConversationApi({
			sendPrompt: async (text: string) => {
				sentPrompts.push(text);
				return { status: "sent" as const };
			},
		} as unknown as PluginConversationApi);

		setGitCommand({
			run: async (file: string, args: string[] = []) => {
				if (file === "git") {
					if (args[0] === "rev-parse" && args.includes("--show-toplevel")) {
						return { exitCode: 0, stdout: "/repo\n", stderr: "" };
					}
					if (args[0] === "status") return { exitCode: 0, stdout: "", stderr: "" };
					if (args[0] === "branch" && args.includes("--show-current")) {
						return { exitCode: 0, stdout: "feat/oauth\n", stderr: "" };
					}
					if (args[0] === "config") {
						return { exitCode: 0, stdout: "remote.origin.url https://github.com/acme/widgets.git\n", stderr: "" };
					}
					if (args[0] === "rev-parse") return { exitCode: 0, stdout: "feedface\n", stderr: "" };
					return { exitCode: 0, stdout: "", stderr: "" };
				}

				if (file === "gh") {
					if (args[0] === "run" && args[1] === "view") {
						return {
							exitCode: 0,
							stdout: "Run bun run check\nsrc/oauth.ts(24,5): error TS2345: Argument of type 'undefined' is not assignable",
							stderr: "",
						};
					}
					if (args[0] === "api") {
						const apiPath = args[1] ?? "";
						if (apiPath.includes("/pulls?head=")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify([
									{
										number: 42,
										title: "feat: OAuth PKCE",
										state: "open",
										draft: false,
										html_url: "https://github.com/acme/widgets/pull/42",
										user: { login: "alice" },
										head: { ref: "feat/oauth", sha: "feedface" },
										base: { ref: "main" },
									},
								]),
								stderr: "",
							};
						}
						if (apiPath.endsWith("/pulls/42")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify({
									number: 42,
									title: "feat: OAuth PKCE",
									body: "Adds PKCE verifier.",
									state: "open",
									draft: false,
									html_url: "https://github.com/acme/widgets/pull/42",
									user: { login: "alice" },
									head: { ref: "feat/oauth", sha: "feedface" },
									base: { ref: "main" },
									additions: 45,
									deletions: 6,
									changed_files: 3,
									mergeable: true,
								}),
								stderr: "",
							};
						}
						if (apiPath.includes("/check-runs?per_page=")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify({
									check_runs: [
										{
											id: 501,
											name: "desktop-typecheck",
											status: "completed",
											conclusion: "failure",
											details_url: "https://github.com/acme/widgets/actions/runs/777/job/888",
											output: { title: "Typecheck failed", summary: "1 error in src/oauth.ts" },
										},
										{
											id: 502,
											name: "lint",
											status: "completed",
											conclusion: "success",
											details_url: "https://github.com/acme/widgets/actions/runs/777/job/889",
										},
									],
								}),
								stderr: "",
							};
						}
						if (apiPath.endsWith("/check-runs/501/annotations?per_page=30")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify([
									{
										path: "src/oauth.ts",
										start_line: 24,
										end_line: 24,
										annotation_level: "failure",
										title: "TS2345",
										message: "Argument of type 'undefined' is not assignable to parameter of type 'string'.",
									},
								]),
								stderr: "",
							};
						}
						if (apiPath.endsWith("/status")) {
							return { exitCode: 0, stdout: JSON.stringify({ statuses: [] }), stderr: "" };
						}
						if (apiPath.includes("/pulls/42/comments")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify([
									{
										id: 901,
										body: "Clear the PKCE verifier from sessionStorage after token exchange.",
										created_at: "2026-12-29T11:00:00Z",
										html_url: "https://github.com/acme/widgets/pull/42#discussion_r901",
										path: "src/oauth.ts",
										line: 58,
										diff_hunk: "@@ -55,3 +55,5 @@\n+const token = await exchangeCode(code);",
										user: { login: "sec-reviewer" },
									},
								]),
								stderr: "",
							};
						}
						if (apiPath.includes("/pulls/42/reviews")) {
							return {
								exitCode: 0,
								stdout: JSON.stringify([
									{
										id: 902,
										state: "CHANGES_REQUESTED",
										body: "Also cover replay attacks in oauth.test.ts.",
										submitted_at: "2026-12-29T11:05:00Z",
										user: { login: "lead-reviewer" },
									},
								]),
								stderr: "",
							};
						}
						return { exitCode: 0, stdout: "[]", stderr: "" };
					}
				}
				return { exitCode: 0, stdout: "", stderr: "" };
			},
		} as unknown as PluginCommandApi);

		render(<GitPanel />);
		fireEvent.click(await screen.findByRole("button", { name: "view.tabPr" }));

		expect(await screen.findByText("feat: OAuth PKCE")).toBeTruthy();
		expect(screen.getByText("pr.checksSummary(fail=1,pending=0,pass=1)")).toBeTruthy();

		// Expand failing check to inspect inline annotation + failed job log tail
		fireEvent.click(screen.getByText("desktop-typecheck"));
		expect(await screen.findByText("src/oauth.ts:24")).toBeTruthy();
		expect(await screen.findByText(/error TS2345/)).toBeTruthy();

		// One-click "Fix with Agent (1)" sends structured prompt with annotations & logTail
		fireEvent.click(screen.getByRole("button", { name: /pr\.fixAllChecks\(count=1\)/ }));
		await waitFor(() => expect(sentPrompts).toHaveLength(1));
		expect(sentPrompts[0]).toContain("Pull Request #42");
		expect(sentPrompts[0]).toContain("desktop-typecheck");
		expect(sentPrompts[0]).toContain("error TS2345");

		// Select the first inline review comment and send selected feedback to Agent
		fireEvent.click(screen.getByLabelText("pr.selectComment(author=sec-reviewer)"));
		fireEvent.click(screen.getByRole("button", { name: /pr\.sendSelectedComments\(count=1\)/ }));
		await waitFor(() => expect(sentPrompts).toHaveLength(2));
		expect(sentPrompts[1]).toContain("src/oauth.ts:58");
		expect(sentPrompts[1]).toContain("Clear the PKCE verifier from sessionStorage");
		expect(sentPrompts[1]).not.toContain("Also cover replay attacks");
	});
});
