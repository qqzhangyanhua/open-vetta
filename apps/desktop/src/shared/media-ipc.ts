import type { MediaProviderDescriptor } from "@vetta-org/capability-sdk";
import type {
	AudioMetadata,
	CustomImageModelsRequest,
	CustomImageModelsResult,
	CustomImageProviderInput,
	CustomImageProviderSummary,
} from "../preload/api-types/media.js";
import { invokeChannel } from "./ipc-contract.js";

/** 媒体 Provider、自定义生图服务与音频元数据模块的 IPC 合同（ADR-0198）。 */
export const MEDIA_CHANNELS = {
	LIST_PROVIDERS: invokeChannel<[], MediaProviderDescriptor[]>("vetta:media:list-providers"),
	AUDIO_METADATA: invokeChannel<[filePath: string], AudioMetadata>("vetta:media:audio-metadata"),
	CUSTOM_PROVIDERS_LIST: invokeChannel<[], CustomImageProviderSummary[]>("vetta:media:custom-image-providers:list"),
	CUSTOM_PROVIDERS_SAVE: invokeChannel<[input: CustomImageProviderInput], CustomImageProviderSummary>(
		"vetta:media:custom-image-providers:save",
	),
	CUSTOM_PROVIDERS_REMOVE: invokeChannel<[id: string], void>("vetta:media:custom-image-providers:remove"),
	CUSTOM_PROVIDERS_FETCH_MODELS: invokeChannel<[request: CustomImageModelsRequest], CustomImageModelsResult>(
		"vetta:media:custom-image-providers:fetch-models",
	),
} as const;
