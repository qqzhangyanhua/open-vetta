import { AI_ERROR_CODES, type Api, type Context, getAIErrorDetails, isAIError } from "../protocol/index.js";
import { projectLanguageModelSimpleAdapter } from "../providers/legacy-adapter-stream.js";
import type { Model, SimpleStreamOptions } from "../types.js";
import { AssistantMessageEventStream } from "../utils/event-stream.js";
import type { AdapterRegistry } from "./adapter-registry.js";
import { adaptLegacyAssistantMessageStream, createCompatibilityErrorMessage } from "./language-model-adapter.js";
import { normalizeLegacyProviderError } from "./legacy-error-classifier.js";
import type { ModelAdapterLookup, ModelRouteCandidate, ModelRoutePolicy, ModelRouter } from "./model-router.js";

export type SimpleStreamFunction = (
	model: Model<Api>,
	context: Context,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

export interface CreateRegistrySimpleStreamOptions {
	readonly fallback?: SimpleStreamFunction;
	readonly shouldUseAdapter?: (model: Model<Api>) => boolean;
}

export interface CreateRoutedSimpleStreamOptions {
	readonly resolveAlternatives?: (
		model: Model<Api>,
		context: Context,
		options?: SimpleStreamOptions,
	) => readonly ModelRouteCandidate[];
	readonly policy?: ModelRoutePolicy;
	readonly fallback?: SimpleStreamFunction;
}

/** Creates an isolated simple-stream entry point backed by the supplied registry. */
export function createRegistrySimpleStream(
	registry: AdapterRegistry,
	configuration: CreateRegistrySimpleStreamOptions = {},
): SimpleStreamFunction {
	return (model, context, streamOptions) => {
		const adapter = registry.get(model.api);
		if (adapter?.streamSimple && (configuration.shouldUseAdapter?.(model) ?? true)) {
			return projectLanguageModelSimpleAdapter(adapter, model, context, streamOptions);
		}
		if (configuration.fallback) return configuration.fallback(model, context, streamOptions);
		throw new Error(`No simple-stream Adapter registered for API: ${model.api}`);
	};
}

export type AsyncOrSyncSimpleStreamFunction = (
	model: Model<Api>,
	context: Context,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

/**
 * Adapts any host-provided `SimpleStreamFunction` (including wrapped streams such as
 * loopback session affinity or observation middleware) so it can be routed by `ModelRouter`
 * without duplicating commit-point buffering or cooldown logic.
 */
export function createSimpleStreamAdapterLookup(streamFn: AsyncOrSyncSimpleStreamFunction): ModelAdapterLookup {
	return {
		get(api) {
			const invoke = async (request: {
				readonly model: Model<Api>;
				readonly context: Context;
				readonly options?: SimpleStreamOptions;
			}) => {
				let source: AssistantMessageEventStream;
				try {
					source = await streamFn(request.model, request.context, request.options);
				} catch (error) {
					throw normalizeLegacyProviderError(error, request.model);
				}
				return adaptLegacyAssistantMessageStream(source, request.model);
			};
			return {
				api,
				stream: invoke,
				streamSimple: invoke,
			};
		},
	};
}

/**
 * Bridges `ModelRouter.streamSimple` to the synchronous `SimpleStreamFunction` contract
 * consumed by `AgentEngine` and runtime turn engines.
 */
export function createRoutedSimpleStream(
	router: ModelRouter,
	configuration: CreateRoutedSimpleStreamOptions = {},
): SimpleStreamFunction {
	return (model, context, streamOptions) => {
		const alternatives = configuration.resolveAlternatives?.(model, context, streamOptions) ?? [];
		const candidates = router.resolve([{ model }, ...alternatives], configuration.policy, "streamSimple");
		if (candidates.length === 0 && configuration.fallback) {
			return configuration.fallback(model, context, streamOptions);
		}
		const target = new AssistantMessageEventStream();
		void forwardRoutedSimpleStream(router, model, context, streamOptions, alternatives, configuration.policy, target);
		return target;
	};
}

async function forwardRoutedSimpleStream(
	router: ModelRouter,
	model: Model<Api>,
	context: Context,
	options: SimpleStreamOptions | undefined,
	alternatives: readonly ModelRouteCandidate[],
	policy: ModelRoutePolicy | undefined,
	target: AssistantMessageEventStream,
): Promise<void> {
	try {
		const routed = await router.streamSimple({ model, context, options }, alternatives, policy);
		for await (const event of routed.response.events) target.push(event);
	} catch (error) {
		const reason = isAIError(error) && error.code === AI_ERROR_CODES.ABORTED ? "aborted" : "error";
		target.push({
			type: "error",
			reason,
			error: createCompatibilityErrorMessage(model, error, reason),
			...(isAIError(error) ? { failure: getAIErrorDetails(error) } : {}),
		});
	}
}
