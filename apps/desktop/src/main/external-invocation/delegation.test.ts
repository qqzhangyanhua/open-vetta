import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProgramStatusFacet } from "../../shared/program-status/index.js";
import { type ExternalDelegationEnd, runExternalDelegation } from "./delegation.js";
import { createExternalInvocationService, type ExternalInvocationProcess } from "./service.js";

class FakeProcess implements ExternalInvocationProcess {
	private data: Array<(chunk: string) => void> = [];
	private exit: Array<(event: { exitCode: number | null }) => void> = [];
	killed = false;

	onData(listener: (chunk: string) => void): () => void {
		this.data.push(listener);
		return () => {};
	}

	onExit(listener: (event: { exitCode: number | null }) => void): () => void {
		this.exit.push(listener);
		return () => {};
	}

	status(body: string): void {
		for (const listener of this.data) listener(`\x1b]7501;${body}\x1b\\`);
	}

	emitExit(exitCode: number | null): void {
		for (const listener of this.exit) listener({ exitCode });
	}

	write(): void {}
	resize(): void {}

	kill(): void {
		this.killed = true;
	}
}

function harness(options?: { failStart?: Error }) {
	const procs: FakeProcess[] = [];
	const started: Array<readonly string[]> = [];
	let nextId = 0;
	const service = createExternalInvocationService({
		processes: {
			async start(request) {
				started.push(request.args);
				if (options?.failStart) throw options.failStart;
				const proc = new FakeProcess();
				procs.push(proc);
				return proc;
			},
		},
		entries: { append() {}, list: () => [], forget() {} },
		artifactDirectory: (sessionId) => join(mkdtempSync(join(tmpdir(), "vetta-delegation-")), sessionId),
		clock: { now: () => Date.parse("2026-12-28T06:00:00.000Z") },
		ids: { next: () => `id-${nextId++}` },
	});
	const controller = new AbortController();
	const activities: Array<ProgramStatusFacet | null> = [];
	let end: ExternalDelegationEnd | null = null;
	const run = runExternalDelegation(service, {
		sessionId: "session-1",
		cwd: "/work/app",
		agentId: "claude-code",
		task: "add a test for the parser",
		toolCallId: "call-1",
		signal: controller.signal,
		onActivity: (activity) => activities.push(activity),
	}).then((result) => {
		end = result.end;
		return result;
	});
	return {
		service,
		procs,
		started,
		controller,
		activities,
		run,
		ended: () => end,
	};
}

async function tick(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("runExternalDelegation", () => {
	it("starts its own terminal with the task and ends when the agent finishes the turn, leaving the terminal open", async () => {
		const h = harness();
		await tick();
		expect(h.started).toEqual([["add a test for the parser"]]);
		h.procs[0]?.status("state=working");
		h.procs[0]?.status("state=blocked:kind=permission");
		h.procs[0]?.status("state=working");
		await tick();
		expect(h.ended()).toBeNull();
		h.procs[0]?.status("state=done");
		const result = await h.run;
		expect(result).toEqual({ invocationId: "id-0", end: { kind: "turn-finished" } });
		expect(h.activities.map((activity) => activity?.state)).toEqual(["working", "blocked", "working", "done"]);
		expect(h.procs[0]?.killed).toBe(false);
	});

	it("does not count an idle report from before the agent started working as the end of the turn", async () => {
		const h = harness();
		await tick();
		h.procs[0]?.status("state=idle");
		await tick();
		expect(h.ended()).toBeNull();
		h.procs[0]?.status("state=working");
		h.procs[0]?.status("state=idle");
		expect((await h.run).end).toEqual({ kind: "turn-finished" });
	});

	it("reports an error the agent hit during the turn", async () => {
		const h = harness();
		await tick();
		h.procs[0]?.status("state=working");
		h.procs[0]?.status(`state=error:msg=${Buffer.from("rate limited").toString("base64")}`);
		expect((await h.run).end).toEqual({ kind: "turn-failed", message: "rate limited" });
	});

	it("stops the delegated terminal when penguin is stopped", async () => {
		const h = harness();
		await tick();
		h.procs[0]?.status("state=working");
		h.controller.abort();
		expect((await h.run).end).toEqual({ kind: "stopped" });
		expect(h.procs[0]?.killed).toBe(true);
	});

	it("stops a terminal that was still being spawned when penguin was stopped", async () => {
		const h = harness();
		h.controller.abort();
		expect((await h.run).end).toEqual({ kind: "stopped" });
		expect(h.procs[0]?.killed).toBe(true);
	});

	it("ends when the user closes the terminal or the agent exits", async () => {
		const closed = harness();
		await tick();
		closed.service.stop("id-0");
		expect((await closed.run).end).toEqual({ kind: "stopped" });

		const exited = harness();
		await tick();
		exited.procs[0]?.emitExit(0);
		expect((await exited.run).end).toEqual({ kind: "exited" });
	});

	it("reports a terminal that could not be started", async () => {
		const h = harness({ failStart: new Error("spawn claude ENOENT") });
		expect((await h.run).end).toEqual({ kind: "failed", reason: "spawn claude ENOENT" });
	});

	it("does not start anything when penguin was already stopped", async () => {
		const service = createExternalInvocationService({
			processes: {
				async start() {
					throw new Error("must not start");
				},
			},
			entries: { append() {}, list: () => [], forget() {} },
			artifactDirectory: () => mkdtempSync(join(tmpdir(), "vetta-delegation-")),
			clock: { now: () => 0 },
			ids: { next: () => "id" },
		});
		const controller = new AbortController();
		controller.abort();
		await expect(
			runExternalDelegation(service, {
				sessionId: "session-1",
				cwd: "/work/app",
				agentId: "claude-code",
				task: "anything",
				toolCallId: "call-1",
				signal: controller.signal,
			}),
		).rejects.toThrow();
	});
});
