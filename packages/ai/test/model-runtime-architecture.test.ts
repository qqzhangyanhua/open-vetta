import { describe, expect, it } from "vitest";
import { AI_ERROR_CODES, AIError, type AssistantMessage, getAIErrorDetails } from "../src/protocol/index.js";
import { AdapterRegistry } from "../src/runtime/adapter-registry.js";
import { type LanguageModelAdapter, LanguageModelStream } from "../src/runtime/language-model-adapter.js";
import { collectModelCallResult } from "../src/runtime/model-call-result.js";
import { resolveEffectiveModelCapabilities } from "../src/runtime/model-capabilities.js";
import { resolveModel } from "../src/runtime/model-identity.js";
import { type ModelMiddleware, withModelMiddleware } from "../src/runtime/model-middleware.js";
import { type ModelFallbackEvent, ModelRouter } from "../src/runtime/model-router.js";
import { createRoutedSimpleStream, createSimpleStreamAdapterLookup } from "../src/runtime/registry-simple-stream.js";
import type { Model } from "../src/types.js";
import { AssistantMessageEventStream } from "../src/utils/event-stream.js";

function model(api = "test-api", id = "test-model"): Model<typeof api> {
	return {
		id,
		name: id,
		api,
		provider: "test-provider",
		baseUrl: "https://provider.test",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
	};
}

function message(currentModel: Model<string>, text = "ok"): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: currentModel.api,
		provider: currentModel.provider,
		model: currentModel.id,
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 1,
	};
}

function adapterFor(currentModel: Model<string>, failure?: unknown): LanguageModelAdapter {
	return {
		api: currentModel.api,
		async stream() {
			if (failure) throw failure;
			const stream = new LanguageModelStream();
			stream.push({ type: "done", reason: "stop", message: message(currentModel) });
			return { events: stream, result: stream.result() };
		},
	};
}

describe("model runtime architecture", () => {
	it("normalizes a stream result without losing provider metadata", async () => {
		const currentModel = model();
		const stream = new LanguageModelStream();
		stream.push({ type: "done", reason: "length", message: { ...message(currentModel), stopReason: "length" } });
		const result = await collectModelCallResult({
			result: stream.result(),
			metadata: Promise.resolve({
				finishReason: { unified: "length", raw: "max_tokens" },
				warnings: [{ message: "provider warning" }],
				providerMetadata: { trace: "trace-1" },
			}),
		});
		expect(result.finishReason).toEqual({ unified: "length", raw: "max_tokens" });
		expect(result.warnings).toEqual([{ message: "provider warning" }]);
		expect(result.providerMetadata).toEqual({ trace: "trace-1" });
	});

	it("resolves identity and explicit capabilities separately from endpoint data", () => {
		const currentModel = model();
		const resolved = resolveModel(currentModel);
		expect(resolved.identity).toMatchObject({ api: "test-api", provider: "test-provider", modelId: "test-model" });
		expect(resolved.endpoint.baseUrl).toBe("https://provider.test");
		expect(resolved.capabilities).toMatchObject({ streaming: true, tools: true, input: ["text"] });
	});

	it("treats adapter capabilities as an upper bound for model capabilities", () => {
		const currentModel = {
			...model(),
			capabilities: {
				streaming: true,
				tools: true,
				structuredOutput: true,
				reasoning: true,
				parallelToolCalls: true,
				input: ["text"] as const,
			},
		};
		const capabilities = resolveEffectiveModelCapabilities(currentModel, {
			structuredOutput: false,
			parallelToolCalls: false,
			input: ["text"],
		});
		expect(capabilities).toMatchObject({ structuredOutput: false, parallelToolCalls: false, input: ["text"] });
	});

	it("runs middleware in deterministic transform and wrapper order", async () => {
		const currentModel = model();
		const calls: string[] = [];
		const middleware: ModelMiddleware[] = [
			{
				name: "outer",
				transformRequest(request) {
					calls.push("transform:outer");
					return request;
				},
				async wrapStream(request, next) {
					calls.push("before:outer");
					const response = await next(request);
					calls.push("after:outer");
					return response;
				},
			},
			{
				name: "inner",
				transformRequest(request) {
					calls.push("transform:inner");
					return request;
				},
				async wrapStream(request, next) {
					calls.push("before:inner");
					const response = await next(request);
					calls.push("after:inner");
					return response;
				},
			},
		];
		const response = await withModelMiddleware(adapterFor(currentModel), middleware).stream({
			model: currentModel,
			context: { messages: [] },
		});
		await response.result;
		expect(calls).toEqual([
			"transform:outer",
			"transform:inner",
			"before:outer",
			"before:inner",
			"after:inner",
			"after:outer",
		]);
	});

	it("preserves adapter capabilities and applies middleware to simple streams", async () => {
		const currentModel = model();
		const calls: string[] = [];
		const adapter: LanguageModelAdapter = {
			api: currentModel.api,
			capabilities: { tools: true, structuredOutput: false },
			async stream() {
				throw new Error("unused");
			},
			async streamSimple() {
				calls.push("adapter");
				const stream = new LanguageModelStream();
				stream.push({ type: "done", reason: "stop", message: message(currentModel) });
				return { events: stream, result: stream.result() };
			},
		};
		const decorated = withModelMiddleware(adapter, [
			{
				name: "simple-observer",
				transformRequest(request) {
					calls.push("transform");
					return request;
				},
				async wrapStreamSimple(request, next) {
					calls.push("before");
					const response = await next(request);
					calls.push("after");
					return response;
				},
			},
		]);

		expect(decorated.capabilities).toEqual({ tools: true, structuredOutput: false });
		if (!decorated.streamSimple) throw new Error("Expected streamSimple to be preserved");
		const response = await decorated.streamSimple({ model: currentModel, context: { messages: [] } });
		await response.result;
		expect(calls).toEqual(["transform", "before", "adapter", "after"]);
	});

	it("falls back only for configured structured errors before a stream starts", async () => {
		const first = model("first-api", "first");
		const second = model("second-api", "second");
		const registry = new AdapterRegistry();
		registry.register(adapterFor(first, new AIError(AI_ERROR_CODES.RATE_LIMITED, "limited", { retryable: true })));
		registry.register(adapterFor(second));
		const result = await new ModelRouter(registry).stream(
			{ model: first, context: { messages: [] } },
			[{ model: second }],
			{ fallbackCodes: [AI_ERROR_CODES.RATE_LIMITED] },
		);
		expect(result.model.id).toBe("second");
	});

	it("falls back when a structured provider failure arrives after start but before model output", async () => {
		const first = model("first-api", "first");
		const second = model("second-api", "second");
		const failure = new AIError(AI_ERROR_CODES.RATE_LIMITED, "limited", { retryable: true });
		const firstAdapter: LanguageModelAdapter = {
			api: first.api,
			async stream() {
				const stream = new LanguageModelStream();
				stream.push({ type: "start", partial: message(first, "") });
				stream.push({
					type: "error",
					reason: "error",
					error: { ...message(first, "limited"), stopReason: "error", errorMessage: "limited" },
					failure: getAIErrorDetails(failure),
				});
				stream.fail(failure);
				return { events: stream, result: stream.result() };
			},
		};
		const registry = new AdapterRegistry();
		registry.register(firstAdapter);
		registry.register(adapterFor(second));

		const routed = await new ModelRouter(registry).stream(
			{ model: first, context: { messages: [] } },
			[{ model: second }],
			{ fallbackCodes: [AI_ERROR_CODES.RATE_LIMITED] },
		);
		const events: string[] = [];
		for await (const event of routed.response.events) events.push(event.type);

		expect(routed.model.id).toBe("second");
		expect(events).toEqual(["done"]);
		expect(await routed.response.result).toMatchObject({ model: "second" });
	});

	it("never falls back after the first model output event", async () => {
		const first = model("first-api", "first");
		const second = model("second-api", "second");
		const failure = new AIError(AI_ERROR_CODES.RATE_LIMITED, "limited", { retryable: true });
		let secondCalls = 0;
		const registry = new AdapterRegistry();
		registry.register({
			api: first.api,
			async stream() {
				const stream = new LanguageModelStream();
				stream.push({ type: "start", partial: message(first, "") });
				stream.push({ type: "text_start", contentIndex: 0, partial: message(first, "") });
				queueMicrotask(() => {
					stream.push({
						type: "error",
						reason: "error",
						error: { ...message(first, "limited"), stopReason: "error", errorMessage: "limited" },
						failure: getAIErrorDetails(failure),
					});
					stream.fail(failure);
				});
				return { events: stream, result: stream.result() };
			},
		});
		registry.register({
			...adapterFor(second),
			async stream(request) {
				secondCalls += 1;
				return adapterFor(second).stream(request);
			},
		});

		const routed = await new ModelRouter(registry).stream(
			{ model: first, context: { messages: [] } },
			[{ model: second }],
			{ fallbackCodes: [AI_ERROR_CODES.RATE_LIMITED] },
		);
		const eventTypes: string[] = [];
		await expect(
			(async () => {
				for await (const event of routed.response.events) eventTypes.push(event.type);
			})(),
		).rejects.toMatchObject({ code: AI_ERROR_CODES.RATE_LIMITED });

		expect(routed.model.id).toBe("first");
		expect(secondCalls).toBe(0);
		expect(eventTypes).toEqual(["start", "text_start", "error"]);
	});

	it("fails a terminal-less route without waiting for the provider result promise", async () => {
		const currentModel = model();
		const registry = new AdapterRegistry();
		registry.register({
			api: currentModel.api,
			async stream() {
				return {
					events: {
						[Symbol.asyncIterator]() {
							return {
								async next() {
									return { done: true as const, value: undefined };
								},
							};
						},
					},
					result: new Promise(() => undefined),
				};
			},
		});

		const routed = new ModelRouter(registry).stream({ model: currentModel, context: { messages: [] } });
		await expect(routed).rejects.toMatchObject({ code: AI_ERROR_CODES.STREAM_PROTOCOL_FAILED });
	});

	it("fails a committed terminal-less route instead of hanging the response result", async () => {
		const currentModel = model();
		const registry = new AdapterRegistry();
		registry.register({
			api: currentModel.api,
			async stream() {
				return {
					events: {
						async *[Symbol.asyncIterator]() {
							yield { type: "start", partial: message(currentModel, "") };
							yield { type: "text_start", contentIndex: 0, partial: message(currentModel, "") };
							return;
						},
					},
					result: new Promise(() => undefined),
				};
			},
		});

		const routed = await new ModelRouter(registry).stream({ model: currentModel, context: { messages: [] } });
		const eventTypes: string[] = [];
		await expect(
			(async () => {
				for await (const event of routed.response.events) eventTypes.push(event.type);
			})(),
		).rejects.toMatchObject({ code: AI_ERROR_CODES.STREAM_PROTOCOL_FAILED });
		await expect(routed.response.result).rejects.toMatchObject({ code: AI_ERROR_CODES.STREAM_PROTOCOL_FAILED });
		expect(eventTypes).toEqual(["start", "text_start", "error"]);
	});

	it("cools down a rate-limited primary using retryAfterMs, reports onFallback, and restores it after expiry", async () => {
		let nowMs = 10_000;
		const first = model("first-api", "first");
		const second = model("second-api", "second");
		let firstCalls = 0;
		let secondCalls = 0;
		let firstShouldFail = true;

		const registry = new AdapterRegistry();
		registry.register({
			api: first.api,
			async stream(request) {
				firstCalls += 1;
				if (firstShouldFail) {
					throw new AIError(AI_ERROR_CODES.RATE_LIMITED, "429 limited", {
						retryable: true,
						retryAfterMs: 30_000,
					});
				}
				return adapterFor(first).stream(request);
			},
		});
		registry.register({
			api: second.api,
			async stream(request) {
				secondCalls += 1;
				return adapterFor(second).stream(request);
			},
		});

		const fallbacks: ModelFallbackEvent[] = [];
		const router = new ModelRouter(registry, { now: () => nowMs });
		const policy = {
			fallbackOnRetryable: true,
			onFallback: (event: ModelFallbackEvent) => fallbacks.push(event),
		};

		// Turn 1: primary hits 429 with retryAfterMs=30s -> falls back to second
		const turn1 = await router.stream({ model: first, context: { messages: [] } }, [{ model: second }], policy);
		expect(turn1.model.id).toBe("second");
		expect(firstCalls).toBe(1);
		expect(secondCalls).toBe(1);
		expect(fallbacks).toHaveLength(1);
		expect(fallbacks[0]).toMatchObject({
			from: { id: "first" },
			to: { id: "second" },
			cooldownMs: 30_000,
			attempt: 1,
		});
		expect(router.getCandidateHealth(first)).toMatchObject({
			consecutiveFailures: 1,
			cooldownUntil: 40_000,
			lastErrorCode: AI_ERROR_CODES.RATE_LIMITED,
		});

		// Turn 2 (within cooldown): skips first directly without wasting a request
		nowMs = 25_000;
		const turn2 = await router.stream({ model: first, context: { messages: [] } }, [{ model: second }], policy);
		expect(turn2.model.id).toBe("second");
		expect(firstCalls).toBe(1);
		expect(secondCalls).toBe(2);

		// Turn 3 (after cooldown expires): tries primary again and clears health on success
		nowMs = 40_000;
		firstShouldFail = false;
		const turn3 = await router.stream({ model: first, context: { messages: [] } }, [{ model: second }], policy);
		expect(turn3.model.id).toBe("first");
		expect(firstCalls).toBe(2);
		expect(router.getCandidateHealth(first)).toBeUndefined();
	});

	it("still attempts candidates ordered by earliest cooldown expiry when every candidate is cooling", async () => {
		let nowMs = 1_000;
		const first = model("first-api", "first");
		const second = model("second-api", "second");
		const attemptOrder: string[] = [];
		let failAll = true;

		const registry = new AdapterRegistry();
		registry.register({
			api: first.api,
			async stream(request) {
				attemptOrder.push("first");
				if (failAll) {
					throw new AIError(AI_ERROR_CODES.RATE_LIMITED, "slow cooldown", {
						retryable: true,
						retryAfterMs: 60_000,
					});
				}
				return adapterFor(first).stream(request);
			},
		});
		registry.register({
			api: second.api,
			async stream(request) {
				attemptOrder.push("second");
				if (failAll) {
					throw new AIError(AI_ERROR_CODES.RATE_LIMITED, "short cooldown", {
						retryable: true,
						retryAfterMs: 10_000,
					});
				}
				return adapterFor(second).stream(request);
			},
		});

		const router = new ModelRouter(registry, { now: () => nowMs });
		await expect(
			router.stream({ model: first, context: { messages: [] } }, [{ model: second }], {
				fallbackOnRetryable: true,
			}),
		).rejects.toMatchObject({ code: AI_ERROR_CODES.RATE_LIMITED });
		expect(attemptOrder).toEqual(["first", "second"]);

		// Both are cooling (first until 61s, second until 11s): router must not deadlock and tries second first
		nowMs = 5_000;
		failAll = false;
		attemptOrder.length = 0;
		const recovered = await router.stream({ model: first, context: { messages: [] } }, [{ model: second }], {
			fallbackOnRetryable: true,
		});
		expect(recovered.model.id).toBe("second");
		expect(attemptOrder).toEqual(["second"]);
	});

	it("does not fall back on non-retryable errors even when fallbackOnRetryable is enabled", async () => {
		const first = model("first-api", "first");
		const second = model("second-api", "second");
		let secondCalls = 0;
		const registry = new AdapterRegistry();
		registry.register(
			adapterFor(first, new AIError(AI_ERROR_CODES.AUTHENTICATION_FAILED, "bad key", { retryable: false })),
		);
		registry.register({
			api: second.api,
			async stream(request) {
				secondCalls += 1;
				return adapterFor(second).stream(request);
			},
		});

		await expect(
			new ModelRouter(registry).stream({ model: first, context: { messages: [] } }, [{ model: second }], {
				fallbackOnRetryable: true,
			}),
		).rejects.toMatchObject({ code: AI_ERROR_CODES.AUTHENTICATION_FAILED });
		expect(secondCalls).toBe(0);
	});

	it("routes streamSimple through createRoutedSimpleStream with fallback and commit-point protection", async () => {
		const first = model("first-api", "first");
		const second = model("second-api", "second");
		const registry = new AdapterRegistry();
		registry.register({
			api: first.api,
			async stream() {
				throw new Error("should use streamSimple");
			},
			async streamSimple() {
				const stream = new LanguageModelStream();
				const failure = new AIError(AI_ERROR_CODES.TRANSPORT_FAILED, "overloaded", { retryable: true });
				stream.push({ type: "start", partial: message(first, "") });
				stream.push({
					type: "error",
					reason: "error",
					error: { ...message(first, "overloaded"), stopReason: "error", errorMessage: "overloaded" },
					failure: getAIErrorDetails(failure),
				});
				stream.fail(failure);
				return { events: stream, result: stream.result() };
			},
		});
		registry.register({
			api: second.api,
			async stream() {
				throw new Error("should use streamSimple");
			},
			async streamSimple() {
				const stream = new LanguageModelStream();
				stream.push({ type: "start", partial: message(second, "") });
				stream.push({ type: "text_start", contentIndex: 0, partial: message(second, "") });
				stream.push({ type: "done", reason: "stop", message: message(second, "recovered") });
				return { events: stream, result: stream.result() };
			},
		});

		const router = new ModelRouter(registry, { defaultCooldownMs: 15_000 });
		const routedSimple = createRoutedSimpleStream(router, {
			resolveAlternatives: () => [{ model: second }],
			policy: { fallbackOnRetryable: true },
		});

		const eventStream = routedSimple(first, { messages: [] });
		const seen: string[] = [];
		for await (const event of eventStream) seen.push(event.type);
		const finalMessage = await eventStream.result();

		expect(seen).toEqual(["start", "text_start", "done"]);
		expect(finalMessage).toMatchObject({ model: "second", content: [{ type: "text", text: "recovered" }] });
		expect(router.getCandidateHealth(first)).toMatchObject({
			consecutiveFailures: 1,
			lastErrorCode: AI_ERROR_CODES.TRANSPORT_FAILED,
		});
	});

	it("resolves candidate-specific options (such as cross-provider apiKey) when falling back", async () => {
		const primary: Model<string> = { ...model("anthropic-api", "claude-main"), provider: "anthropic" };
		const backup: Model<string> = { ...model("openai-api", "gpt-backup"), provider: "openai" };
		const observedKeys: Array<{ provider: string; apiKey?: string }> = [];

		const registry = new AdapterRegistry();
		registry.register({
			api: primary.api,
			async stream(request) {
				observedKeys.push({ provider: request.model.provider, apiKey: request.options?.apiKey });
				throw new AIError(AI_ERROR_CODES.RATE_LIMITED, "429", { retryable: true });
			},
		});
		registry.register({
			api: backup.api,
			async stream(request) {
				observedKeys.push({ provider: request.model.provider, apiKey: request.options?.apiKey });
				return adapterFor(backup).stream(request);
			},
		});

		const router = new ModelRouter(registry);
		const routed = await router.stream(
			{ model: primary, context: { messages: [] }, options: { apiKey: "sk-anthropic" } },
			[{ model: backup }],
			{
				fallbackOnRetryable: true,
				resolveRequestOptions: async (candidate, request) => ({
					...request.options,
					apiKey: candidate.model.provider === "openai" ? "sk-openai" : request.options?.apiKey,
				}),
			},
		);

		expect(routed.model.id).toBe("gpt-backup");
		expect(observedKeys).toEqual([
			{ provider: "anthropic", apiKey: "sk-anthropic" },
			{ provider: "openai", apiKey: "sk-openai" },
		]);
	});

	it("wraps any SimpleStreamFunction via createSimpleStreamAdapterLookup while keeping routing and cooldown", async () => {
		let nowMs = 5_000;
		const primary: Model<string> = { ...model("custom-a", "primary-a"), provider: "provider-a" };
		const backup: Model<string> = { ...model("custom-b", "backup-b"), provider: "provider-b" };
		const invocations: Array<{ modelId: string; apiKey?: string; sessionHeader?: string }> = [];

		const customStreamFn = (
			target: Model<string>,
			_context: { messages: unknown[] },
			options?: { apiKey?: string; headers?: Record<string, string> },
		) => {
			invocations.push({
				modelId: target.id,
				apiKey: options?.apiKey,
				sessionHeader: options?.headers?.["X-Session-ID"],
			});
			const stream = new AssistantMessageEventStream();
			if (target.id === primary.id) {
				const failure = new AIError(AI_ERROR_CODES.RATE_LIMITED, "quota hit", {
					retryable: true,
					retryAfterMs: 20_000,
				});
				stream.push({ type: "start", partial: message(primary, "") });
				stream.push({
					type: "error",
					reason: "error",
					error: { ...message(primary, ""), stopReason: "error", errorMessage: "quota hit" },
					failure: getAIErrorDetails(failure),
				});
			} else {
				stream.push({ type: "start", partial: message(backup, "") });
				stream.push({ type: "text_start", contentIndex: 0, partial: message(backup, "") });
				stream.push({ type: "done", reason: "stop", message: message(backup, "from-backup") });
			}
			return stream;
		};

		const router = new ModelRouter(createSimpleStreamAdapterLookup(customStreamFn), { now: () => nowMs });
		const routedSimple = createRoutedSimpleStream(router, {
			resolveAlternatives: () => [{ model: backup }],
			policy: {
				fallbackOnRetryable: true,
				resolveRequestOptions: (candidate, request) => ({
					...request.options,
					apiKey: candidate.model.provider === "provider-b" ? "key-b" : "key-a",
				}),
			},
		});

		const firstTurn = routedSimple(
			primary,
			{ messages: [] },
			{ apiKey: "key-a", headers: { "X-Session-ID": "s-1" } },
		);
		expect(await firstTurn.result()).toMatchObject({ model: "backup-b" });

		// Second call inside cooldown skips primary completely
		nowMs = 15_000;
		const secondTurn = routedSimple(
			primary,
			{ messages: [] },
			{ apiKey: "key-a", headers: { "X-Session-ID": "s-1" } },
		);
		expect(await secondTurn.result()).toMatchObject({ model: "backup-b" });

		expect(invocations).toEqual([
			{ modelId: "primary-a", apiKey: "key-a", sessionHeader: "s-1" },
			{ modelId: "backup-b", apiKey: "key-b", sessionHeader: "s-1" },
			{ modelId: "backup-b", apiKey: "key-b", sessionHeader: "s-1" },
		]);
	});
});
