import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { locateExternalSessionTitleAsync } from "./external-agent-session-title.js";

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "vetta-ext-title-"));
	tempDirs.push(dir);
	return dir;
}

describe("locateExternalSessionTitleAsync", () => {
	it("extracts the first user prompt from a Claude Code session while skipping command tags and old files", async () => {
		const root = createRoot();
		const projectDir = join(root, "-work-app");
		mkdirSync(projectDir, { recursive: true });
		const startedAt = Date.now();

		const oldFile = join(projectDir, "old.jsonl");
		writeFileSync(
			oldFile,
			`${JSON.stringify({
				sessionId: "old",
				cwd: "/work/app",
				timestamp: new Date(startedAt - 60_000).toISOString(),
				type: "user",
				message: { role: "user", content: "old prompt" },
			})}\n`,
		);
		const oldTime = new Date(startedAt - 60_000);
		utimesSync(oldFile, oldTime, oldTime);

		const freshFile = join(projectDir, "fresh.jsonl");
		writeFileSync(
			freshFile,
			[
				JSON.stringify({
					sessionId: "fresh",
					cwd: "/work/app",
					timestamp: new Date(startedAt + 500).toISOString(),
					type: "user",
					message: { role: "user", content: "<command-name>/clear</command-name>" },
				}),
				JSON.stringify({
					sessionId: "fresh",
					cwd: "/work/app",
					timestamp: new Date(startedAt + 1_000).toISOString(),
					type: "user",
					message: { role: "user", content: "<user_query>排查登录鉴权超时</user_query>" },
				}),
			].join("\n"),
		);

		const title = await locateExternalSessionTitleAsync({
			agentId: "claude-code",
			sessionsRoot: root,
			cwd: "/work/app",
			startedAt,
		});
		expect(title).toBe("排查登录鉴权超时");
	});

	it("extracts the first user message from a Codex rollout session", async () => {
		const root = createRoot();
		const dayDir = join(root, "2026", "12", "29");
		mkdirSync(dayDir, { recursive: true });
		const startedAt = Date.now();

		writeFileSync(
			join(dayDir, "rollout-2026-12-29-1.jsonl"),
			[
				JSON.stringify({
					type: "session_meta",
					timestamp: new Date(startedAt + 100).toISOString(),
					payload: { id: "codex-1", cwd: "/work/app", timestamp: new Date(startedAt + 100).toISOString() },
				}),
				JSON.stringify({
					type: "response_item",
					timestamp: new Date(startedAt + 500).toISOString(),
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: "优化侧边栏会话列表渲染" }],
					},
				}),
			].join("\n"),
		);

		const title = await locateExternalSessionTitleAsync({
			agentId: "codex",
			sessionsRoot: root,
			cwd: "/work/app",
			startedAt,
		});
		expect(title).toBe("优化侧边栏会话列表渲染");
	});

	it("skips Codex AGENTS.md instructions and environment_context blocks to extract the real user prompt", async () => {
		const root = createRoot();
		const dayDir = join(root, "2026", "12", "30");
		mkdirSync(dayDir, { recursive: true });
		const startedAt = Date.now();

		writeFileSync(
			join(dayDir, "rollout-2026-12-30-1.jsonl"),
			[
				JSON.stringify({
					type: "session_meta",
					timestamp: new Date(startedAt + 100).toISOString(),
					payload: { id: "codex-2", cwd: "/work/open-vetta", timestamp: new Date(startedAt + 100).toISOString() },
				}),
				JSON.stringify({
					type: "response_item",
					timestamp: new Date(startedAt + 200).toISOString(),
					payload: {
						type: "message",
						role: "user",
						content: [
							{
								type: "input_text",
								text: "# AGENTS.md instructions for /work/open-vetta\n\n<INSTRUCTIONS>\n# OpenVetta Agent Guide\n</INSTRUCTIONS>",
							},
						],
					},
				}),
				JSON.stringify({
					type: "response_item",
					timestamp: new Date(startedAt + 300).toISOString(),
					payload: {
						type: "message",
						role: "user",
						content: [
							{
								type: "input_text",
								text: "<environment_context>\n<cwd>/work/open-vetta</cwd>\n</environment_context>",
							},
						],
					},
				}),
				JSON.stringify({
					type: "response_item",
					timestamp: new Date(startedAt + 400).toISOString(),
					payload: {
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: "这个项目架构设计如何" }],
					},
				}),
			].join("\n"),
		);

		const title = await locateExternalSessionTitleAsync({
			agentId: "codex",
			sessionsRoot: root,
			cwd: "/work/open-vetta",
			startedAt,
		});
		expect(title).toBe("这个项目架构设计如何");
	});

	it("extracts title from Grok summary sidecar", async () => {
		const root = createRoot();
		const sessionDir = join(root, "ws", "sess-grok");
		mkdirSync(sessionDir, { recursive: true });
		const startedAt = Date.now();
		writeFileSync(
			join(sessionDir, "summary.json"),
			JSON.stringify({
				chat_format_version: 1,
				info: { id: "sess-grok", cwd: "/work/app" },
				generated_title: "Fix retry backoff",
				last_active_at: new Date(startedAt + 1_000).toISOString(),
			}),
		);

		const title = await locateExternalSessionTitleAsync({
			agentId: "grok",
			sessionsRoot: root,
			cwd: "/work/app",
			startedAt,
		});
		expect(title).toBe("Fix retry backoff");
	});

	it("skips generic cursor-agent titles and falls back to prompt_history.json", async () => {
		const root = createRoot();
		const chatDir = join(root, "hash-1", "cursor-chat-1");
		mkdirSync(chatDir, { recursive: true });
		const startedAt = Date.now();
		writeFileSync(
			join(chatDir, "meta.json"),
			JSON.stringify({ cwd: "/work/app", title: "New Agent", updatedAtMs: startedAt + 1_000 }),
		);
		writeFileSync(join(chatDir, "prompt_history.json"), JSON.stringify(["实现单测覆盖率检查"]));

		const title = await locateExternalSessionTitleAsync({
			agentId: "cursor-agent",
			sessionsRoot: root,
			cwd: "/work/app",
			startedAt,
		});
		expect(title).toBe("实现单测覆盖率检查");
	});
});
