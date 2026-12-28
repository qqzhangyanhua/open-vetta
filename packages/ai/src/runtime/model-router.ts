import {
	AI_ERROR_CODES,
	AIError,
	type AIErrorCode,
	type Api,
	type AssistantMessageEvent,
	createAIErrorFromDetails,
} from "../protocol/index.js";
import type { Model, SimpleStreamOptions, StreamOptions } from "../types.js";
import { getDefaultAdapterRegistry } from "./default-adapter-registry.js";
import {
	failLanguageModelStream,
	LanguageModelStream,
	type ModelCallRequest,
	type ModelGenerateResponse,
	type ModelStreamResponse,
	type RegisteredLanguageModelAdapter,
} from "./language-model-adapter.js";
import { normalizeLegacyProviderError } from "./legacy-error-classifier.js";
import { collectModelCallResult } from "./model-call-result.js";
import { resolveEffectiveModelCapabilities } from "./model-capabilities.js";

export interface ModelAdapterLookup {
	get(api: Api): RegisteredLanguageModelAdapter | undefined;
}

export interface ModelRouteCandidate {
	readonly model: Model<Api>;
	readonly reason?: string;
}

export interface ModelFallbackEvent {
	readonly from: Model<Api>;
	readonly to: Model<Api>;
	readonly error: unknown;
	readonly cooldownMs: number;
	readonly attempt: number;
}

export interface ModelRoutePolicy {
	readonly fallbackCodes?: readonly AIErrorCode[];
	/** When true, any structured AIError with `retryable === true` may fall back before commit. */
	readonly fallbackOnRetryable?: boolean;
	readonly maxCandidates?: number;
	/** Minimum cooldown window (ms) recorded when a candidate fails with a fallback-eligible error. */
	readonly cooldownMs?: number;
	/** Whether to honor `AIError.retryAfterMs` when computing candidate cooldown (default true). */
	readonly honorRetryAfter?: boolean;
	/**
	 * Resolves candidate-specific stream options (for example, the API key for a backup provider
	 * when routing falls back across providers) immediately before invoking a candidate.
	 */
	readonly resolveRequestOptions?: (
		candidate: ModelRouteCandidate,
		request: ModelCallRequest,
	) => Promise<StreamOptions | undefined> | StreamOptions | undefined;
	readonly onFallback?: (event: ModelFallbackEvent) => void;
}

export interface ModelRouterOptions {
	readonly now?: () => number;
	readonly defaultCooldownMs?: number;
}

export interface ModelCandidateHealth {
	readonly key: string;
	readonly consecutiveFailures: number;
	readonly cooldownUntil?: number;
	readonly lastErrorCode?: AIErrorCode;
}

export interface ModelRouteResult {
	readonly model: Model<Api>;
	readonly response: ModelStreamResponse;
}

export type ModelRouteMode = "stream" | "streamSimple" | "generate";

interface CandidateHealthEntry {
	consecutiveFailures: number;
	cooldownUntil?: number;
	lastErrorCode?: AIErrorCode;
}

function candidateKey(model: Model<Api>): string {
	return `${model.provider}/${model.api}/${model.id}@${model.gatewayUrl ?? model.baseUrl ?? ""}`;
}

export class ModelRouter {
	readonly #registry: ModelAdapterLookup;
	readonly #now: () => number;
	readonly #defaultCooldownMs: number;
	readonly #health = new Map<string, CandidateHealthEntry>();

	constructor(registry: ModelAdapterLookup = getDefaultAdapterRegistry(), options: ModelRouterOptions = {}) {
		this.#registry = registry;
		this.#now = options.now ?? Date.now;
		this.#defaultCooldownMs = Math.max(0, options.defaultCooldownMs ?? 0);
	}

	getCandidateHealth(model: Model<Api>): ModelCandidateHealth | undefined {
		const key = candidateKey(model);
		const entry = this.#health.get(key);
		if (!entry) return undefined;
		const now = this.#now();
		const activeCooldown =
			entry.cooldownUntil !== undefined && entry.cooldownUntil > now ? entry.cooldownUntil : undefined;
		return {
			key,
			consecutiveFailures: entry.consecutiveFailures,
			...(activeCooldown !== undefined ? { cooldownUntil: activeCooldown } : {}),
			...(entry.lastErrorCode !== undefined ? { lastErrorCode: entry.lastErrorCode } : {}),
		};
	}

	resetHealth(model?: Model<Api>): void {
		if (!model) {
			this.#health.clear();
			return;
		}
		this.#health.delete(candidateKey(model));
	}

	resolve(
		candidates: readonly ModelRouteCandidate[],
		policy: ModelRoutePolicy = {},
		mode: ModelRouteMode = "stream",
	): ModelRouteCandidate[] {
		const limit = policy.maxCandidates ?? candidates.length;
		const seen = new Set<string>();
		const eligible = candidates
			.filter(({ model }) => {
				const key = candidateKey(model);
				if (seen.has(key)) return false;
				seen.add(key);
				return this.#registry.get(model.api) !== undefined;
			})
			.filter(({ model }) => {
				const adapter = this.#registry.get(model.api);
				if (mode === "generate") return true;
				if (mode === "streamSimple" && !adapter?.streamSimple) return false;
				return resolveEffectiveModelCapabilities(model, adapter?.capabilities).streaming;
			});

		const now = this.#now();
		const healthy: ModelRouteCandidate[] = [];
		const cooling: Array<{ candidate: ModelRouteCandidate; cooldownUntil: number; index: number }> = [];
		for (const [index, candidate] of eligible.entries()) {
			const entry = this.#health.get(candidateKey(candidate.model));
			if (entry?.cooldownUntil !== undefined && entry.cooldownUntil > now) {
				cooling.push({ candidate, cooldownUntil: entry.cooldownUntil, index });
			} else {
				healthy.push(candidate);
			}
		}
		cooling.sort((left, right) => left.cooldownUntil - right.cooldownUntil || left.index - right.index);
		return [...healthy, ...cooling.map((item) => item.candidate)].slice(0, limit);
	}

	async stream(
		request: ModelCallRequest,
		alternatives: readonly ModelRouteCandidate[] = [],
		policy: ModelRoutePolicy = {},
	): Promise<ModelRouteResult> {
		return this.executeStreamRoute("stream", request, alternatives, policy, (candidate, candidateOptions) =>
			this.#registry.get(candidate.model.api)!.stream({
				...request,
				model: candidate.model,
				options: candidateOptions,
			}),
		);
	}

	async streamSimple(
		request: ModelCallRequest<Api, SimpleStreamOptions>,
		alternatives: readonly ModelRouteCandidate[] = [],
		policy: ModelRoutePolicy = {},
	): Promise<ModelRouteResult> {
		return this.executeStreamRoute("streamSimple", request, alternatives, policy, (candidate, candidateOptions) =>
			this.#registry.get(candidate.model.api)!.streamSimple!({
				...request,
				model: candidate.model,
				options: candidateOptions as SimpleStreamOptions | undefined,
			}),
		);
	}

	async generate(
		request: ModelCallRequest,
		alternatives: readonly ModelRouteCandidate[] = [],
		policy: ModelRoutePolicy = {},
	): Promise<{ model: Model<Api>; response: ModelGenerateResponse }> {
		const candidates = this.resolve([{ model: request.model }, ...alternatives], policy, "generate");
		if (candidates.length === 0) throw this.noCandidate(request.model);

		let lastError: unknown;
		for (let index = 0; index < candidates.length; index++) {
			const candidate = candidates[index]!;
			try {
				const adapter = this.#registry.get(candidate.model.api)!;
				const candidateOptions = policy.resolveRequestOptions
					? await policy.resolveRequestOptions(candidate, request)
					: request.options;
				if (adapter.generate) {
					const response = await adapter.generate({
						...request,
						model: candidate.model,
						options: candidateOptions,
					});
					await response.result;
					this.recordSuccess(candidate.model);
					return { model: candidate.model, response };
				}
				const stream = await adapter.stream({
					...request,
					model: candidate.model,
					options: candidateOptions,
				});
				const response = { result: collectModelCallResult(stream) };
				await response.result;
				this.recordSuccess(candidate.model);
				return { model: candidate.model, response };
			} catch (error) {
				lastError = error;
				if (!isFallbackError(error, policy)) throw error;
				const cooldownMs = this.recordFailure(candidate.model, error, policy);
				const next = candidates[index + 1];
				if (next) {
					policy.onFallback?.({
						from: candidate.model,
						to: next.model,
						error,
						cooldownMs,
						attempt: index + 1,
					});
				}
			}
		}
		throw lastError ?? this.noCandidate(request.model);
	}

	private async executeStreamRoute(
		mode: "stream" | "streamSimple",
		request: ModelCallRequest,
		alternatives: readonly ModelRouteCandidate[],
		policy: ModelRoutePolicy,
		invoke: (candidate: ModelRouteCandidate, options: StreamOptions | undefined) => Promise<ModelStreamResponse>,
	): Promise<ModelRouteResult> {
		const candidates = this.resolve([{ model: request.model }, ...alternatives], policy, mode);
		if (candidates.length === 0) throw this.noCandidate(request.model);

		let lastError: unknown;
		for (let index = 0; index < candidates.length; index++) {
			const candidate = candidates[index]!;
			try {
				const candidateOptions = policy.resolveRequestOptions
					? await policy.resolveRequestOptions(candidate, request)
					: request.options;
				const source = await invoke(candidate, candidateOptions);
				const response = await prepareRoutedStream(candidate.model, source);
				this.recordSuccess(candidate.model);
				return { model: candidate.model, response };
			} catch (error) {
				lastError = error;
				if (!isFallbackError(error, policy)) throw error;
				const cooldownMs = this.recordFailure(candidate.model, error, policy);
				const next = candidates[index + 1];
				if (next) {
					policy.onFallback?.({
						from: candidate.model,
						to: next.model,
						error,
						cooldownMs,
						attempt: index + 1,
					});
				}
			}
		}
		throw lastError ?? this.noCandidate(request.model);
	}

	private recordSuccess(model: Model<Api>): void {
		this.#health.delete(candidateKey(model));
	}

	private recordFailure(model: Model<Api>, error: unknown, policy: ModelRoutePolicy): number {
		const key = candidateKey(model);
		const existing = this.#health.get(key);
		const now = this.#now();
		const honorRetryAfter = policy.honorRetryAfter ?? true;
		const retryAfterMs =
			honorRetryAfter && error instanceof AIError && typeof error.retryAfterMs === "number" && error.retryAfterMs > 0
				? error.retryAfterMs
				: 0;
		const configuredCooldownMs = Math.max(0, policy.cooldownMs ?? this.#defaultCooldownMs);
		const cooldownMs = Math.max(retryAfterMs, configuredCooldownMs);
		const cooldownUntil = cooldownMs > 0 ? now + cooldownMs : existing?.cooldownUntil;
		this.#health.set(key, {
			consecutiveFailures: (existing?.consecutiveFailures ?? 0) + 1,
			...(cooldownUntil !== undefined && cooldownUntil > now ? { cooldownUntil } : {}),
			...(error instanceof AIError ? { lastErrorCode: error.code } : {}),
		});
		return cooldownMs;
	}

	private noCandidate(model: Model<Api>): AIError {
		return new AIError(
			AI_ERROR_CODES.UNSUPPORTED_CAPABILITY,
			`No usable model route for ${model.provider}/${model.id}`,
			{
				provider: model.provider,
				modelId: model.id,
				metadata: { api: model.api },
			},
		);
	}
}

/**
 * Holds lifecycle-only events until a candidate either emits model output or
 * fails. This is the routing commit point: after output is visible, switching
 * providers would duplicate or splice one assistant response across models.
 */
async function prepareRoutedStream(model: Model<Api>, source: ModelStreamResponse): Promise<ModelStreamResponse> {
	const iterator = source.events[Symbol.asyncIterator]();
	const buffered: AssistantMessageEvent[] = [];
	observePromise(source.result);

	while (true) {
		let next: IteratorResult<AssistantMessageEvent>;
		try {
			next = await iterator.next();
		} catch (error) {
			await iterator.return?.();
			throw error;
		}
		if (next.done) {
			await iterator.return?.();
			throw new AIError(AI_ERROR_CODES.STREAM_PROTOCOL_FAILED, "Model stream ended without a terminal event", {
				provider: model.provider,
				modelId: model.id,
			});
		}

		const event = next.value;
		buffered.push(event);
		if (event.type === "error") {
			await iterator.return?.();
			throw event.failure
				? createAIErrorFromDetails(event.failure)
				: normalizeLegacyProviderError(new Error(event.error.errorMessage || "Model call failed"), model);
		}
		if (isRoutingCommitEvent(event)) return createCommittedResponse(model, source, iterator, buffered);
	}
}

function createCommittedResponse(
	model: Model<Api>,
	source: ModelStreamResponse,
	iterator: AsyncIterator<AssistantMessageEvent>,
	buffered: readonly AssistantMessageEvent[],
): ModelStreamResponse {
	const target = new LanguageModelStream();
	for (const event of buffered) target.push(event);
	void forwardCommittedEvents(model, iterator, target);
	return {
		events: target,
		result: target.result(),
		...(source.metadata ? { metadata: source.metadata } : {}),
	};
}

async function forwardCommittedEvents(
	model: Model<Api>,
	iterator: AsyncIterator<AssistantMessageEvent>,
	target: LanguageModelStream,
): Promise<void> {
	try {
		while (true) {
			const next = await iterator.next();
			if (next.done) break;
			target.push(next.value);
			if (next.value.type === "done") return;
			if (next.value.type === "error") {
				target.fail(
					next.value.failure
						? createAIErrorFromDetails(next.value.failure)
						: normalizeLegacyProviderError(
								new Error(next.value.error.errorMessage || "Model call failed"),
								model,
							),
				);
				return;
			}
		}
		failLanguageModelStream(
			target,
			model,
			new AIError(AI_ERROR_CODES.STREAM_PROTOCOL_FAILED, "Model stream ended without a terminal event", {
				provider: model.provider,
				modelId: model.id,
			}),
		);
	} catch (error) {
		failLanguageModelStream(target, model, error);
	} finally {
		await iterator.return?.();
	}
}

function observePromise<T>(promise: Promise<T>): void {
	void promise.catch(() => undefined);
}

function isRoutingCommitEvent(event: AssistantMessageEvent): boolean {
	return event.type !== "start" && event.type !== "error";
}

function isFallbackError(error: unknown, policy: ModelRoutePolicy): boolean {
	if (!(error instanceof AIError)) return false;
	if (policy.fallbackCodes?.includes(error.code)) return true;
	return policy.fallbackOnRetryable === true && error.retryable === true;
}
