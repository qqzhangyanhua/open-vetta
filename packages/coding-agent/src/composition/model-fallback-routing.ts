import type { StreamFn } from "@vetta/agent-core";
import {
	type Api,
	createRoutedSimpleStream,
	createSimpleStreamAdapterLookup,
	type Model,
	type ModelRouteCandidate,
	ModelRouter,
	streamSimple,
} from "@vetta/ai";
import { parseModelPattern } from "../models/selection/model-pattern.js";
import type { CodingAgentRuntimeModelSource } from "../runtime-contracts/model-runtime.js";
import type { CodingAgentRuntimeHostModelSettings } from "./contracts/runtime-host.js";

/** Default minimum cooldown window when a provider returns a retryable failure without `retryAfterMs`. */
const DEFAULT_FALLBACK_COOLDOWN_MS = 15_000;

export interface CodingAgentFallbackRoutingOptions {
	readonly streamFn?: StreamFn;
	readonly modelRegistry: CodingAgentRuntimeModelSource;
	readonly runtimeHostModelSettings?: CodingAgentRuntimeHostModelSettings;
	readonly defaultCooldownMs?: number;
}

/**
 * Resolves configured `fallbackModels` patterns against the models currently available in
 * `modelRegistry`, excluding the active primary model and deduplicating entries.
 */
export function resolveFallbackModelCandidates(
	primary: Model<Api>,
	patterns: readonly string[] | undefined,
	availableModels: readonly Model<Api>[],
): ModelRouteCandidate[] {
	if (!patterns || patterns.length === 0 || availableModels.length === 0) return [];
	const seen = new Set<string>([`${primary.provider}/${primary.id}`]);
	const candidates: ModelRouteCandidate[] = [];
	for (const rawPattern of patterns) {
		const pattern = rawPattern.trim();
		if (!pattern) continue;
		const parsed = parseModelPattern(pattern, availableModels, { allowInvalidThinkingLevelFallback: false });
		const resolved = parsed.model;
		if (!resolved) continue;
		const key = `${resolved.provider}/${resolved.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		candidates.push({ model: resolved, reason: `fallback:${pattern}` });
	}
	return candidates;
}

/**
 * Wraps the resolved composition stream function with `ModelRouter` fallback & cooldown routing
 * whenever `runtimeHostModelSettings.getFallbackModels()` yields at least one available backup model.
 *
 * When no fallback models are configured, calls pass directly through to `streamFn` with zero overhead.
 */
export function withFallbackModelRouting(options: CodingAgentFallbackRoutingOptions): StreamFn | undefined {
	const settings = options.runtimeHostModelSettings;
	if (!settings?.getFallbackModels) return options.streamFn;

	const downstream: StreamFn = options.streamFn ?? streamSimple;
	const router = new ModelRouter(createSimpleStreamAdapterLookup(downstream), {
		defaultCooldownMs: options.defaultCooldownMs ?? DEFAULT_FALLBACK_COOLDOWN_MS,
	});
	const routedSimple = createRoutedSimpleStream(router, {
		resolveAlternatives: (primary) =>
			resolveFallbackModelCandidates(primary, settings.getFallbackModels?.(), options.modelRegistry.getAvailable()),
		policy: {
			fallbackOnRetryable: true,
			honorRetryAfter: true,
			resolveRequestOptions: async (candidate, request) => {
				if (candidate.model.provider === request.model.provider) return request.options;
				const apiKey = await options.modelRegistry.getApiKey(candidate.model);
				return { ...request.options, apiKey };
			},
		},
	});

	return (model, context, streamOptions) => {
		const patterns = settings.getFallbackModels?.();
		if (!patterns || patterns.length === 0) {
			return downstream(model, context, streamOptions);
		}
		const alternatives = resolveFallbackModelCandidates(model, patterns, options.modelRegistry.getAvailable());
		if (alternatives.length === 0) {
			return downstream(model, context, streamOptions);
		}
		return routedSimple(model, context, streamOptions);
	};
}
