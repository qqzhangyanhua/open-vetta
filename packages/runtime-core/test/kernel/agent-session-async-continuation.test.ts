import type { UserMessage } from "@vetta/ai";
import { describe, expect, it } from "vitest";
import {
	createAgentSession,
	type SessionContextRecord,
	type SessionInputRequest,
	type StoredConversation,
	type TurnPipeline,
	type TurnResult,
} from "../../src/kernel/index.js";

describe("AgentSession asynchronous continuation", () => {
	it("wakes an idle session without adding a user input", async () => {
		const fixture = createFixture();
		const session = await createAgentSession({ id: "session-idle", pipeline: fixture.pipeline });

		const context = [contextRecord("background result")];
		await session.requestContinuation(context);

		expect(fixture.continueCalls).toEqual([
			{
				signal: expect.any(AbortSignal),
				context,
			},
		]);
		expect(fixture.runCalls).toEqual([]);
	});

	it("waits for an active turn and coalesces notifications into one continuation", async () => {
		const fixture = createFixture({ blockRun: true });
		const session = await createAgentSession({ id: "session-running", pipeline: fixture.pipeline });
		const activeTurn = session.send({ message: userMessage("working") });
		await fixture.firstRunStarted;

		const first = session.requestContinuation([contextRecord("first")]);
		const second = session.requestContinuation([contextRecord("second")]);
		expect(fixture.continueCalls).toEqual([]);

		fixture.completeRun();
		await activeTurn;
		await Promise.all([first, second]);

		expect(fixture.continueCalls).toHaveLength(1);
		expect(fixture.continueCalls[0]?.context).toEqual([contextRecord("first"), contextRecord("second")]);
	});

	it("discards a pending continuation when the active turn is cancelled", async () => {
		const fixture = createFixture({ blockRun: true });
		const session = await createAgentSession({ id: "session-cancelled", pipeline: fixture.pipeline });
		const activeTurn = session.send({ message: userMessage("working") });
		await fixture.firstRunStarted;

		const continuation = session.requestContinuation([contextRecord("completed task")]);
		const rejected = expect(continuation).rejects.toMatchObject({ code: "turn_interrupted" });
		const stopping = session.cancel("user stopped");
		const lateContinuation = session.requestContinuation([contextRecord("late completion")]);
		const lateRejected = expect(lateContinuation).rejects.toMatchObject({ code: "turn_interrupted" });
		fixture.completeRun(abortedTurn("turn-run"));

		await activeTurn;
		await stopping;
		await Promise.all([rejected, lateRejected]);
		expect(fixture.continueCalls).toEqual([]);

		await session.send({ message: userMessage("follow up") });
		expect(fixture.runCalls).toHaveLength(2);
	});

	it("rejects notifications after the session is closed", async () => {
		const fixture = createFixture();
		const session = await createAgentSession({ id: "session-closed", pipeline: fixture.pipeline });
		await session.close();

		await expect(session.requestContinuation()).rejects.toMatchObject({ code: "session_closed" });
	});

	it("attaches next-turn context after the next explicit user input", async () => {
		const fixture = createFixture();
		const session = await createAgentSession({ id: "session-next-turn", pipeline: fixture.pipeline });
		const context = [contextRecord("next turn")];
		session.queueNextTurnContext(context);

		await session.send({ message: userMessage("prompt") });

		expect(fixture.runCalls[0]?.input).toEqual({
			message: userMessage("prompt"),
			trailingContext: context,
		});
	});

	it("records idle context without starting a turn", async () => {
		const fixture = createFixture();
		const session = await createAgentSession({ id: "session-record", pipeline: fixture.pipeline });
		const context = [contextRecord("record only")];

		await session.recordContext(context);

		expect(fixture.recordedContexts).toEqual([context]);
		expect(fixture.runCalls).toEqual([]);
		expect(fixture.continueCalls).toEqual([]);
	});

	it("admits a requested prompt after a bounded cancellation fully releases the active turn", async () => {
		const first = deferredTurn();
		const second = deferredTurn();
		const firstStarted = deferredSignal();
		const secondStarted = deferredSignal();
		const requestCalls: Array<{ request: unknown; signal: AbortSignal }> = [];
		const runRequest: NonNullable<TurnPipeline["runRequest"]> = (_identity, request, signal) => {
			requestCalls.push({ request, signal });
			if (requestCalls.length === 1) {
				firstStarted.resolve();
				return first.promise;
			}
			secondStarted.resolve();
			return second.promise;
		};
		const fixture = createFixture();
		const session = await createAgentSession({
			id: "session-waiting-admission",
			pipeline: { ...fixture.pipeline, runRequest } as unknown as TurnPipeline,
		});
		const active = session.sendRequest(inputRequest("first"));
		await firstStarted.promise;

		await session.cancel("bounded stop", { waitMs: 0 });
		expect(session.state).toBe("cancelling");
		const admitted = session.sendRequestWhenAvailable(inputRequest("second"));
		expect(requestCalls).toHaveLength(1);

		first.resolve(abortedTurn("turn-first"));
		await active;
		await secondStarted.promise;
		expect(requestCalls).toHaveLength(2);
		second.resolve(completedTurn("turn-second"));
		await expect(admitted).resolves.toMatchObject({ status: "completed", turnId: "turn-second" });
	});

	it("cancels a prompt that is still waiting without aborting the active turn", async () => {
		const first = deferredTurn();
		const firstStarted = deferredSignal();
		const requestCalls: Array<{ request: unknown; signal: AbortSignal }> = [];
		const runRequest: NonNullable<TurnPipeline["runRequest"]> = (_identity, request, signal) => {
			requestCalls.push({ request, signal });
			firstStarted.resolve();
			return first.promise;
		};
		const fixture = createFixture();
		const session = await createAgentSession({
			id: "session-cancel-waiter",
			pipeline: { ...fixture.pipeline, runRequest } as unknown as TurnPipeline,
		});
		const active = session.sendRequest(inputRequest("first"));
		await firstStarted.promise;
		const controller = new AbortController();
		const waiting = session.sendRequestWhenAvailable(inputRequest("second"), undefined, controller.signal);

		controller.abort("cancel only the waiting prompt");
		await expect(waiting).rejects.toBe("cancel only the waiting prompt");

		expect(requestCalls).toHaveLength(1);
		expect(requestCalls[0]?.signal.aborted).toBe(false);
		first.resolve(completedTurn("turn-first"));
		await active;
	});
});

function createFixture(options: { readonly blockRun?: boolean } = {}) {
	let completeRun = (_result: TurnResult = completedTurn("turn-run")) => {};
	const runResult = options.blockRun
		? new Promise<TurnResult>((resolve) => {
				completeRun = (result = completedTurn("turn-run")) => resolve(result);
			})
		: Promise.resolve(completedTurn("turn-run"));
	const firstRunStarted = deferredSignal();
	const runCalls: Array<{ input: unknown }> = [];
	const continueCalls: Array<{ signal: AbortSignal; context: readonly SessionContextRecord[] }> = [];
	const recordedContexts: Array<readonly SessionContextRecord[]> = [];

	const runTurn: TurnPipeline["run"] = (_identity, input) => {
		runCalls.push({ input });
		firstRunStarted.resolve();
		return runResult;
	};
	const continueTurn = async (
		_identity: unknown,
		signal: AbortSignal,
		_inputQueue: unknown,
		context: readonly SessionContextRecord[] = [],
	) => {
		continueCalls.push({ signal, context });
		return completedTurn("turn-continuation");
	};
	const recordContext = async (_identity: unknown, context: readonly SessionContextRecord[]) => {
		recordedContexts.push(context);
	};
	const pipeline = {
		createSession: async (): Promise<StoredConversation> => conversation(),
		run: runTurn,
		continue: continueTurn,
		recordContext,
	} as unknown as TurnPipeline;
	return {
		pipeline,
		runCalls,
		continueCalls,
		recordedContexts,
		firstRunStarted: firstRunStarted.promise,
		completeRun,
	};
}

function userMessage(text: string): UserMessage {
	return { role: "user", content: text, timestamp: 1 };
}

function contextRecord(text: string): SessionContextRecord {
	return {
		type: "test",
		content: [{ type: "text", text }],
		modelVisible: true,
	};
}

function inputRequest(text: string): SessionInputRequest {
	return { payload: { text }, displayText: text };
}

function deferredTurn() {
	let resolve!: (result: TurnResult) => void;
	const promise = new Promise<TurnResult>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function deferredSignal() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function completedTurn(turnId: string): TurnResult {
	return {
		status: "completed",
		sessionId: "session",
		turnId,
		stopReason: "stop",
		messages: [],
	};
}

function abortedTurn(turnId: string): TurnResult {
	return {
		status: "cancelled",
		sessionId: "session",
		turnId,
		reason: "user stopped",
		messages: [],
	};
}

function conversation(): StoredConversation {
	return {
		sessionId: "session",
		createdAt: 1,
		version: 0,
		messages: [],
		events: [],
	};
}
