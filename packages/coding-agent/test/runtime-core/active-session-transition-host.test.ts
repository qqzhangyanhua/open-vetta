import { randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	PromptRequest,
	RuntimeActiveSession,
	RuntimeSessionCatalog,
	RuntimeSessionExecutionObservation,
	SessionEvent,
} from "@vetta/runtime-core";
import { createConversationSeedDraft } from "@vetta/runtime-node/conversation";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	CodingAgentActiveSessionHost,
	type CodingAgentPreparedSessionBinding,
	type CodingAgentSessionTransitionRuntimePort,
} from "../../src/composition/session-host/active-session-transition-host.js";
import { createCodingAgentSessionSetupSeedInitializer } from "../../src/sessions/setup/session-setup-seed-initializer.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
	for (const directory of temporaryDirectories.splice(0).reverse()) {
		await rm(directory, { force: true, recursive: true });
	}
});

describe("CodingAgentActiveSessionHost", () => {
	it("switches the active session atomically and keeps external event subscriptions stable", async () => {
		const fixture = await createFixture();
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);
		const events: string[] = [];
		fixture.host.subscribe((event) => events.push(event.eventId));

		fixture.initial.emit(sessionEvent("old-event", "initial"));
		await expect(fixture.host.switchSession(fixture.sessionPath("next"))).resolves.toEqual({ cancelled: false });
		fixture.initial.emit(sessionEvent("stale-event", "initial"));
		next.emit(sessionEvent("next-event", "next"));

		expect(fixture.host.readSession()).toBe(next.session);
		expect(events).toEqual(["old-event", "next-event"]);
		expect(fixture.initial.disposeCount).toBe(1);
		expect(fixture.hookEnds).toEqual([["initial", "switch_session"]]);
		expect(fixture.hookStarts).toEqual([["next", "resume"]]);
		expect(fixture.hookDiscards).toEqual([]);
		expect(fixture.lifecycleOrder).toEqual([
			"before:resume",
			"prepare:next",
			"commit:next",
			"after:resume",
			"finalize:next",
		]);
	});

	it("rebinds complete execution observations when the active session changes", async () => {
		const fixture = await createFixture();
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);
		const observations: string[] = [];
		fixture.host.subscribeExecutionObservations((observation) => {
			observations.push(observation.turnId);
		});

		await fixture.initial.emitObservation(executionObservation("old-turn"));
		await fixture.host.switchSession(fixture.sessionPath("next"));
		await fixture.initial.emitObservation(executionObservation("stale-turn"));
		await next.emitObservation(executionObservation("next-turn"));

		expect(observations).toEqual(["old-turn", "next-turn"]);
	});

	it("isolates throwing execution observers before and after a switch", async () => {
		const fixture = await createFixture();
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);
		const warnings: unknown[][] = [];
		const warning = vi.spyOn(console, "warn").mockImplementation((...args) => {
			warnings.push(args);
		});
		const observations: string[] = [];
		fixture.host.subscribeExecutionObservations(() => {
			throw new Error("observation failed");
		});
		fixture.host.subscribeExecutionObservations((observation) => {
			observations.push(observation.turnId);
		});

		try {
			await fixture.initial.emitObservation(executionObservation("old-turn"));
			await fixture.host.switchSession(fixture.sessionPath("next"));
			await next.emitObservation(executionObservation("next-turn"));

			expect(observations).toEqual(["old-turn", "next-turn"]);
			expect(warnings).toHaveLength(2);
		} finally {
			warning.mockRestore();
		}
	});

	it("isolates throwing external observers before and after a switch", async () => {
		const fixture = await createFixture();
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);
		const warnings: unknown[][] = [];
		const warning = vi.spyOn(console, "warn").mockImplementation((...args) => {
			warnings.push(args);
		});
		const events: string[] = [];
		fixture.host.subscribe(() => {
			throw new Error("observer failed");
		});
		fixture.host.subscribe((event) => events.push(event.eventId));

		try {
			fixture.initial.emit(sessionEvent("old-event", "initial"));
			await fixture.host.switchSession(fixture.sessionPath("next"));
			next.emit(sessionEvent("next-event", "next"));

			expect(events).toEqual(["old-event", "next-event"]);
			expect(warnings).toHaveLength(2);
		} finally {
			warning.mockRestore();
		}
	});

	it("rolls back the active session and prepared binding when after-transition fails", async () => {
		const fixture = await createFixture({ failAfter: true });
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);

		await expect(fixture.host.switchSession(fixture.sessionPath("next"))).rejects.toThrow("after failed");

		expect(fixture.host.readSession()).toBe(fixture.initial.session);
		expect(next.disposeCount).toBe(1);
		expect(fixture.initial.disposeCount).toBe(0);
		expect(fixture.hookEnds).toEqual([["initial", "switch_session"]]);
		expect(fixture.hookStarts).toEqual([
			["next", "resume"],
			["initial", "resume"],
		]);
		expect(fixture.hookDiscards).toEqual(["next"]);
		expect(fixture.lifecycleOrder).toEqual([
			"before:resume",
			"prepare:next",
			"commit:next",
			"after:resume",
			"rollback:next",
		]);
	});

	it("shuts down source background commands before failed target acquisition", async () => {
		const fixture = await createFixture();
		fixture.queueResumeFailure(new Error("target session is locked"));

		await expect(fixture.host.switchSession(fixture.sessionPath("next"))).rejects.toThrow("target session is locked");

		expect(fixture.quiescedSessions).toEqual(["initial"]);
		expect(fixture.host.readSession()).toBe(fixture.initial.session);
		expect(fixture.initial.disposeCount).toBe(0);
		expect(fixture.hookEnds).toEqual([["initial", "switch_session"]]);
		expect(fixture.hookStarts).toEqual([["initial", "resume"]]);
		expect(fixture.hookDiscards).toEqual([]);
	});

	it("reports every post-commit cleanup failure while keeping the target usable", async () => {
		const fixture = await createFixture({ failFinalize: true });
		const next = createSession("next", fixture.sessionPath("next"));
		const later = createSession("later", fixture.sessionPath("later"));
		fixture.queueResume(next.session);
		fixture.queueResume(later.session);
		fixture.initial.failNextDispose(new Error("previous dispose failed"));

		await expect(fixture.host.switchSession(fixture.sessionPath("next"))).resolves.toEqual({ cancelled: false });

		expect(fixture.host.readSession()).toBe(next.session);
		expect(fixture.initial.disposeCount).toBe(1);
		expect(next.disposeCount).toBe(0);
		expect(fixture.cleanupErrors).toHaveLength(1);
		expect(fixture.cleanupErrors[0]?.errors).toEqual([
			expect.objectContaining({ message: "finalize failed" }),
			expect.objectContaining({ message: "previous dispose failed" }),
		]);
		await expect(
			fixture.host.startActiveSessionOperation((session) => session.prompt({ text: "target prompt" })),
		).resolves.toEqual({ kind: "started" });
		expect(next.prompts).toEqual([{ text: "target prompt" }]);
		await expect(fixture.host.switchSession(fixture.sessionPath("later"))).resolves.toEqual({ cancelled: false });
		expect(fixture.host.readSession()).toBe(later.session);
		expect(fixture.hookStarts).not.toContainEqual(["initial", "resume"]);
		expect(fixture.lifecycleOrder).toEqual([
			"before:resume",
			"prepare:next",
			"commit:next",
			"after:resume",
			"finalize:next",
			"before:resume",
			"prepare:later",
			"commit:later",
			"after:resume",
			"finalize:later",
		]);
	});

	it("isolates cleanup diagnostic failures after the target commits", async () => {
		const fixture = await createFixture({ failFinalize: true, failCleanupReporter: true });
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);
		const warnings: unknown[][] = [];
		const warning = vi.spyOn(console, "warn").mockImplementation((...args) => {
			warnings.push(args);
		});

		try {
			await expect(fixture.host.switchSession(fixture.sessionPath("next"))).resolves.toEqual({ cancelled: false });
			expect(fixture.host.readSession()).toBe(next.session);
			expect(warnings).toEqual([
				[
					"[CodingAgentActiveSessionHost] Failed to report committed session transition cleanup",
					expect.any(AggregateError),
				],
			]);
		} finally {
			warning.mockRestore();
		}
	});

	it("retries only failed retired-session cleanup during final host disposal", async () => {
		const fixture = await createFixture({ failFinalize: true });
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);
		fixture.initial.failNextDispose(new Error("previous dispose failed"));

		await fixture.host.switchSession(fixture.sessionPath("next"));
		await expect(fixture.host.dispose()).resolves.toBeUndefined();
		await expect(fixture.host.dispose()).resolves.toBeUndefined();

		expect(fixture.initial.disposeCount).toBe(2);
		expect(next.disposeCount).toBe(1);
		expect(fixture.lifecycleOrder.filter((entry) => entry === "finalize:next")).toHaveLength(2);
	});

	it("stops forwarding events and observations before disposing the active session", async () => {
		const fixture = await createFixture();
		const events: string[] = [];
		const observations: string[] = [];
		fixture.host.subscribe((event) => events.push(event.eventId));
		fixture.host.subscribeExecutionObservations((observation) => {
			observations.push(observation.turnId);
		});

		await fixture.host.dispose();
		fixture.initial.emit(sessionEvent("after-dispose", "initial"));
		await fixture.initial.emitObservation(executionObservation("after-dispose"));

		expect(events).toEqual([]);
		expect(observations).toEqual([]);
		expect(fixture.initial.disposeCount).toBe(1);
	});

	it("publishes Extension setup as a native V2 seed before activation", async () => {
		const fixture = await createFixture();
		const next = createSession("created", fixture.sessionPath("created"));
		fixture.queueResume(next.session);
		let setupSessionFile: string | undefined;

		await expect(
			fixture.host.newSession({
				parentSession: fixture.initial.path,
				seedInitializer: createCodingAgentSessionSetupSeedInitializer(
					async (sessionManager) => {
						setupSessionFile = sessionManager.getSessionFile();
						expect(sessionManager.getSessionId()).toBe("created");
						sessionManager.appendMessage({
							role: "user",
							content: [{ type: "text", text: "setup context" }],
							timestamp: 10,
						});
					},
					{ createEntryId: randomUUID, now: Date.now, createSeedDraft: createConversationSeedDraft },
				),
			}),
		).resolves.toEqual({ cancelled: false });

		expect(setupSessionFile).toBeDefined();
		expect(fixture.resumedRequests).toEqual([
			expect.objectContaining({ sessionId: "created", parentSessionPath: fixture.initial.path }),
		]);
		expect(setupSessionFile).toBe(fixture.sessionPath("created"));
		const seeded = await readFile(fixture.sessionPath("created"), "utf8");
		expect(seeded).toContain('"recordType":"conversation.seed"');
		expect(seeded).not.toContain('"recordType":"conversation.import.seed"');
		expect(seeded).toContain("setup context");
	});

	it("uses host path ports for seed defaults and failed-target cleanup", async () => {
		const fixture = await createFixture({ omitSessionCwd: true });
		let seedCwd: string | undefined;
		await expect(
			fixture.host.newSession({
				seedInitializer: {
					initializeSeed: async (target) => {
						seedCwd = target.cwd;
						await fixture.writeConversationPlaceholder("created");
						throw new Error("seed failed");
					},
				},
			}),
		).rejects.toThrow("seed failed");

		expect(seedCwd).toBe(fixture.defaultCwd);
		await expect(access(fixture.sessionPath("created"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("removes a created fork and restores the source session when rebinding fails", async () => {
		const fixture = await createFixture({ failPrepare: true });
		const fork = createSession("forked", fixture.sessionPath("forked"));
		await fixture.writeConversationPlaceholder("forked");
		fixture.initial.queueForkResult({ path: fork.path, text: "fork prompt" });
		fixture.queueResume(fork.session);

		await expect(fixture.host.fork("entry-1")).rejects.toThrow("prepare failed");

		expect(fork.navigatedEntryIds).toEqual(["entry-1"]);
		expect(fixture.host.readSession()).toBe(fixture.initial.session);
		expect(fork.disposeCount).toBe(1);
		expect(fixture.hookEnds).toEqual([["initial", "fork_session"]]);
		expect(fixture.hookStarts).toEqual([
			["forked", "clear"],
			["initial", "resume"],
		]);
		expect(fixture.hookDiscards).toEqual(["forked"]);
		await expect(access(fork.path)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("moves a default fork before the selected user turn without preserving source execution context", async () => {
		const fixture = await createFixture();
		const fork = createSession("forked", fixture.sessionPath("forked"));
		await fixture.writeConversationPlaceholder("forked");
		fixture.initial.queueForkResult({ path: fork.path, text: "fork prompt" });
		fixture.queueResume(fork.session);

		await expect(fixture.host.fork("entry-1")).resolves.toEqual({ text: "fork prompt", cancelled: false });

		expect(fork.navigatedEntryIds).toEqual(["entry-1"]);
		expect(fixture.preservedContexts).toEqual([]);
		expect(fixture.host.readSession()).toBe(fork.session);
	});

	it("preserves the source execution context when session_before_fork requests it", async () => {
		const fixture = await createFixture({ skipConversationRestore: true });
		const fork = createSession("forked", fixture.sessionPath("forked"));
		await fixture.writeConversationPlaceholder("forked");
		fixture.initial.queueForkResult({ path: fork.path, text: "fork prompt" });
		fixture.queueResume(fork.session);

		await expect(fixture.host.fork("entry-1")).resolves.toEqual({ text: "fork prompt", cancelled: false });

		expect(fork.navigatedEntryIds).toEqual(["entry-1"]);
		expect(fixture.preservedContexts).toEqual([{ sourceSessionId: "initial", targetSessionId: "forked" }]);
		expect(fixture.hookEnds).toEqual([["initial", "fork_session"]]);
		expect(fixture.hookStarts).toEqual([["forked", "clear"]]);
		expect(fixture.hookDiscards).toEqual([]);
		expect(fixture.lifecycleOrder).toEqual([
			"before:fork",
			"preserve:initial:forked",
			"prepare:forked",
			"commit:forked",
			"after:fork",
			"finalize:forked",
		]);
	});

	it("runs session_before_switch before abort and leaves an active turn untouched when cancelled", async () => {
		const fixture = await createFixture({ cancelBefore: true });
		fixture.initial.setStreaming(true);

		await expect(fixture.host.newSession()).resolves.toEqual({ cancelled: true });

		expect(fixture.initial.abortReasons).toEqual([]);
		expect(fixture.host.readSession()).toBe(fixture.initial.session);
		expect(fixture.hookEnds).toEqual([]);
		expect(fixture.hookStarts).toEqual([]);
		expect(fixture.lifecycleOrder).toEqual(["before:new"]);
	});

	it("interrupts an approved session switch without forwarding the old terminal event", async () => {
		const fixture = await createFixture();
		const next = createSession("next", fixture.sessionPath("next"));
		fixture.queueResume(next.session);
		fixture.initial.setStreaming(true);
		const events: SessionEvent[] = [];
		fixture.host.subscribe((event) => events.push(event));

		await expect(fixture.host.switchSession(next.path)).resolves.toEqual({ cancelled: false });

		expect(fixture.initial.abortReasons).toEqual(["switch_session"]);
		expect(events).toEqual([]);
		expect(fixture.lifecycleOrder[0]).toBe("before:resume");
		expect(fixture.host.readSession()).toBe(next.session);
	});

	it("does not miss a terminal event emitted while installing the idle subscription", async () => {
		const fixture = await createFixture();
		fixture.initial.setStreaming(true);
		fixture.initial.finishDuringNextSubscribe();

		await expect(fixture.host.waitForIdle()).resolves.toBeUndefined();
	});

	it("keeps fork idle-gated while allowing an admitted operation to start before a queued transition", async () => {
		const fixture = await createFixture();
		const fork = createSession("forked", fixture.sessionPath("forked"));
		await fixture.writeConversationPlaceholder("forked");
		fixture.initial.queueForkResult({ path: fork.path, text: "fork prompt" });
		fixture.queueResume(fork.session);
		fixture.initial.setStreaming(true);
		const operatedSessions: RuntimeActiveSession[] = [];
		const operation = async (session: RuntimeActiveSession) => {
			operatedSessions.push(session);
			return "started";
		};

		await expect(fixture.host.startActiveSessionOperation(operation)).resolves.toBe("started");
		const pendingFork = fixture.host.fork("entry-1");
		await Promise.resolve();
		expect(fixture.initial.forkRequests).toEqual([]);

		fixture.initial.setStreaming(false);
		fixture.initial.emit(sessionEvent("idle", "initial", "agent_end"));
		await expect(pendingFork).resolves.toEqual({ text: "fork prompt", cancelled: false });
		expect(operatedSessions).toEqual([fixture.initial.session]);
	});
});

async function createFixture(
	options: {
		failAfter?: boolean;
		failFinalize?: boolean;
		failCleanupReporter?: boolean;
		failPrepare?: boolean;
		omitSessionCwd?: boolean;
		skipConversationRestore?: boolean;
		cancelBefore?: boolean;
	} = {},
) {
	const conversationDir = await mkdtemp(join(tmpdir(), "greenfield-active-session-host-"));
	temporaryDirectories.push(conversationDir);
	const initial = createSession("initial", sessionPath(conversationDir, "initial"));
	const resumeQueue: Array<() => Promise<RuntimeActiveSession>> = [];
	const resumedRequests: Array<Record<string, unknown>> = [];
	const quiescedSessions: string[] = [];
	const preservedContexts: Array<{ sourceSessionId: string; targetSessionId: string }> = [];
	const hookEnds: Array<[string, string]> = [];
	const hookStarts: Array<[string, string]> = [];
	const hookDiscards: string[] = [];
	const cleanupErrors: AggregateError[] = [];
	const lifecycleOrder: string[] = [];
	let finalizeAttempts = 0;

	const runtime = {
		sessions: {
			create: async () => {
				throw new Error("Unexpected runtime.sessions.create call");
			},
			resume: async (request: Record<string, unknown>) => {
				resumedRequests.push(request);
				const handler = resumeQueue.shift();
				if (!handler) throw new Error("Unexpected runtime.sessions.resume call");
				return handler();
			},
		},
		quiesceSessionBackgroundCommands: async (sessionId: string) => {
			quiescedSessions.push(sessionId);
		},
		preserveSessionExecutionContext: async (sourceSessionId: string, targetSessionId: string) => {
			preservedContexts.push({ sourceSessionId, targetSessionId });
			lifecycleOrder.push(`preserve:${sourceSessionId}:${targetSessionId}`);
		},
		sessionHooks: {
			end: async (sessionId: string, reason: string) => {
				hookEnds.push([sessionId, reason]);
			},
			start: (sessionId: string, reason: string) => {
				hookStarts.push([sessionId, reason]);
			},
			discard: (sessionId: string) => {
				hookDiscards.push(sessionId);
			},
		},
	} as unknown as CodingAgentSessionTransitionRuntimePort<RuntimeActiveSession>;

	const catalog: RuntimeSessionCatalog = {
		ownsSession: async (path) => {
			try {
				await access(path);
				return true;
			} catch {
				return false;
			}
		},
		listProjects: async () => [],
		listSessions: async () => [],
		renameSession: async () => {},
		deleteSessionArtifacts: async (path) => rm(path, { force: true }),
	};

	const host = new CodingAgentActiveSessionHost({
		runtime,
		initialSession: initial.session,
		sessionOptions: options.omitSessionCwd ? {} : { cwd: conversationDir },
		conversationDir,
		defaultCwd: conversationDir,
		sessionCatalog: catalog,
		createSessionId: () => "created",
		resolveSessionId: (path) => {
			const encoded = path.match(/([^\\/]+)\.conversation\.jsonl$/)?.[1];
			return encoded ? Buffer.from(encoded, "base64url").toString("utf8") : undefined;
		},
		resolveSessionPath: (sessionId) => sessionPath(conversationDir, sessionId),
		onTransitionCleanupError: (error) => {
			cleanupErrors.push(error);
			if (options.failCleanupReporter) throw new Error("cleanup reporter failed");
		},
		lifecycle: {
			before: async ({ kind }) => {
				lifecycleOrder.push(`before:${kind}`);
				return {
					cancelled: options.cancelBefore === true,
					...(kind === "fork" && options.skipConversationRestore ? { skipConversationRestore: true } : {}),
				};
			},
			prepare: async ({ next }): Promise<CodingAgentPreparedSessionBinding> => {
				lifecycleOrder.push(`prepare:${next.sessionId}`);
				if (options.failPrepare) throw new Error("prepare failed");
				return {
					commit: async () => {
						lifecycleOrder.push(`commit:${next.sessionId}`);
					},
					rollback: async () => {
						lifecycleOrder.push(`rollback:${next.sessionId}`);
					},
					finalize: async () => {
						lifecycleOrder.push(`finalize:${next.sessionId}`);
						if (options.failFinalize && finalizeAttempts++ === 0) throw new Error("finalize failed");
					},
				};
			},
			after: async ({ kind }) => {
				lifecycleOrder.push(`after:${kind}`);
				if (options.failAfter) throw new Error("after failed");
			},
		},
	});
	return {
		host,
		initial,
		resumedRequests,
		quiescedSessions,
		preservedContexts,
		hookEnds,
		hookStarts,
		hookDiscards,
		cleanupErrors,
		defaultCwd: conversationDir,
		lifecycleOrder,
		queueResume(session: RuntimeActiveSession) {
			resumeQueue.push(async () => session);
		},
		queueResumeFailure(error: Error) {
			resumeQueue.push(async () => {
				throw error;
			});
		},
		sessionPath: (id: string) => sessionPath(conversationDir, id),
		writeConversationPlaceholder: async (id: string) => writeFile(sessionPath(conversationDir, id), "placeholder"),
	};
}

function createSession(id: string, path: string) {
	const listeners = new Set<(event: SessionEvent) => void>();
	const observationListeners = new Set<(observation: RuntimeSessionExecutionObservation) => Promise<void> | void>();
	let streaming = false;
	let finishOnSubscribe = false;
	let disposeCount = 0;
	const disposeFailures: Error[] = [];
	const prompts: PromptRequest[] = [];
	const abortReasons: Array<string | undefined> = [];
	const forkRequests: string[] = [];
	const forkResults: Array<{ path: string; text: string }> = [];
	const navigatedEntryIds: string[] = [];

	const session = {
		sessionId: id,
		sessionPath: path,
		readState: () => ({
			thinkingLevel: "medium" as const,
			isStreaming: streaming,
			messageCount: 0,
			contextPercent: null,
			contextWindow: 0,
			activeToolNames: [],
		}),
		readMessages: () => [],
		subscribe: (handler: (event: SessionEvent) => void) => {
			listeners.add(handler);
			if (finishOnSubscribe) {
				finishOnSubscribe = false;
				streaming = false;
				handler(sessionEvent("subscribe-terminal", id, "agent_end"));
			}
			return () => listeners.delete(handler);
		},
		subscribeExecutionObservations: (
			handler: (observation: RuntimeSessionExecutionObservation) => Promise<void> | void,
		) => {
			observationListeners.add(handler);
			return () => observationListeners.delete(handler);
		},
		abort: async (reason?: string) => {
			abortReasons.push(reason);
			if (!streaming) return;
			streaming = false;
			for (const listener of listeners) listener(sessionEvent("aborted", id, "aborted"));
		},
		prompt: async (request: PromptRequest) => {
			prompts.push(request);
			return { kind: "started" as const };
		},
		continue: async () => {},
		retry: async () => {},
		forkSession: async (entryId: string) => {
			forkRequests.push(entryId);
			return forkResults.shift() ?? { path, text: "" };
		},
		navigateForEdit: async (entryId: string) => {
			navigatedEntryIds.push(entryId);
			return { text: "", cancelled: false };
		},
		dispose: async () => {
			disposeCount += 1;
			const error = disposeFailures.shift();
			if (error) throw error;
		},
	} satisfies RuntimeActiveSession;
	return {
		session,
		path,
		get disposeCount() {
			return disposeCount;
		},
		prompts,
		abortReasons,
		forkRequests,
		navigatedEntryIds,
		failNextDispose(error: Error) {
			disposeFailures.push(error);
		},
		queueForkResult(result: { path: string; text: string }) {
			forkResults.push(result);
		},
		emit(event: SessionEvent) {
			for (const listener of listeners) listener(event);
		},
		async emitObservation(observation: RuntimeSessionExecutionObservation) {
			for (const listener of observationListeners) await listener(observation);
		},
		setStreaming(value: boolean) {
			streaming = value;
		},
		finishDuringNextSubscribe() {
			finishOnSubscribe = true;
		},
	};
}

function executionObservation(turnId: string): RuntimeSessionExecutionObservation {
	return { turnId, timestamp: 1, event: { type: "agent.start" } };
}

function sessionPath(root: string, id: string): string {
	return join(root, `${Buffer.from(id, "utf8").toString("base64url")}.conversation.jsonl`);
}

function sessionEvent(
	eventId: string,
	sessionId: string,
	phase: Extract<SessionEvent, { type: "session.lifecycle" }>["phase"] = "agent_start",
): SessionEvent {
	return {
		type: "session.lifecycle",
		phase,
		schemaVersion: 1,
		sessionId,
		eventId,
		timestamp: 1,
		source: "runtime-core",
	};
}
