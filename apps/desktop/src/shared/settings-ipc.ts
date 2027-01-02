import type { Transport } from "@vetta/ai";
import type { PresetError, PresetModelsResult, PresetProvidersResult } from "../preload/api-types/models.js";
import { invokeChannel } from "./ipc-contract.js";

export interface PresetCatalogRefreshResult {
	ok: boolean;
	error?: PresetError;
	elapsedMs: number;
	modelCount: number;
}

export interface MagpieHandoverNotice {
	defaultModelCleared: boolean;
	noProvidersLeft: boolean;
}

/** 设置与预设模型目录模块的 IPC 合同（ADR-0198）。 */
export const SETTINGS_CHANNELS = {
	GET_MODEL_TRANSPORT: invokeChannel<[], Transport>("vetta:settings:get-model-transport"),
	SET_MODEL_TRANSPORT: invokeChannel<[transport: Transport], Transport>("vetta:settings:set-model-transport"),
	LIST_PRESETS: invokeChannel<[], PresetProvidersResult>("vetta:models:list-presets"),
	REFRESH_PRESET_MODELS: invokeChannel<[providerId: string, apiKey?: string, baseUrl?: string], PresetModelsResult>(
		"vetta:models:refresh-preset-models",
	),
	REFRESH_PRESET_CATALOG: invokeChannel<[], PresetCatalogRefreshResult>("vetta:models:refresh-preset-catalog"),
	TAKE_MAGPIE_HANDOVER_NOTICE: invokeChannel<[], MagpieHandoverNotice | null>(
		"vetta:models:take-magpie-handover-notice",
	),
} as const;
