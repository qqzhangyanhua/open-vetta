import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeToolResult } from "@vetta/runtime-core/kernel";
import type { OpenResult } from "@vetta/runtime-node/working-copy";
import { describe, expect, it } from "vitest";
import { EXTERNAL_DELEGATION_PHASES } from "../../shared/external-delegation.js";
import {
	createExternalDelegationSessionExtensions,
	type ExternalDelegationPorts,
	readExternalDelegationTool,
} from "./delegate-tool.js";
import type { DetectedExternalAgent } from "./detect-agents.js";
import type { ExternalAgentId } from "./grok-adapter.js";
import { createExternalInvocationService, type ExternalInvocationProcess } from "./service.js";

const TASK = "Add a unit test for the date parser. Keep the public API unchanged.";

class FakeProcess implements ExternalInvocationProcess {
	private data: Array<(chunk: string) => void> = [];
	killed = false;

	onData(listener: (chunk: string) => void): () => void {
		this.data.push(listener);
		return () => {};
	}

	onExit(): () => void {
		return () => {};
	}

	print(text: string): void {
		for (const listener of this.data) listener(text);
	}

	status(body: string): void {
		this.print(`\x1b]7501;${body}\x1b\\`);
	}

	write(): void {}
	resize(): void {}

	kill(): void {
		this.killed = true;
	}
}

function detected(id: ExternalAgentId, label: string): DetectedExternalAgent {
	return { id, label, executable: `/usr/local/bin/${id}`, processForm: "interactive" };
}

function harness(
	options: {
		sessionsRoot?: string;
		failStart?: Error;
		agents?: readonly DetectedExternalAgent[];
		openWorkingCopy?: (input: { readonly id: string; readonly dir: string }) => Promise<OpenResult>;
	} = {},
) {
	const procs: FakeProcess[] = [];
	const started: Array<{ readonly file: string; readonly args: readonly string[]; readonly cwd: string }> = [];
	const sessionRootLookups: Array<{ readonly agentId: string; readonly cwd: string }> = [];
	let nextId = 0;
	const service = createExternalInvocationService({
		processes: {
			async start(request) {
				started.push({ file: request.file, args: request.args, cwd: request.cwd });
				if (options.failStart) throw options.failStart;
				const proc = new FakeProcess();
				procs.push(proc);
				return proc;
			},
		},
		entries: { append() {}, list: () => [], forget() {} },
		artifactDirectory: (sessionId) => join(mkdtempSync(join(tmpdir(), "vetta-delegate-tool-")), sessionId),
		clock: { now: () => Date.now() },
		ids: { next: () => `id-${nextId++}` },
		...(options.openWorkingCopy ? { workingCopies: { open: options.openWorkingCopy } } : {}),
	});
	const ports: ExternalDelegationPorts = {
		service,
		listAgents: async () => options.agents ?? [detected("claude-code", "Claude Code")],
		sessionsDirectory: async (agentId, cwd) => {
			sessionRootLookups.push({ agentId, cwd });
			return options.sessionsRoot ?? null;
		},
		now: () => Date.now(),
	};
	return { ports, procs, started, sessionRootLookups };
}

type DelegationTool = NonNullable<Awaited<ReturnType<typeof readExternalDelegationTool>>>;

async function toolFor(ports: ExternalDelegationPorts): Promise<DelegationTool> {
	const tool = await readExternalDelegationTool("/work/app", ports);
	if (!tool) throw new Error("expected the delegation tool");
	return tool;
}

function validate(tool: DelegationTool, input: Readonly<Record<string, unknown>>) {
	if (!tool.validateInput) throw new Error("expected the delegation tool to validate its input");
	return tool.validateInput(input);
}

function execute(
	tool: DelegationTool,
	input: { readonly agent: string; readonly task: string; readonly isolated?: boolean },
) {
	const phases: string[] = [];
	const controller = new AbortController();
	const result = tool.execute({
		sessionId: "session-1",
		turnId: "turn-1",
		toolCallId: "call-1",
		input: validate(tool, input),
		signal: controller.signal,
		reportPhase: (phase: string) => phases.push(phase),
	});
	return { result, phases, controller };
}

function textOf(result: RuntimeToolResult): string {
	return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function writeClaudeSession(
	root: string,
	lines: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>,
) {
	const project = join(root, "-work-app");
	mkdirSync(project, { recursive: true });
	const body = lines
		.map(({ role, text }) =>
			JSON.stringify({
				type: role,
				sessionId: "delegated",
				cwd: "/work/app",
				timestamp: new Date().toISOString(),
				message: { role, content: role === "user" ? text : [{ type: "text", text }] },
			}),
		)
		.join("\n");
	writeFileSync(join(project, "delegated.jsonl"), `${body}\n`);
}

async function tick(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("createExternalDelegationSessionExtensions", () => {
	it("is only offered in local interactive sessions that penguin runs itself", () => {
		const loadPorts = async () => harness().ports;
		expect(
			createExternalDelegationSessionExtensions({ scenario: "conversation", cwd: "/work/app" }, loadPorts),
		).toHaveLength(1);
		expect(
			createExternalDelegationSessionExtensions({ scenario: "project", cwd: "/work/app" }, loadPorts),
		).toHaveLength(1);
		expect(
			createExternalDelegationSessionExtensions({ scenario: "automation", cwd: "/work/app" }, loadPorts),
		).toEqual([]);
		expect(
			createExternalDelegationSessionExtensions(
				{ scenario: "conversation", cwd: "/work/app", parentSessionPath: "/sessions/parent.jsonl" },
				loadPorts,
			),
		).toEqual([]);
		expect(
			createExternalDelegationSessionExtensions(
				{ scenario: "conversation", cwd: "ssh://devbox/work/app" },
				loadPorts,
			),
		).toEqual([]);
		expect(createExternalDelegationSessionExtensions({ scenario: "conversation", cwd: " " }, loadPorts)).toEqual([]);
	});
});

describe("readExternalDelegationTool", () => {
	it("offers only the installed agents that report when their turn is done", async () => {
		const { ports } = harness({
			agents: [
				detected("claude-code", "Claude Code"),
				detected("agy", "Antigravity"),
				detected("codex", "Codex"),
				detected("droid", "Droid"),
			],
		});
		expect((await toolFor(ports)).inputSchema).toMatchObject({
			properties: { agent: { enum: ["claude-code", "codex"] } },
		});
	});

	it("offers no tool when no such agent is installed or the lookup fails", async () => {
		const none = harness({ agents: [detected("agy", "Antigravity")] });
		expect(await readExternalDelegationTool("/work/app", none.ports)).toBeUndefined();
		const broken = harness();
		const ports: ExternalDelegationPorts = {
			...broken.ports,
			listAgents: async () => {
				throw new Error("login shell timed out");
			},
		};
		expect(await readExternalDelegationTool("/work/app", ports)).toBeUndefined();
	});

	it("rejects an agent that was not offered and an empty task", async () => {
		const tool = await toolFor(harness().ports);
		expect(() => validate(tool, { agent: "codex", task: TASK })).toThrow(/agent must be one of claude-code/);
		expect(() => validate(tool, { agent: "claude-code", task: "   " })).toThrow(/task must be/);
		expect(() => validate(tool, { agent: "claude-code", task: TASK, isolated: "yes" })).toThrow(
			/isolated must be true or false/,
		);
		expect(validate(tool, { agent: "claude-code", task: `  ${TASK}\n` })).toEqual({
			agent: "claude-code",
			task: TASK,
			isolated: false,
		});
		expect(validate(tool, { agent: "claude-code", task: TASK, isolated: true })).toMatchObject({ isolated: true });
	});
});

describe("delegate_to_external_agent", () => {
	it("runs the task in a new terminal and returns the agent's final reply from its own session file", async () => {
		const sessionsRoot = mkdtempSync(join(tmpdir(), "vetta-claude-projects-"));
		const h = harness({ sessionsRoot });
		const run = execute(await toolFor(h.ports), { agent: "claude-code", task: TASK });
		await tick();
		expect(h.started).toEqual([{ file: "claude", args: [TASK], cwd: "/work/app" }]);
		h.procs[0]?.status("state=working");
		h.procs[0]?.status("state=blocked:kind=permission");
		h.procs[0]?.status("state=working");
		writeClaudeSession(sessionsRoot, [
			{ role: "user", text: TASK },
			{ role: "assistant", text: "Added src/date.test.ts with 4 cases. All tests pass." },
		]);
		h.procs[0]?.status("state=done");
		const result = await run.result;
		expect(run.phases).toEqual([
			EXTERNAL_DELEGATION_PHASES.starting,
			EXTERNAL_DELEGATION_PHASES.working,
			EXTERNAL_DELEGATION_PHASES.permission,
			EXTERNAL_DELEGATION_PHASES.working,
			EXTERNAL_DELEGATION_PHASES.readingReply,
		]);
		expect(h.sessionRootLookups).toEqual([{ agentId: "claude-code", cwd: "/work/app" }]);
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("Claude Code finished its turn");
		expect(textOf(result)).toContain("Added src/date.test.ts with 4 cases. All tests pass.");
		expect(textOf(result)).toContain("Check the changes yourself");
		expect(result.details).toEqual({
			externalDelegation: { invocationId: "id-0", agentId: "claude-code", outcome: "turn-finished" },
		});
		expect(h.procs[0]?.killed).toBe(false);
	});

	it("falls back to the end of the terminal output when the session file cannot be found", async () => {
		const h = harness();
		const run = execute(await toolFor(h.ports), { agent: "claude-code", task: TASK });
		await tick();
		h.procs[0]?.status("state=working");
		h.procs[0]?.print("Wrote src/date.test.ts\r\n");
		h.procs[0]?.status("state=done");
		const text = textOf(await run.result);
		expect(text).toContain("could not be read from its session file");
		expect(text).toContain("Wrote src/date.test.ts");
	});

	it("tells penguin when the agent could not be started", async () => {
		const h = harness({ failStart: new Error("spawn claude ENOENT") });
		const result = await execute(await toolFor(h.ports), { agent: "claude-code", task: TASK }).result;
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Claude Code could not run: spawn claude ENOENT");
		expect(result.details).toMatchObject({ externalDelegation: { outcome: "failed" } });
	});

	it("reports the agent's own error as a failed result", async () => {
		const h = harness();
		const run = execute(await toolFor(h.ports), { agent: "claude-code", task: TASK });
		await tick();
		h.procs[0]?.status("state=working");
		h.procs[0]?.status(`state=error:msg=${Buffer.from("rate limited").toString("base64")}`);
		const result = await run.result;
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Claude Code reported an error and stopped: rate limited");
	});

	it("runs the task in a working copy of its own when asked, leaving the project directory unchanged", async () => {
		const opened: Array<{ readonly id: string; readonly dir: string }> = [];
		const h = harness({
			openWorkingCopy: async (input) => {
				opened.push(input);
				const cwd = `/copies/${input.id}/app`;
				return {
					kind: "copy",
					copy: {
						id: input.id,
						kind: "git-worktree",
						coordinatorDir: "/work/app",
						path: cwd,
						cwd,
						status: "open",
					},
				};
			},
		});
		const run = execute(await toolFor(h.ports), { agent: "claude-code", task: TASK, isolated: true });
		await tick();
		expect(opened).toEqual([{ id: "external-id-0", dir: "/work/app" }]);
		expect(h.started).toEqual([{ file: "claude", args: [TASK], cwd: "/copies/external-id-0/app" }]);
		h.procs[0]?.status("state=working");
		h.procs[0]?.status("state=done");
		const result = await run.result;

		expect(h.sessionRootLookups).toEqual([{ agentId: "claude-code", cwd: "/copies/external-id-0/app" }]);
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain(
			"Claude Code worked in an isolated working copy at /copies/external-id-0/app; the project directory is unchanged.",
		);
		expect(textOf(result)).not.toContain("Check the changes yourself");
		expect(result.details).toEqual({
			externalDelegation: {
				invocationId: "id-0",
				agentId: "claude-code",
				outcome: "turn-finished",
				workingCopyId: "external-id-0",
			},
		});
	});

	it("asks penguin to check with the user when no working copy can be opened, instead of using the project", async () => {
		const h = harness({ openWorkingCopy: async () => ({ kind: "use-claims", reason: "unborn-repository" }) });

		await expect(
			execute(await toolFor(h.ports), { agent: "claude-code", task: TASK, isolated: true }).result,
		).rejects.toThrow(
			"no working copy can be opened for this project (unborn-repository). Ask the user before delegating without isolated.",
		);
		expect(h.started).toEqual([]);
	});

	it("stops the delegated terminal when penguin is stopped", async () => {
		const h = harness();
		const run = execute(await toolFor(h.ports), { agent: "claude-code", task: TASK });
		await tick();
		h.procs[0]?.status("state=working");
		run.controller.abort();
		await expect(run.result).rejects.toThrow();
		expect(h.procs[0]?.killed).toBe(true);
	});
});
