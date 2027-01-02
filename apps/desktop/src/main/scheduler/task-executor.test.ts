import type { RuntimeHost, RuntimeTurnPromptOutcome } from "@vetta/runtime-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledTask, TaskExecutionRecord } from "../../shared/automation.js";

const CONVERSATION_CWD = "C:/home/.vetta/conversation";
const PROJECT_CWD = "C:/workspace/project";

type PrecheckResult =
	| { kind: "passed" }
	| { kind: "skip"; exitCode: number; output: string }
	| { kind: "timeout"; timeoutSeconds: number; output: string }
	| { kind: "launch-failed"; error: string; output: string };

const mocks = vi.hoisted(() => ({
	createdSessions: [] as Array<{ input: unknown; kind: unknown; source: unknown }>,
	openedSessions: [] as Array<{ sessionPath: string; mode: unknown; source: unknown }>,
	existing: new Set<string>(),
	notified: [] as Array<{ task: ScheduledTask; record: TaskExecutionRecord; reply: string }>,
	events: [] as unknown[],
	precheckCalls: [] as Array<{ precheck: unknown; cwd: string }>,
	runPrecheckImpl: async (_precheck: unknown, _cwd: string): Promise<PrecheckResult> => ({ kind: "passed" }),
	attention: [] as Array<[string, string]>,
	projects: [] as Array<{ path: string }>,
	records: [] as TaskExecutionRecord[],
	updateTaskImpl: async (_id: string, update: (current: ScheduledTask) => ScheduledTask): Promise<ScheduledTask> =>
		update({
			id: "task-1",
			name: "Daily report",
			prompt: "Summarize today",
			schedule: { kind: "daily", hour: 9, minute: 0 },
			runTarget: { mode: "new-session", projectCwd: "C:/workspace/project" },
			enabled: true,
			createdAt: 1,
			updatedAt: 1,
			lastRunAt: null,
			lastRunStatus: null,
		}),
	lastRunUpdates: [] as Array<[string, string]>,
}));

vi.mock("node:fs", () => ({ existsSync: (path: string) => mocks.existing.has(path) }));
vi.mock("../app-monitor/app-monitor-service.js", () => ({
	recordAutomationRunStarted: () => {},
	stopMonitoringRuntimeSession: () => {},
}));
vi.mock("../conversations/desktop-conversation-service.js", () => ({
	getDesktopConversationService: () => ({
		createSession: async (input: unknown, kind: unknown, source: unknown) => {
			mocks.createdSessions.push({ input, kind, source });
			return session();
		},
		openSession: async (sessionPath: string, mode: unknown, source: unknown) => {
			mocks.openedSessions.push({ sessionPath, mode, source });
			return session("C:/sessions/bound.jsonl");
		},
	}),
}));
vi.mock("../conversations/session-paths.js", () => ({
	isConversationCwd: (cwd: string) => cwd === CONVERSATION_CWD,
}));
vi.mock("../i18n/index.js", () => ({ mainT: (key: string) => key }));
vi.mock("../ipc/fs.js", () => ({
	readDesktopConfig: async () => ({ projects: mocks.projects, archivedProjects: [], defaultExecutionMode: "sandbox" }),
}));
vi.mock("../ipc/scheduler.js", () => ({
	emitTaskEvent: (event: unknown) => {
		mocks.events.push(event);
	},
}));
vi.mock("../logger.js", () => ({ getAppLogger: () => ({ warn: () => {}, info: () => {}, error: () => {} }) }));
vi.mock("../models/model-settings-host.js", () => ({
	getDesktopModelSettingsService: () => ({ list: async () => ({ defaultModel: "default/model" }) }),
}));
vi.mock("../notifications/index.js", () => ({
	recordSessionAttention: (sessionPath: string, kind: string) => mocks.attention.push([sessionPath, kind]),
}));
vi.mock("../projects/project-path.js", () => ({ sameProjectPath: (a: string, b: string) => a === b }));
vi.mock("./automation-notifier.js", () => ({
	notifyAutomationFinished: async (taskItem: ScheduledTask, record: TaskExecutionRecord, reply: string) => {
		mocks.notified.push({ task: taskItem, record, reply });
		return undefined;
	},
}));
vi.mock("./precheck-runner.js", () => ({
	runAutomationPrecheck: async (precheck: unknown, cwd: string) => {
		mocks.precheckCalls.push({ precheck, cwd });
		return mocks.runPrecheckImpl(precheck, cwd);
	},
}));
vi.mock("./task-storage.js", () => ({
	generateId: () => `record-${mocks.records.length + 1}`,
	updateTask: (id: string, update: (current: ScheduledTask) => ScheduledTask) => mocks.updateTaskImpl(id, update),
	updateTaskLastRun: async (taskId: string, status: string) => {
		mocks.lastRunUpdates.push([taskId, status]);
	},
	writeRecord: async (record: TaskExecutionRecord) => {
		mocks.records.push(record);
	},
}));

import { executeTask, isTaskRunning, shutdownSchedulerTaskExecutor } from "./task-executor.js";

interface FakeRuntimeOptions {
	readonly outcome?: RuntimeTurnPromptOutcome;
	readonly prompt?: (controls: { onAbort: (handler: () => void) => void }) => Promise<RuntimeTurnPromptOutcome>;
	readonly executionMode?: "sandbox" | "full-access";
	readonly permissionMode?: "default" | "plan";
}

function fakeRuntime(options: FakeRuntimeOptions = {}) {
	const calls: string[] = [];
	const prompts: Array<{ sessionId: string; request: unknown }> = [];
	const renames: Array<{ sessionId: string; title: string }> = [];
	const aborts: string[] = [];
	const disposed: string[] = [];
	let executionMode = options.executionMode ?? "full-access";
	let permissionMode = options.permissionMode;
	let abortHandler: (() => void) | undefined;
	let notifyPromptStarted: (() => void) | undefined;
	const promptStarted = new Promise<void>((resolve) => {
		notifyPromptStarted = resolve;
	});

	const runtime = {
		prompt: async (sessionId: string, request: unknown) => {
			prompts.push({ sessionId, request });
			calls.push(`prompt:${executionMode}:${permissionMode ?? "none"}`);
			notifyPromptStarted?.();
			return options.prompt
				? await options.prompt({
						onAbort: (handler) => {
							abortHandler = handler;
						},
					})
				: (options.outcome ?? { status: "completed", turnId: "t1" });
		},
		abort: async (sessionId: string) => {
			aborts.push(sessionId);
			abortHandler?.();
		},
		renameSessionById: async (sessionId: string, title: string) => {
			renames.push({ sessionId, title });
		},
		getState: () => ({ isStreaming: false, executionMode }),
		disposeSession: async (sessionId: string) => {
			disposed.push(sessionId);
		},
		setExecutionMode: async (_id: string, mode: "sandbox" | "full-access") => {
			executionMode = mode;
		},
		invokeSessionExtensionSync: (
			_id: string,
			token: { endpoint?: string },
			input?: { permissionMode: "default" | "plan" },
		) => {
			if (permissionMode === undefined) throw new Error("plan mode unavailable");
			if (input) permissionMode = input.permissionMode;
			void token;
			return { permissionMode };
		},
		getMessages: () => [
			{ role: "user", content: "run" },
			{ role: "assistant", content: [{ type: "text", text: "all done" }] },
		],
		subscribe: () => () => {},
		getSessionPath: () => undefined,
		disposed,
	};
	return {
		runtime: runtime as unknown as RuntimeHost & typeof runtime & { disposed: string[] },
		calls,
		prompts,
		renames,
		aborts,
		disposed,
		promptStarted,
		state: () => ({ executionMode, permissionMode }),
	};
}

function task(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
	return {
		id: "task-1",
		name: "Daily report",
		prompt: "Summarize today",
		schedule: { kind: "daily", hour: 9, minute: 0 },
		runTarget: { mode: "new-session", projectCwd: PROJECT_CWD },
		enabled: true,
		createdAt: 1,
		updatedAt: 1,
		lastRunAt: null,
		lastRunStatus: null,
		...overrides,
	};
}

function session(sessionPath = "C:/sessions/new.jsonl") {
	return { sessionId: "session-1", sessionPath, cwd: PROJECT_CWD, listCwd: PROJECT_CWD, source: "automation" };
}

describe("automation task executor", () => {
	beforeEach(() => {
		mocks.createdSessions.length = 0;
		mocks.openedSessions.length = 0;
		mocks.records.length = 0;
		mocks.notified.length = 0;
		mocks.events.length = 0;
		mocks.precheckCalls.length = 0;
		mocks.lastRunUpdates.length = 0;
		mocks.attention.length = 0;
		mocks.existing.clear();
		mocks.projects = [{ path: PROJECT_CWD }];
		mocks.runPrecheckImpl = async () => ({ kind: "passed" });
		mocks.updateTaskImpl = async (_id, update) => update(task());
	});

	it("runs a new-session automation in the chosen project as an unattended work turn", async () => {
		const { runtime, prompts } = fakeRuntime();
		await executeTask(task(), runtime, { trigger: "schedule" });

		expect(mocks.createdSessions).toEqual([
			{
				input: { cwd: PROJECT_CWD, executionMode: "full-access", agentMode: "work", scenario: "automation" },
				kind: "other",
				source: "automation",
			},
		]);
		expect(prompts).toEqual([
			{
				sessionId: "session-1",
				request: {
					text: "Summarize today",
					modelKey: "default/model",
					metadata: { unattended: true, automationTaskId: "task-1" },
				},
			},
		]);
		expect(mocks.events).toContainEqual(
			expect.objectContaining({ type: "task.started", listCwd: PROJECT_CWD, mode: "new-session" }),
		);
		expect(mocks.records.at(-1)).toMatchObject({
			status: "success",
			sessionPath: "C:/sessions/new.jsonl",
			responsePreview: "all done",
			mode: "new-session",
		});
		expect(mocks.notified).toEqual([
			expect.objectContaining({
				record: expect.objectContaining({ status: "success" }),
				reply: "all done",
			}),
		]);
		expect(mocks.lastRunUpdates).toEqual([["task-1", "success"]]);
		expect(mocks.attention).toEqual([]);
		expect(isTaskRunning("task-1")).toBe(false);
		expect(runtime.disposed).toEqual(["session-1"]);
	});

	it("does not release a session currently owned by the interactive UI", async () => {
		const { markInteractiveSessionOwned, forgetInteractiveSessionOwned } = await import(
			"../conversations/session-activity.js"
		);
		markInteractiveSessionOwned("session-1");
		try {
			const { runtime } = fakeRuntime();
			await executeTask(task(), runtime, { trigger: "schedule" });
			expect(runtime.disposed).toEqual([]);
		} finally {
			forgetInteractiveSessionOwned("session-1");
		}
	});

	it("records a failed turn as failed instead of success", async () => {
		const { runtime } = fakeRuntime({
			outcome: { status: "failed", turnId: "t1", error: { message: "provider down" } } as RuntimeTurnPromptOutcome,
		});
		await executeTask(task(), runtime, { trigger: "schedule" });

		expect(mocks.records.at(-1)).toMatchObject({ status: "failed", error: "provider down" });
		expect(mocks.lastRunUpdates).toEqual([["task-1", "failed"]]);
		expect(mocks.attention).toEqual([["C:/sessions/new.jsonl", "unread-result"]]);
	});

	it("passes the explicit model and reasoning", async () => {
		const { runtime, prompts } = fakeRuntime();
		await executeTask(
			task({ prompt: "check the diff", model: { key: "anthropic/opus", reasoning: "high" } }),
			runtime,
			{ trigger: "manual" },
		);

		expect(prompts).toEqual([
			{
				sessionId: "session-1",
				request: expect.objectContaining({
					text: "check the diff",
					modelKey: "anthropic/opus",
					reasoning: "high",
				}),
			},
		]);
	});

	it("lifts an inline skill token into promptRef so user-selected skills actually run", async () => {
		const { runtime, prompts } = fakeRuntime();
		await executeTask(task({ prompt: "@skill:improve-codebase-architecture scan the module" }), runtime, {
			trigger: "manual",
		});

		expect(prompts).toEqual([
			{
				sessionId: "session-1",
				request: expect.objectContaining({
					text: "scan the module",
					promptRef: { kind: "skill", name: "improve-codebase-architecture" },
				}),
			},
		]);
	});

	it("skips a scheduled trigger while the previous run is still going", async () => {
		let finish: (outcome: RuntimeTurnPromptOutcome) => void = () => {};
		const { runtime, prompts, promptStarted } = fakeRuntime({
			prompt: () =>
				new Promise<RuntimeTurnPromptOutcome>((resolve) => {
					finish = resolve;
				}),
		});
		const first = executeTask(task(), runtime, { trigger: "schedule" });
		await promptStarted;

		await executeTask(task(), runtime, { trigger: "schedule" });
		await expect(executeTask(task(), runtime, { trigger: "manual" })).rejects.toThrow("already running");
		finish({ status: "completed", turnId: "t1" });
		await first;

		expect(mocks.records.filter((record) => record.status === "skipped")).toEqual([
			expect.objectContaining({ reason: "previous-running", completedAt: expect.any(Number) }),
		]);
		expect(prompts).toHaveLength(1);
	});

	it("passes precheck and then runs the task normally", async () => {
		const { runtime } = fakeRuntime();
		await executeTask(task({ precheck: { command: "check" } }), runtime, { trigger: "schedule" });

		expect(mocks.precheckCalls).toEqual([{ precheck: { command: "check" }, cwd: PROJECT_CWD }]);
		expect(mocks.records.at(-1)).toMatchObject({
			status: "success",
			responsePreview: "all done",
			sessionPath: "C:/sessions/new.jsonl",
		});
		expect(mocks.lastRunUpdates).toEqual([["task-1", "success"]]);
	});

	it("skips without creating or opening a session when the precheck exits non-zero", async () => {
		mocks.existing.add("C:/sessions/bound.jsonl");
		mocks.runPrecheckImpl = async () => ({ kind: "skip", exitCode: 1, output: "no open issues" });
		const { runtime } = fakeRuntime();
		const changed: ScheduledTask[] = [];
		await executeTask(
			task({
				precheck: { command: "check", timeoutSeconds: 10 },
				runTarget: { mode: "same-session", projectCwd: PROJECT_CWD, sessionPath: "C:/sessions/bound.jsonl" },
			}),
			runtime,
			{ trigger: "manual", onTaskChanged: (updated) => changed.push(updated) },
		);

		expect(mocks.precheckCalls).toEqual([{ precheck: { command: "check", timeoutSeconds: 10 }, cwd: PROJECT_CWD }]);
		expect(mocks.records).toEqual([
			expect.objectContaining({
				status: "skipped",
				reason: "precheck-failed",
				precheckOutput: "no open issues",
				mode: "same-session",
			}),
		]);
		expect(mocks.records[0]).not.toHaveProperty("sessionId");
		expect(mocks.records[0]).not.toHaveProperty("sessionPath");
		expect(mocks.notified).toEqual([]);
		expect(changed).toEqual([]);
		expect(mocks.lastRunUpdates).toEqual([["task-1", "skipped"]]);
		expect(mocks.events).toContainEqual({ type: "record.updated", taskId: "task-1" });
		expect(mocks.events).toContainEqual({ type: "tasks.changed" });
		expect(isTaskRunning("task-1")).toBe(false);
	});

	it("disables a scheduled once task after its precheck skips", async () => {
		mocks.runPrecheckImpl = async () => ({ kind: "skip", exitCode: 1, output: "" });
		let current = task({
			schedule: { kind: "once", at: Date.now() + 60_000 },
			precheck: { command: "check" },
		});
		mocks.updateTaskImpl = async (_id, update) => {
			current = update(current);
			return current;
		};
		const { runtime } = fakeRuntime();
		const changed: ScheduledTask[] = [];
		await executeTask(current, runtime, {
			trigger: "schedule",
			onTaskChanged: (updated) => changed.push(updated),
		});

		expect(current.enabled).toBe(false);
		expect(changed).toEqual([expect.objectContaining({ enabled: false })]);
		expect(mocks.records.at(-1)).toMatchObject({ status: "skipped", reason: "precheck-failed" });
		expect(mocks.records.at(-1)).not.toHaveProperty("precheckOutput");
		expect(mocks.lastRunUpdates).toEqual([["task-1", "skipped"]]);
	});

	it.each([
		[
			{ kind: "timeout" as const, timeoutSeconds: 30, output: "partial output" },
			"automation:precheck.timeout",
			"partial output",
		],
		[
			{ kind: "launch-failed" as const, error: "spawn ENOENT", output: "" },
			"automation:precheck.launchFailed",
			undefined,
		],
	])("records a failed precheck as failed without starting the task (%#)", async (result, error, output) => {
		mocks.runPrecheckImpl = async () => result;
		const { runtime } = fakeRuntime();
		await executeTask(task({ precheck: { command: "check" } }), runtime, { trigger: "schedule" });

		expect(mocks.records.at(-1)).toMatchObject({
			status: "failed",
			error,
			...(output ? { precheckOutput: output } : {}),
		});
		expect(mocks.records.at(-1)).not.toHaveProperty("sessionId");
		expect(mocks.lastRunUpdates).toEqual([["task-1", "failed"]]);
		expect(mocks.precheckCalls).toHaveLength(1);
	});

	it("counts a trigger during the precheck as skipped while marking a manual run as already running", async () => {
		let startPrecheck!: () => void;
		let finishPrecheck!: (result: { kind: "passed" }) => void;
		const started = new Promise<void>((resolve) => {
			startPrecheck = resolve;
		});
		mocks.runPrecheckImpl = () =>
			new Promise((resolve) => {
				finishPrecheck = resolve;
				startPrecheck();
			});
		const { runtime } = fakeRuntime();
		const first = executeTask(task({ precheck: { command: "check" } }), runtime, { trigger: "schedule" });
		await started;

		await executeTask(task({ precheck: { command: "check" } }), runtime, { trigger: "schedule" });
		await expect(
			executeTask(task({ precheck: { command: "check" } }), runtime, { trigger: "manual" }),
		).rejects.toThrow("already running");

		finishPrecheck({ kind: "passed" });
		await first;

		expect(mocks.records.filter((record) => record.status === "skipped")).toEqual([
			expect.objectContaining({ reason: "previous-running" }),
		]);
		expect(mocks.records.at(-1)).toMatchObject({ status: "success" });
		expect(mocks.lastRunUpdates).toEqual([["task-1", "success"]]);
	});

	it("suspends instead of silently replacing a deleted bound session", async () => {
		const { runtime } = fakeRuntime();
		const changed: ScheduledTask[] = [];
		await executeTask(
			task({ runTarget: { mode: "same-session", projectCwd: PROJECT_CWD, sessionPath: "C:/sessions/gone.jsonl" } }),
			runtime,
			{ trigger: "schedule", onTaskChanged: (updated) => changed.push(updated) },
		);

		expect(mocks.createdSessions).toEqual([]);
		expect(mocks.openedSessions).toEqual([]);
		expect(changed).toEqual([expect.objectContaining({ enabled: false, suspendedReason: "session-deleted" })]);
		expect(mocks.records.at(-1)).toMatchObject({ status: "failed", error: "automation:suspended.session-deleted" });
	});

	it("suspends when the target project left the sidebar", async () => {
		mocks.projects = [];
		const { runtime, prompts } = fakeRuntime();
		const changed: ScheduledTask[] = [];
		await executeTask(task(), runtime, { trigger: "schedule", onTaskChanged: (updated) => changed.push(updated) });

		expect(changed).toEqual([expect.objectContaining({ suspendedReason: "project-removed" })]);
		expect(prompts).toEqual([]);
	});

	it("creates the same-session conversation once and binds it after it lands on disk", async () => {
		mocks.existing.add("C:/sessions/new.jsonl");
		const { runtime, renames } = fakeRuntime();
		const changed: ScheduledTask[] = [];
		const sameSessionTask = task({
			runTarget: { mode: "same-session", projectCwd: CONVERSATION_CWD, sessionPath: null },
		});
		mocks.updateTaskImpl = async (_id, update) => update(sameSessionTask);
		await executeTask(sameSessionTask, runtime, {
			trigger: "schedule",
			onTaskChanged: (updated) => changed.push(updated),
		});

		expect(mocks.createdSessions).toEqual([
			{
				input: { cwd: CONVERSATION_CWD, executionMode: "full-access", agentMode: "work" },
				kind: "conversation",
				source: "automation",
			},
		]);
		expect(renames).toEqual([{ sessionId: "session-1", title: "Daily report" }]);
		expect(changed).toEqual([
			expect.objectContaining({ runTarget: expect.objectContaining({ sessionPath: "C:/sessions/new.jsonl" }) }),
		]);
	});

	it("runs a bound session turn in full access outside plan mode and restores the session afterwards", async () => {
		mocks.existing.add("C:/sessions/bound.jsonl");
		const { runtime, calls, renames, state } = fakeRuntime({ executionMode: "sandbox", permissionMode: "plan" });
		await executeTask(
			task({ runTarget: { mode: "same-session", projectCwd: PROJECT_CWD, sessionPath: "C:/sessions/bound.jsonl" } }),
			runtime,
			{ trigger: "schedule" },
		);

		expect(mocks.openedSessions).toEqual([
			{ sessionPath: "C:/sessions/bound.jsonl", mode: "sandbox", source: "automation" },
		]);
		expect(renames).toEqual([]);
		expect(calls).toEqual(["prompt:full-access:default"]);
		expect(state()).toEqual({ executionMode: "sandbox", permissionMode: "plan" });
	});

	it("aborts active work and rejects work after shutdown", async () => {
		const { runtime, aborts, promptStarted } = fakeRuntime({
			prompt: ({ onAbort }) =>
				new Promise<RuntimeTurnPromptOutcome>((resolve) => {
					onAbort(() => resolve({ status: "cancelled" }));
				}),
		});
		const execution = executeTask(task(), runtime, { trigger: "schedule" });
		await promptStarted;

		await Promise.all([shutdownSchedulerTaskExecutor(), shutdownSchedulerTaskExecutor(), execution]);

		expect(aborts).toEqual(["session-1"]);
		expect(mocks.records.at(-1)).toMatchObject({ status: "aborted" });
		await expect(executeTask(task(), runtime, { trigger: "schedule" })).rejects.toThrow(
			"Scheduler task executor is shutting down",
		);
	});
});
