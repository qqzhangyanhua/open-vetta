import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenResult } from "@vetta/runtime-node/working-copy";
import { describe, expect, it } from "vitest";
import {
	PROGRAM_STATUS_OSC_PREFIX,
	PROGRAM_STATUS_QUERY_REPLY,
	type ProgramStatusFacet,
} from "../../shared/program-status/index.js";
import {
	createExternalInvocationService,
	type ExternalInvocationEntry,
	type ExternalInvocationEvent,
	type ExternalInvocationProcess,
	type ExternalInvocationProgramStatusSnapshot,
} from "./service.js";

/** Vetta 自己管会话，Grok 启动时关掉它自带的左侧会话侧栏。 */
const GROK_ENV = { GROK_SIDEBAR: "0" };

class FakeProcess implements ExternalInvocationProcess {
	private data: Array<(chunk: string) => void> = [];
	private exit: Array<(event: { exitCode: number | null }) => void> = [];

	onData(listener: (chunk: string) => void): () => void {
		this.data.push(listener);
		return () => {
			this.data = this.data.filter((item) => item !== listener);
		};
	}

	onExit(listener: (event: { exitCode: number | null }) => void): () => void {
		this.exit.push(listener);
		return () => {
			this.exit = this.exit.filter((item) => item !== listener);
		};
	}

	emitData(chunk: string): void {
		for (const listener of this.data) listener(chunk);
	}

	readonly written: string[] = [];

	emitExit(exitCode: number | null): void {
		for (const listener of this.exit) listener({ exitCode });
	}

	write(data: string): void {
		this.written.push(data);
	}

	readonly resizes: Array<[number, number]> = [];

	resize(cols: number, rows: number): void {
		this.resizes.push([cols, rows]);
	}

	killed = false;

	kill(): void {
		this.killed = true;
	}
}

function harness(options?: {
	failStart?: Error;
	failAppend?: Error;
	/** 启动停在这一步，直到测试放行。 */
	holdLaunchAt?: "environment" | "process";
	limit?: number;
	outputFlushDebounceMs?: number;
	openWorkingCopy?: (input: { readonly id: string; readonly dir: string }) => Promise<OpenResult>;
}) {
	const entries: ExternalInvocationEntry[] = [];
	const events: ExternalInvocationEvent[] = [];
	const started: Array<{ file: string; args: readonly string[]; cwd: string }> = [];
	const procs: FakeProcess[] = [];
	const writeFailures: unknown[] = [];
	let releaseLaunch = (): void => {};
	const launchGate = new Promise<void>((resolve) => {
		releaseLaunch = resolve;
	});
	let now = Date.parse("2026-09-24T06:00:00.000Z");
	let nextId = 0;
	const directory = mkdtempSync(join(tmpdir(), "vetta-external-invocation-"));
	const sessionsRoot = mkdtempSync(join(tmpdir(), "vetta-grok-sessions-"));
	const service = createExternalInvocationService({
		processes: {
			async start(request) {
				started.push(request);
				if (options?.holdLaunchAt === "process") await launchGate;
				if (options?.failStart) throw options.failStart;
				const proc = new FakeProcess();
				procs.push(proc);
				return proc;
			},
		},
		entries: {
			append(entry) {
				if (options?.failAppend) throw options.failAppend;
				entries.push(entry);
			},
			list() {
				return entries;
			},
			forget(sessionId) {
				for (let index = entries.length - 1; index >= 0; index -= 1) {
					if (entries[index]?.sessionId === sessionId) entries.splice(index, 1);
				}
			},
		},
		artifactDirectory: (sessionId) => join(directory, sessionId),
		clock: { now: () => now },
		ids: { next: () => `id-${nextId++}` },
		outputLimitBytes: options?.limit,
		outputFlushDebounceMs: options?.outputFlushDebounceMs,
		sessionsDirectory: () => sessionsRoot,
		onEntryWriteFailed: (error) => writeFailures.push(error),
		...(options?.holdLaunchAt === "environment"
			? {
					resolveLaunchEnvironment: async () => {
						await launchGate;
						return null;
					},
				}
			: {}),
		...(options?.openWorkingCopy ? { workingCopies: { open: options.openWorkingCopy } } : {}),
	});
	const unsubscribe = service.subscribe("session-1", (event) => events.push(event));
	return {
		service,
		entries,
		events,
		started,
		procs,
		directory,
		sessionsRoot,
		writeFailures,
		releaseLaunch,
		unsubscribe,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

describe("external invocation service", () => {
	it("records running then completed with exit code 0, and writes the output beside the session", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "fix the test",
			agentId: "grok",
		});
		expect(h.events.map((event) => event.type)).toEqual(["running"]);
		expect(h.started).toEqual([{ file: "grok", args: ["--", "fix the test"], cwd: "/work/app", env: GROK_ENV }]);
		expect(h.started[0]?.args).not.toContain("--always-approve");
		h.advance(1000);
		h.procs[0]?.emitData("hello grok");
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(h.events.map((event) => event.type)).toEqual(["running", "output", "completed"]);
		expect(h.events.find((event) => event.type === "completed")).toMatchObject({
			exitCode: 0,
			invocationId: started.invocationId,
		});
		expect(h.entries.map((entry) => entry.data.status)).toEqual(["running", "completed"]);
		expect(h.entries[0]?.data).toMatchObject({ status: "running" });
		expect(h.entries[1]?.data).toMatchObject({
			status: "completed",
			exitCode: 0,
			invocationId: started.invocationId,
			prompt: "fix the test",
		});
		expect(h.entries[0]).not.toBe(h.entries[1]);
		expect(readFileSync(join(h.directory, "session-1", `${started.invocationId}.pty`), "utf8")).toBe("hello grok");
	});

	it("records a non-zero exit as failed and keeps the exit code", async () => {
		const h = harness();
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "boom", agentId: "grok" });
		h.procs[0]?.emitExit(2);
		await viWait();
		expect(h.events.at(-1)).toMatchObject({ type: "failed", exitCode: 2, reason: "exit 2" });
		expect(h.entries.at(-1)?.data.status).toBe("failed");
		expect(h.entries.at(-1)?.data.exitCode).toBe(2);
	});

	it("records a spawn failure as failed with the reason and does not rewrite the running entry", async () => {
		const h = harness({ failStart: new Error("Executable not found: grok") });
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "hi", agentId: "grok" });
		expect(h.events.map((event) => event.type)).toEqual(["running", "failed"]);
		expect(h.events[1]).toMatchObject({ type: "failed", exitCode: null, reason: "Executable not found: grok" });
		expect(h.entries.map((entry) => entry.data.status)).toEqual(["running", "failed"]);
		expect(h.entries[0]?.data.status).toBe("running");
		expect(h.entries[1]?.data.failureReason).toBe("Executable not found: grok");
	});

	it("keeps the head and tail when output exceeds the limit and records how many bytes were dropped", async () => {
		const h = harness({ limit: 8 });
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "long",
			agentId: "grok",
		});
		h.procs[0]?.emitData("AAAABBBBCCCC");
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(readFileSync(join(h.directory, "session-1", `${started.invocationId}.pty`), "utf8")).toBe("AAAACCCC");
		expect(h.entries.at(-1)?.data.discardedBytes).toBe(4);
	});

	it("gives a subscriber the saved output and then live output", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "watch",
			agentId: "grok",
		});
		h.procs[0]?.emitData("saved");
		const seen: string[] = [];
		h.service.subscribe("session-1", (event) => {
			if (event.type === "output" && event.invocationId === started.invocationId) seen.push(event.chunk);
		});
		expect(seen).toEqual(["saved"]);
		h.procs[0]?.emitData(" live");
		expect(seen).toEqual(["saved", " live"]);
	});

	it("reads the saved output back after shutdown and service recreation", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "replay",
			agentId: "grok",
		});
		h.procs[0]?.emitData("HEADTAIL");
		h.service.shutdown();
		const again = createExternalInvocationService({
			processes: {
				async start() {
					throw new Error("unused");
				},
			},
			artifactDirectory: (sessionId) => join(h.directory, sessionId),
			entries: { append() {}, list: () => [], forget() {} },
			clock: { now: () => Date.parse("2026-09-24T06:00:00.000Z") },
			ids: { next: () => "later" },
		});
		expect(again.readOutput("session-1", started.invocationId)).toEqual({
			head: "HEADTAIL",
			tail: "",
			discardedBytes: 0,
		});
	});

	it("debounces disk persistence for rapid PTY chunks while keeping live readOutput up to date", async () => {
		const h = harness({ outputFlushDebounceMs: 30 });
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "burst",
			agentId: "grok",
		});
		const file = join(h.directory, "session-1", `${started.invocationId}.pty`);
		for (let i = 0; i < 20; i += 1) h.procs[0]?.emitData(`chunk-${i};`);

		// 内存读即时可见，但不会在每次 onData 同步刷盘阻塞主进程。
		expect(h.service.readOutput("session-1", started.invocationId)?.head).toContain("chunk-19;");
		expect(existsSync(file)).toBe(false);

		await new Promise((resolve) => setTimeout(resolve, 70));
		expect(readFileSync(file, "utf8")).toContain("chunk-19;");
	});

	it("cancels pending debounced output flush when the session is deleted", async () => {
		const h = harness({ outputFlushDebounceMs: 30 });
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "ephemeral",
			agentId: "grok",
		});
		const file = join(h.directory, "session-1", `${started.invocationId}.pty`);
		h.procs[0]?.emitData("temporary output");
		await h.service.deleteSession("session-1");
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(existsSync(file)).toBe(false);
	});

	it("passes @ path lines in front of the question to the CLI", async () => {
		const h = harness();
		await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "fix the test",
			agentId: "grok",
			referencedPaths: ["/work/app/src/a.ts", "/work/app/src"],
		});
		expect(h.started[0]?.args).toEqual(["--", "@/work/app/src/a.ts\n@/work/app/src\nfix the test"]);
	});

	it("rejects a remote project directory before starting a process", async () => {
		const h = harness();
		await expect(
			h.service.start({
				sessionId: "session-1",
				cwd: "ssh://host-1/srv/app",
				prompt: "fix the test",
				agentId: "grok",
			}),
		).rejects.toThrow(/remote projects do not support/i);
		expect(h.started).toEqual([]);
		expect(h.entries).toEqual([]);
	});

	it("keeps running after the renderer disconnects and replays the full output on resubscribe", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "keep going",
			agentId: "grok",
		});
		h.procs[0]?.emitData("before ");
		h.unsubscribe();
		h.procs[0]?.emitData("away ");
		expect(h.procs[0]?.killed).toBe(false);
		const seen: string[] = [];
		h.service.subscribe("session-1", (event) => {
			if (event.type === "output" && event.invocationId === started.invocationId) seen.push(event.chunk);
		});
		expect(seen.join("")).toBe("before away ");
		h.procs[0]?.emitData("live");
		expect(seen.join("")).toBe("before away live");
	});

	it("stops the process and deletes artifacts when the session is deleted, and stops every process on shutdown", async () => {
		const h = harness();
		const first = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "one",
			agentId: "grok",
		});
		const second = await h.service.start({
			sessionId: "session-2",
			cwd: "/work/other",
			prompt: "two",
			agentId: "grok",
		});
		h.procs[0]?.emitData("kept");
		await h.service.deleteSession("session-1");
		expect(h.procs[0]?.killed).toBe(true);
		expect(h.procs[1]?.killed).toBe(false);
		expect(() => readFileSync(join(h.directory, "session-1", `${first.invocationId}.pty`))).toThrow();
		h.service.shutdown();
		expect(h.procs[1]?.killed).toBe(true);
		expect(h.entries.filter((entry) => entry.data.invocationId === second.invocationId).at(-1)?.data.status).toBe(
			"running",
		);
	});

	it("marks running and queued invocations interrupted by app exit when recovering at startup", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "still going",
			agentId: "grok",
		});
		h.service.shutdown();
		h.entries.push({
			sessionId: "session-1",
			entryId: "queued-entry",
			customType: "vetta.external_invocation",
			timestamp: "2026-09-24T06:00:00.000Z",
			data: {
				invocationId: "queued-1",
				agentId: "grok",
				prompt: "wait",
				cwd: "/work/app",
				status: "queued",
				exitCode: null,
				failureReason: null,
				interruptReason: null,
				discardedBytes: 0,
				outputPath: join(h.directory, "session-1", "queued-1.pty"),
				startedAt: "2026-09-24T06:00:00.000Z",
				endedAt: null,
				externalSessionId: null,
				ordinal: 2,
			},
		});
		await h.service.recover();
		const latest = (invocationId: string) =>
			h.entries.filter((entry) => entry.data.invocationId === invocationId).at(-1)?.data;
		expect(latest(started.invocationId)).toMatchObject({
			status: "interrupted",
			interruptReason: "app-exit",
			failureReason: "已中断（应用退出）",
		});
		expect(latest("queued-1")).toMatchObject({
			status: "interrupted",
			interruptReason: "app-exit",
			failureReason: "已中断（应用退出）",
		});
	});

	it("writes that the user stopped the invocation", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "stop me",
			agentId: "grok",
		});
		h.service.stop(started.invocationId);
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(h.procs[0]?.killed).toBe(true);
		expect(h.entries.at(-1)?.data).toMatchObject({
			status: "interrupted",
			interruptReason: "user",
			failureReason: "已中断（你停止了它）",
		});
		expect(h.events.at(-1)).toMatchObject({
			type: "interrupted",
			reason: "user",
			message: "已中断（你停止了它）",
		});
		expect(h.events.some((event) => event.type === "completed" || event.type === "failed")).toBe(false);
	});

	it("does not start another Grok process while that session's interactive Grok is still running", async () => {
		const h = harness();
		const first = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "fix the test",
			agentId: "grok",
		});
		const second = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "and the lint",
			agentId: "grok",
		});
		expect(second.invocationId).toBe(first.invocationId);
		expect(h.started).toEqual([{ file: "grok", args: ["--", "fix the test"], cwd: "/work/app", env: GROK_ENV }]);
		expect(h.events.some((event) => event.type === "queued")).toBe(false);
	});

	it("resumes Grok after the interactive process exits", async () => {
		const h = harness();
		const first = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "fix the test",
			agentId: "grok",
		});
		writeGrokSummary(h.sessionsRoot, "sess-9", "/work/app", "2026-09-24T06:00:00.000Z");
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(
			h.entries.filter((entry) => entry.data.invocationId === first.invocationId).at(-1)?.data.externalSessionId,
		).toBe("sess-9");
		const second = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "and the lint",
			agentId: "grok",
		});
		expect(h.started).toEqual([
			{ file: "grok", args: ["--", "fix the test"], cwd: "/work/app", env: GROK_ENV },
			{ file: "grok", args: ["--resume", "sess-9", "--", "and the lint"], cwd: "/work/app", env: GROK_ENV },
		]);
		expect(h.events.some((event) => event.type === "running" && event.invocationId === second.invocationId)).toBe(
			true,
		);
	});

	it("queues a second Vetta session that resumes the same external session", async () => {
		const h = harness();
		h.unsubscribe();
		const seen: ExternalInvocationEvent[] = [];
		h.service.subscribe("session-b", (event) => seen.push(event));
		await h.service.start({
			sessionId: "session-a",
			cwd: "/work/app",
			prompt: "first",
			agentId: "grok",
			externalSessionId: "sess-9",
		});
		const queued = await h.service.start({
			sessionId: "session-b",
			cwd: "/work/app",
			prompt: "second",
			agentId: "grok",
			externalSessionId: "sess-9",
		});
		expect(h.started).toHaveLength(1);
		expect(seen.map((event) => event.type)).toEqual(["queued"]);
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(h.started[1]?.args).toEqual(["--resume", "sess-9", "--", "second"]);
		expect(seen.some((event) => event.type === "running" && event.invocationId === queued.invocationId)).toBe(true);
	});

	it("never starts a follow-up that was cancelled while queued", async () => {
		const h = harness();
		await h.service.start({
			sessionId: "session-a",
			cwd: "/work/app",
			prompt: "first",
			agentId: "grok",
			externalSessionId: "sess-9",
		});
		const queued = await h.service.start({
			sessionId: "session-b",
			cwd: "/work/app",
			prompt: "second",
			agentId: "grok",
			externalSessionId: "sess-9",
		});
		h.service.stop(queued.invocationId);
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(h.started).toHaveLength(1);
		expect(h.entries.filter((entry) => entry.data.invocationId === queued.invocationId).at(-1)?.data).toMatchObject({
			status: "interrupted",
			interruptReason: "cancelled",
		});
	});

	it("starts an explicit new session immediately instead of queueing behind the current one", async () => {
		const h = harness();
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "first", agentId: "grok" });
		await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "elsewhere",
			agentId: "grok",
			newSession: true,
		});
		expect(h.started).toEqual([
			{ file: "grok", args: ["--", "first"], cwd: "/work/app", env: GROK_ENV },
			{ file: "grok", args: ["--", "elsewhere"], cwd: "/work/app", env: GROK_ENV },
		]);
		expect(h.events.some((event) => event.type === "queued")).toBe(false);
	});

	it("opens OMP from the panel menu as its own terminal instead of a print turn", async () => {
		const h = harness();
		await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "",
			agentId: "omp",
			newSession: true,
		});
		expect(h.started).toEqual([{ file: "omp", args: [], cwd: "/work/app" }]);
	});

	it("runs OMP and Grok at the same time without queueing either one", async () => {
		const h = harness();
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "from omp", agentId: "omp" });
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "from grok", agentId: "grok" });
		expect(h.events.some((event) => event.type === "queued")).toBe(false);
		expect(h.started).toEqual([
			{ file: "omp", args: ["from omp"], cwd: "/work/app" },
			{ file: "grok", args: ["--", "from grok"], cwd: "/work/app", env: GROK_ENV },
		]);
		expect(h.procs).toHaveLength(2);
	});

	it("resumes a history record in its own directory with that session id, and queues behind a run of the same session", async () => {
		const h = harness();
		h.unsubscribe();
		const seen: ExternalInvocationEvent[] = [];
		h.service.subscribe("session-b", (event) => seen.push(event));
		const recorded = mkdtempSync(join(tmpdir(), "vetta-history-resume-"));
		try {
			const first = await h.service.start({
				sessionId: "session-a",
				cwd: "/work/app",
				prompt: "from history",
				agentId: "grok",
				historyResume: { externalSessionId: "sess-9", cwd: recorded },
			});
			const queued = await h.service.start({
				sessionId: "session-b",
				cwd: "/work/other",
				prompt: "still that session",
				agentId: "grok",
				historyResume: { externalSessionId: "sess-9", cwd: recorded },
			});
			expect(h.started).toEqual([
				{ file: "grok", args: ["--resume", "sess-9", "--", "from history"], cwd: recorded, env: GROK_ENV },
			]);
			expect(seen.some((event) => event.type === "queued" && event.invocationId === queued.invocationId)).toBe(true);
			h.procs[0]?.emitExit(0);
			await viWait();
			expect(h.started[1]).toEqual({
				file: "grok",
				args: ["--resume", "sess-9", "--", "still that session"],
				cwd: recorded,
				env: GROK_ENV,
			});
			expect(
				h.entries.some((entry) => entry.data.invocationId === first.invocationId && entry.data.cwd === recorded),
			).toBe(true);
		} finally {
			rmSync(recorded, { recursive: true, force: true });
		}
	});

	it("rejects a history resume when the recorded directory is gone", async () => {
		const h = harness();
		const missing = join(mkdtempSync(join(tmpdir(), "vetta-history-missing-")), "gone");
		await expect(
			h.service.start({
				sessionId: "session-1",
				cwd: "/work/app",
				prompt: "continue",
				agentId: "grok",
				historyResume: { externalSessionId: "sess-9", cwd: missing },
			}),
		).rejects.toThrow(/directory/i);
		expect(h.started).toHaveLength(0);
	});

	it("rebuilds penguin origins from invocation entries, and drops them when that session is deleted", async () => {
		const h = harness();
		h.entries.push(
			invocationEntry("session-2", "from-history", "sess-8", "sess-8"),
			invocationEntry("session-1", "started-here", null, null),
			invocationEntry("session-1", "started-here", "sess-9", null),
			invocationEntry("session-2", "resumed-later", "sess-9", "sess-9"),
		);
		expect(h.service.origins()).toEqual([
			{ externalSessionId: "sess-9", sessionId: "session-1", invocationId: "started-here" },
		]);
		await h.service.deleteSession("session-1");
		expect(h.service.origins()).toEqual([]);
	});

	it("reports each session's latest external agent with the id it last recorded, and forgets deleted sessions", async () => {
		const h = harness();
		h.entries.push(
			invocationEntry("session-1", "grok-first", "sess-9", null),
			withAgent(invocationEntry("session-1", "claude-run", "claude-7", null), "claude-code"),
			// 又换回 Grok：这一次还没记下 id，续接的仍是之前那个 Grok 会话。
			invocationEntry("session-1", "grok-again", null, null),
			withAgent(invocationEntry("session-2", "agy-run", null, null), "agy"),
		);
		expect(h.service.sessionAgents()).toEqual([
			{ sessionId: "session-1", agentId: "grok", externalSessionId: "sess-9" },
			{ sessionId: "session-2", agentId: "agy", externalSessionId: null },
		]);
		await h.service.deleteSession("session-1");
		expect(h.service.sessionAgents()).toEqual([{ sessionId: "session-2", agentId: "agy", externalSessionId: null }]);
	});

	it("writes terminal keyboard input into the process", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "confirm",
			agentId: "grok",
		});
		h.service.writeInput(started.invocationId, "y\n");
		expect(h.procs[0]?.written).toEqual(["y\n"]);
	});

	it("resizes the live PTY so the TUI can fill the panel", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "hello",
			agentId: "grok",
		});
		h.service.resize(started.invocationId, 160, 48);
		h.service.resize(started.invocationId, 1, 1);
		expect(h.procs[0]?.resizes).toEqual([[160, 48]]);
	});

	it("deleting a session starts the other session waiting on the same lock", async () => {
		const h = harness();
		h.unsubscribe();
		const seen: ExternalInvocationEvent[] = [];
		h.service.subscribe("session-b", (event) => seen.push(event));
		await h.service.start({
			sessionId: "session-a",
			cwd: "/work/app",
			prompt: "first",
			agentId: "grok",
			externalSessionId: "sess-9",
		});
		const queued = await h.service.start({
			sessionId: "session-b",
			cwd: "/work/app",
			prompt: "second",
			agentId: "grok",
			externalSessionId: "sess-9",
		});
		expect(h.started).toHaveLength(1);
		await h.service.deleteSession("session-a");
		await viWait();
		expect(h.started[1]?.args).toEqual(["--resume", "sess-9", "--", "second"]);
		expect(seen.some((event) => event.type === "running" && event.invocationId === queued.invocationId)).toBe(true);
	});

	it("deleting a session does not launch that session's queued follow-up", async () => {
		const h = harness();
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "first", agentId: "omp" });
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "second", agentId: "omp" });
		expect(h.started).toHaveLength(1);
		await h.service.deleteSession("session-1");
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(h.started).toHaveLength(1);
	});

	it("records the Grok session id when the user stops so the next send can resume", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "fix the test",
			agentId: "grok",
		});
		writeGrokSummary(h.sessionsRoot, "sess-9", "/work/app", "2026-09-24T06:00:00.000Z");
		h.service.stop(started.invocationId);
		await viWait();
		expect(h.entries.at(-1)?.data.externalSessionId).toBe("sess-9");
		await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "and the lint",
			agentId: "grok",
		});
		expect(h.started[1]?.args).toEqual(["--resume", "sess-9", "--", "and the lint"]);
	});

	it("records the Grok session id when recovering an interrupted run", async () => {
		const h = harness();
		await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "still going",
			agentId: "grok",
		});
		writeGrokSummary(h.sessionsRoot, "sess-9", "/work/app", "2026-09-24T06:00:00.000Z");
		h.service.shutdown();
		await h.service.recover();
		expect(h.entries.at(-1)?.data).toMatchObject({
			status: "interrupted",
			interruptReason: "app-exit",
			externalSessionId: "sess-9",
		});
	});

	it("starts the PTY immediately without blocking on slow async metadata append and forwards optional cols/rows", async () => {
		const order: string[] = [];
		const entries: ExternalInvocationEntry[] = [];
		let releaseAppend: (() => void) | undefined;
		const startedRequests: Array<{
			file: string;
			args: readonly string[];
			cwd: string;
			cols?: number;
			rows?: number;
		}> = [];
		const procs: FakeProcess[] = [];
		const directory = mkdtempSync(join(tmpdir(), "vetta-external-fast-"));
		const service = createExternalInvocationService({
			processes: {
				async start(request) {
					order.push("process.start");
					startedRequests.push(request);
					const proc = new FakeProcess();
					procs.push(proc);
					return proc;
				},
			},
			entries: {
				async append(entry) {
					order.push(`append.begin:${entry.data.status}`);
					if (entry.data.status === "running") {
						await new Promise<void>((resolve) => {
							releaseAppend = resolve;
						});
					}
					entries.push(entry);
					order.push(`append.end:${entry.data.status}`);
				},
				list: () => entries,
				forget: () => {},
			},
			artifactDirectory: (sessionId) => join(directory, sessionId),
			clock: { now: () => Date.parse("2026-12-28T06:00:00.000Z") },
			ids: { next: () => `id-${order.length}` },
		});

		const started = await service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "hi",
			agentId: "codex",
			cols: 140,
			rows: 42,
		});
		// process.start 与 start() 返回不等待慢速 running append 完成。
		expect(started.invocationId).toBeTruthy();
		expect(order).toEqual(["append.begin:running", "process.start"]);
		expect(startedRequests[0]).toMatchObject({ file: "codex", cols: 140, rows: 42 });

		// 进程先退出时，completed 写入严格排在 running 写入完成之后。
		procs[0]?.emitExit(0);
		releaseAppend?.();
		await viWait();
		await viWait();
		expect(entries.map((entry) => entry.data.status)).toEqual(["running", "completed"]);
		rmSync(directory, { recursive: true, force: true });
	});

	it("skips historical output replay when subscribe is called with replayOutput: false", async () => {
		const h = harness();
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "hi", agentId: "grok" });
		h.procs[0]?.emitData("earlier-output");

		const lateEvents: ExternalInvocationEvent[] = [];
		const unsub = h.service.subscribe("session-1", (event) => lateEvents.push(event), { replayOutput: false });
		expect(lateEvents.map((event) => event.type)).toEqual(["running"]);

		h.procs[0]?.emitData("live-only");
		expect(lateEvents.filter((event) => event.type === "output").map((event) => event.chunk)).toEqual(["live-only"]);
		unsub();
	});

	it("records agentLabel on entries and notifies session naming hooks on start, input, exit, and delete", async () => {
		const entries: ExternalInvocationEntry[] = [];
		const procs: FakeProcess[] = [];
		const startedNotices: Array<{ agentLabel: string; prompt: string; historyResumeTitle?: string }> = [];
		const inputNotices: Array<{ data: string }> = [];
		const outputNotices: Array<{ invocationId: string; cwd: string; agentLabel: string; chunk: string }> = [];
		const exitedNotices: Array<{ invocationId: string }> = [];
		const deletedSessions: string[] = [];
		const directory = mkdtempSync(join(tmpdir(), "vetta-ext-hooks-"));
		const recordedDir = mkdtempSync(join(tmpdir(), "vetta-ext-hooks-cwd-"));
		const service = createExternalInvocationService({
			processes: {
				async start() {
					const proc = new FakeProcess();
					procs.push(proc);
					return proc;
				},
			},
			entries: {
				append(entry) {
					entries.push(entry);
				},
				list: () => entries,
				forget() {},
			},
			artifactDirectory: (sessionId) => join(directory, sessionId),
			clock: { now: () => Date.parse("2026-09-24T06:00:00.000Z") },
			ids: { next: () => `id-${entries.length}` },
			onStarted: (notice) => startedNotices.push(notice),
			onInput: (notice) => inputNotices.push(notice),
			onOutput: (notice) => outputNotices.push(notice),
			onExited: (notice) => exitedNotices.push(notice),
			onSessionDeleted: (sessionId) => deletedSessions.push(sessionId),
		});

		const { invocationId } = await service.start({
			sessionId: "session-hooks",
			cwd: recordedDir,
			prompt: "",
			agentId: "claude-code",
			historyResume: { externalSessionId: "cc-1", cwd: recordedDir, title: "Continue refactor" },
		});
		expect(entries[0]?.data.agentLabel).toBe("Claude Code");
		expect(startedNotices).toEqual([
			expect.objectContaining({ agentLabel: "Claude Code", prompt: "", historyResumeTitle: "Continue refactor" }),
		]);

		service.writeInput(invocationId, "hello\r");
		expect(inputNotices).toEqual([expect.objectContaining({ data: "hello\r" })]);

		procs[0]?.emitData("Local: http://localhost:5173/\r\n");
		expect(outputNotices).toEqual([
			expect.objectContaining({
				invocationId,
				cwd: recordedDir,
				agentLabel: "Claude Code",
				chunk: "Local: http://localhost:5173/\r\n",
			}),
		]);

		procs[0]?.emitExit(0);
		await viWait();
		expect(exitedNotices).toEqual([expect.objectContaining({ invocationId })]);

		await service.deleteSession("session-hooks");
		expect(deletedSessions).toEqual(["session-hooks"]);
		rmSync(directory, { recursive: true, force: true });
		rmSync(recordedDir, { recursive: true, force: true });
	});

	it("replies to OSC 7501 probes immediately, streams program status across chunks, replays to late subscribers, and clears on exit", async () => {
		const notices: Array<{
			invocationId: string;
			previous: ProgramStatusFacet | null;
			current: ProgramStatusFacet | null;
		}> = [];
		const entries: ExternalInvocationEntry[] = [];
		const procs: FakeProcess[] = [];
		const directory = mkdtempSync(join(tmpdir(), "vetta-ext-osc7501-"));
		let clockNow = Date.parse("2026-09-24T06:00:00.000Z");
		let idSeq = 0;
		const service = createExternalInvocationService({
			processes: {
				async start() {
					const proc = new FakeProcess();
					procs.push(proc);
					return proc;
				},
			},
			entries: {
				append: (entry) => {
					entries.push(entry);
				},
				list: () => entries,
				forget: () => undefined,
			},
			artifactDirectory: (sessionId) => join(directory, sessionId),
			clock: { now: () => clockNow },
			ids: { next: () => `id-${++idSeq}` },
			outputFlushDebounceMs: 0,
			onProgramStatus: (notice) => {
				notices.push({
					invocationId: notice.invocationId,
					previous: notice.previous,
					current: notice.current,
				});
			},
		});

		try {
			const snapshots: Array<readonly ExternalInvocationProgramStatusSnapshot[]> = [];
			const sessionEvents: ExternalInvocationEvent[] = [];
			service.subscribeProgramStatuses((next) => snapshots.push(next));
			service.subscribe("s-7501", (event) => sessionEvents.push(event));

			const { invocationId } = await service.start({
				sessionId: "s-7501",
				cwd: directory,
				prompt: "fix failing tests",
				agentId: "claude-code",
			});
			const proc = procs[0];
			expect(proc).toBeDefined();

			// 探针到达后立即写回 OSC 7501 能力应答，不等待渲染端终端挂载。
			proc.emitData(`${PROGRAM_STATUS_OSC_PREFIX}?\x1b\\`);
			expect(proc.written).toEqual([PROGRAM_STATUS_QUERY_REPLY]);

			// 跨 chunk 上报 working(progress + msg) 和 blocked(permission + msg)。
			const workingMsg = Buffer.from("Running vitest", "utf8").toString("base64");
			const workingSeq = `${PROGRAM_STATUS_OSC_PREFIX}state=working:progress=45:app=claude-code:msg=${workingMsg}\x07`;
			clockNow += 1000;
			proc.emitData(workingSeq.slice(0, 12));
			proc.emitData(workingSeq.slice(12));

			const blockedMsg = Buffer.from("approve Write: src/app.ts", "utf8").toString("base64");
			clockNow += 1000;
			proc.emitData(`${PROGRAM_STATUS_OSC_PREFIX}state=blocked:kind=permission:msg=${blockedMsg}\x07`);

			// 晚挂载的订阅者（如切换会话回来打开面板）立刻收到当前实时状态回放。
			const lateEvents: ExternalInvocationEvent[] = [];
			service.subscribe("s-7501", (event) => lateEvents.push(event), { replayOutput: false });
			expect(lateEvents).toContainEqual({
				type: "program-status",
				sessionId: "s-7501",
				invocationId,
				agentId: "claude-code",
				facet: expect.objectContaining({
					state: "blocked",
					kind: "permission",
					message: "approve Write: src/app.ts",
				}),
			});

			// 进程退出时清理实时状态，防止残留等待态。
			proc.emitExit(0);
			await viWait();

			expect(snapshots.at(-1)).toEqual([]);
			expect(
				sessionEvents
					.filter(
						(event): event is Extract<ExternalInvocationEvent, { type: "program-status" }> =>
							event.type === "program-status",
					)
					.map((event) => ({
						state: event.facet?.state ?? null,
						kind: event.facet?.kind,
						progress: event.facet?.progress,
						message: event.facet?.message,
					})),
			).toEqual([
				{ state: "working", kind: undefined, progress: 45, message: "Running vitest" },
				{ state: "blocked", kind: "permission", progress: undefined, message: "approve Write: src/app.ts" },
				{ state: null, kind: undefined, progress: undefined, message: undefined },
			]);
			expect(notices.map((item) => item.current?.state ?? null)).toEqual(["working", "blocked", null]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("keeps delegated invocations in their own lane without affecting user resume, sessionAgents, or origins", async () => {
		const directory = mkdtempSync(join(tmpdir(), "vetta-ext-delegation-lane-"));
		const sessionsRoot = join(directory, "grok-sessions");
		const entries: ExternalInvocationEntry[] = [];
		const procs: FakeProcess[] = [];
		const startedArgs: Array<readonly string[]> = [];
		const startedNotices: Array<{ invocationId: string; hasDelegation: boolean }> = [];
		let idSeq = 0;

		const service = createExternalInvocationService({
			processes: {
				async start(options) {
					startedArgs.push(options.args);
					const proc = new FakeProcess();
					procs.push(proc);
					return proc;
				},
			},
			entries: {
				append: (entry) => {
					entries.push(entry);
				},
				list: () => entries,
				forget: () => {},
			},
			artifactDirectory: (sessionId) => join(directory, "artifacts", sessionId),
			clock: { now: () => Date.parse("2026-12-28T06:00:00.000Z") },
			ids: { next: () => `id-${++idSeq}` },
			sessionsDirectory: () => sessionsRoot,
			onStarted: (notice) => {
				startedNotices.push({ invocationId: notice.invocationId, hasDelegation: Boolean(notice.delegation) });
			},
		});

		try {
			const events: ExternalInvocationEvent[] = [];
			service.subscribe("session-1", (event) => events.push(event), { replayOutput: false });

			const delegated = await service.start({
				sessionId: "session-1",
				cwd: directory,
				prompt: "delegated task",
				agentId: "grok",
				delegation: { toolCallId: "call-1" },
			});
			writeGrokSummary(sessionsRoot, "grok-delegated-sess", directory, "2026-12-28T06:01:00.000Z");
			procs[0]?.emitExit(0);
			await viWait();

			expect(
				events.some(
					(event) =>
						event.invocationId === delegated.invocationId &&
						event.type === "completed" &&
						event.delegation?.toolCallId === "call-1",
				),
			).toBe(true);
			expect(service.origins()).toEqual([]);
			expect(service.sessionAgents()).toEqual([]);

			// 用户再发给同一个代理时，不得续接到委派开的外部会话上，也不会与运行中的委派互相复用。
			const userRun = await service.start({
				sessionId: "session-1",
				cwd: directory,
				prompt: "user task",
				agentId: "grok",
			});
			const secondDelegated = await service.start({
				sessionId: "session-1",
				cwd: directory,
				prompt: "delegated task 2",
				agentId: "grok",
				delegation: { toolCallId: "call-2" },
			});
			expect(userRun.invocationId).not.toBe(delegated.invocationId);
			expect(secondDelegated.invocationId).not.toBe(userRun.invocationId);
			expect(startedArgs[1]).not.toContain("grok-delegated-sess");
			expect(startedNotices).toEqual([
				{ invocationId: delegated.invocationId, hasDelegation: true },
				{ invocationId: userRun.invocationId, hasDelegation: false },
				{ invocationId: secondDelegated.invocationId, hasDelegation: true },
			]);
			expect(service.sessionAgents()).toEqual([
				{ sessionId: "session-1", agentId: "grok", externalSessionId: null },
			]);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	it("runs an isolated call in a working copy of its own, apart from the user's lane", async () => {
		const opened: Array<{ id: string; dir: string }> = [];
		const h = harness({
			openWorkingCopy: async (input) => {
				opened.push(input);
				const copy = { id: input.id, kind: "git-worktree", coordinatorDir: "/work/app" } as const;
				return {
					kind: "copy",
					copy: { ...copy, path: `/copies/${input.id}/app`, cwd: `/copies/${input.id}/app/web`, status: "open" },
				};
			},
		});
		const mine = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app/web",
			prompt: "fix it",
			agentId: "grok",
		});
		const isolated = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app/web",
			prompt: "try it in a copy",
			agentId: "grok",
			isolated: true,
		});

		expect(isolated.invocationId).not.toBe(mine.invocationId);
		expect(mine).toEqual({ invocationId: mine.invocationId });
		expect(isolated.workingCopy).toEqual({
			id: `external-${isolated.invocationId}`,
			cwd: `/copies/external-${isolated.invocationId}/app/web`,
		});
		expect(opened).toEqual([{ id: `external-${isolated.invocationId}`, dir: "/work/app/web" }]);
		expect(h.started.map((start) => start.cwd)).toEqual([
			"/work/app/web",
			`/copies/external-${isolated.invocationId}/app/web`,
		]);
		expect(h.entries.at(-1)?.data).toMatchObject({
			invocationId: isolated.invocationId,
			cwd: `/copies/external-${isolated.invocationId}/app/web`,
			workingCopyId: `external-${isolated.invocationId}`,
		});
		const mineAgain = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app/web",
			prompt: "more",
			agentId: "grok",
		});
		expect(mineAgain.invocationId).toBe(mine.invocationId);
		expect(
			h.events.map((event) => [
				event.type,
				event.invocationId,
				"workingCopyId" in event ? event.workingCopyId : null,
			]),
		).toEqual([
			["running", mine.invocationId, null],
			["running", isolated.invocationId, `external-${isolated.invocationId}`],
		]);
	});

	it("fails an isolated call with the reason when no working copy can be made, recording nothing", async () => {
		const h = harness({ openWorkingCopy: async () => ({ kind: "use-claims", reason: "unborn-repository" }) });

		await expect(
			h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "x", agentId: "grok", isolated: true }),
		).rejects.toThrow("external-working-copy-unavailable:unborn-repository");
		await expect(
			harness().service.start({
				sessionId: "session-1",
				cwd: "/work/app",
				prompt: "x",
				agentId: "grok",
				isolated: true,
			}),
		).rejects.toThrow("Working copies are not available");
		expect(h.entries).toEqual([]);
		expect(h.started).toEqual([]);
	});

	it("describes a call with its latest state, only to the session that made it", async () => {
		const h = harness();
		const started = await h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "fix the test",
			agentId: "grok",
		});
		expect(h.service.describe("session-1", started.invocationId)).toMatchObject({
			agentId: "grok",
			prompt: "fix the test",
			status: "running",
		});
		expect(h.service.describe("session-2", started.invocationId)).toBeNull();
		h.procs[0]?.emitExit(0);
		await viWait();
		expect(h.service.describe("session-1", started.invocationId)?.status).toBe("completed");
		expect(h.service.describe("session-2", started.invocationId)).toBeNull();
		expect(h.service.describe("session-1", "unknown")).toBeNull();
	});

	it("describes a stopped call as interrupted and a call that never started as failed", async () => {
		const stopped = harness();
		const first = await stopped.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "x",
			agentId: "grok",
		});
		stopped.service.stop(first.invocationId);
		expect(stopped.service.describe("session-1", first.invocationId)).toMatchObject({
			status: "interrupted",
			interruptReason: "user",
		});

		const failed = harness({ failStart: new Error("Executable not found: grok") });
		const second = await failed.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "x",
			agentId: "grok",
		});
		expect(failed.service.describe("session-1", second.invocationId)).toMatchObject({
			status: "failed",
			failureReason: "Executable not found: grok",
		});
	});

	it("still tells the user how the call ended when its entries cannot be written", async () => {
		const diskFull = new Error("ENOSPC");
		const h = harness({ failAppend: diskFull, failStart: new Error("Executable not found: grok") });
		await h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "x", agentId: "grok" });
		await viWait();
		expect(h.events.map((event) => event.type)).toEqual(["running", "failed"]);
		expect(h.writeFailures).toEqual([diskFull, diskFull]);
	});

	describe.each(["environment", "process"] as const)(
		"cancelled while the launch is waiting for its %s",
		(holdLaunchAt) => {
			async function launching() {
				const h = harness({ holdLaunchAt });
				const start = h.service.start({
					sessionId: "session-1",
					cwd: "/work/app",
					prompt: "slow",
					agentId: "grok",
				});
				await viWait();
				const invocationId = h.events[0]?.invocationId ?? "";
				expect(h.events.map((event) => event.type)).toEqual(["running"]);
				return {
					...h,
					invocationId,
					finishLaunch: async () => {
						h.releaseLaunch();
						await start;
						await viWait();
					},
				};
			}
			const alive = (procs: readonly FakeProcess[]) => procs.filter((proc) => !proc.killed);

			it("stops when the user stops it, and leaves no process behind", async () => {
				const h = await launching();
				h.service.stop(h.invocationId);
				expect(h.events.at(-1)).toMatchObject({ type: "interrupted", reason: "user" });
				await h.finishLaunch();
				expect(alive(h.procs)).toEqual([]);
				expect(h.events.map((event) => event.type)).toEqual(["running", "interrupted"]);
				expect(h.entries.map((entry) => entry.data.status)).toEqual(["running", "interrupted"]);
			});

			it("lets the same agent be started again after the stop", async () => {
				const h = await launching();
				h.service.stop(h.invocationId);
				await h.finishLaunch();
				const again = await h.service.start({
					sessionId: "session-1",
					cwd: "/work/app",
					prompt: "again",
					agentId: "grok",
				});
				expect(again.invocationId).not.toBe(h.invocationId);
				expect(alive(h.procs)).toHaveLength(1);
			});

			it("leaves no process or record behind when the session is deleted", async () => {
				const h = await launching();
				await h.service.deleteSession("session-1");
				await h.finishLaunch();
				expect(alive(h.procs)).toEqual([]);
				expect(h.entries).toEqual([]);
				expect(existsSync(join(h.directory, "session-1"))).toBe(false);
			});

			it("leaves no process behind on shutdown, and recovery marks the call interrupted by app exit", async () => {
				const h = await launching();
				h.service.shutdown();
				await h.finishLaunch();
				expect(alive(h.procs)).toEqual([]);
				await h.service.recover();
				expect(h.entries.at(-1)?.data).toMatchObject({ status: "interrupted", interruptReason: "app-exit" });
			});
		},
	);

	it("does not report a launch failure for a call the user already stopped", async () => {
		const h = harness({ holdLaunchAt: "process", failStart: new Error("spawn failed") });
		const start = h.service.start({ sessionId: "session-1", cwd: "/work/app", prompt: "x", agentId: "grok" });
		await viWait();
		h.service.stop(h.events[0]?.invocationId ?? "");
		h.releaseLaunch();
		await start;
		expect(h.events.map((event) => event.type)).toEqual(["running", "interrupted"]);
		expect(h.entries.at(-1)?.data.status).toBe("interrupted");
	});

	it("does not start an isolated call whose session is deleted while its working copy is being made", async () => {
		let finishCopy = (): void => {};
		const copyReady = new Promise<void>((resolve) => {
			finishCopy = resolve;
		});
		const h = harness({
			openWorkingCopy: async ({ id, dir }) => {
				await copyReady;
				return {
					kind: "copy",
					copy: {
						id,
						kind: "git-worktree",
						coordinatorDir: dir,
						path: `/copies/${id}`,
						cwd: `/copies/${id}`,
						status: "open",
					},
				};
			},
		});
		const start = h.service.start({
			sessionId: "session-1",
			cwd: "/work/app",
			prompt: "x",
			agentId: "grok",
			isolated: true,
		});
		const outcome = expect(start).rejects.toThrow("External invocation was cancelled before it started");
		await h.service.deleteSession("session-1");
		finishCopy();
		await outcome;
		expect(h.procs).toEqual([]);
		expect(h.entries).toEqual([]);
	});
});

async function viWait(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

function invocationEntry(
	sessionId: string,
	invocationId: string,
	externalSessionId: string | null,
	startedWith: string | null,
): ExternalInvocationEntry {
	return {
		sessionId,
		entryId: `${invocationId}-${externalSessionId ?? "start"}`,
		customType: "vetta.external_invocation",
		timestamp: "2026-09-24T06:00:00.000Z",
		data: {
			invocationId,
			agentId: "grok",
			prompt: "fix the test",
			cwd: "/work/app",
			status: externalSessionId && startedWith === null ? "completed" : "running",
			exitCode: externalSessionId && startedWith === null ? 0 : null,
			failureReason: null,
			interruptReason: null,
			discardedBytes: 0,
			outputPath: `/tmp/${invocationId}.pty`,
			startedAt: "2026-09-24T06:00:00.000Z",
			endedAt: externalSessionId && startedWith === null ? "2026-09-24T06:01:00.000Z" : null,
			externalSessionId: externalSessionId ?? startedWith,
			ordinal: 1,
		},
	};
}

function withAgent(entry: ExternalInvocationEntry, agentId: string): ExternalInvocationEntry {
	return { ...entry, data: { ...entry.data, agentId } };
}

function writeGrokSummary(root: string, id: string, cwd: string, lastActiveAt: string): void {
	const dir = join(root, "workspace", id);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "summary.json"),
		JSON.stringify({
			info: { id, cwd },
			chat_format_version: 1,
			git_root_dir: cwd,
			last_active_at: lastActiveAt,
			generated_title: id,
		}),
	);
}
