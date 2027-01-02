import type {
	FetchedProviderModel,
	ModelCatalogMeta,
	ModelsConfigData,
	ModelsDiagnosticsSnapshot,
} from "../preload/api-types/models.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

/** 模型配置、探测、元数据检索、OAuth 与变更广播模块的 IPC 合同（ADR-0198）。 */
export const MODELS_CHANNELS = {
	GET: invokeChannel<[], ModelsConfigData>("vetta:models:get"),
	SET: invokeChannel<[config: ModelsConfigData], void>("vetta:models:set"),
	GET_DIAGNOSTICS: invokeChannel<[], ModelsDiagnosticsSnapshot>("vetta:models:get-diagnostics"),
	COPY_API_KEY: invokeChannel<[providerId: string], boolean>("vetta:models:copy-api-key"),
	PROBE: invokeChannel<[ref: { provider: string; model: string }], { ok: boolean; message?: string; error?: string }>(
		"vetta:models:probe",
	),
	FETCH_PROVIDER_MODELS: invokeChannel<[providerName: string], { models: FetchedProviderModel[]; error?: string }>(
		"vetta:models:fetch-provider-models",
	),
	LOOKUP_MODEL_METADATA: invokeChannel<[modelId: string], ModelCatalogMeta | null>(
		"vetta:models:lookup-model-metadata",
	),
	OAUTH_LOGIN: invokeChannel<[providerId: string], { ok: boolean; cancelled?: boolean; error?: string }>(
		"vetta:models:oauth-login",
	),
	OAUTH_LOGOUT: invokeChannel<[providerId: string], void>("vetta:models:oauth-logout"),
	OAUTH_STATUS: invokeChannel<[], { grok: boolean }>("vetta:models:oauth-status"),
	OAUTH_CANCEL: invokeChannel<[], void>("vetta:models:oauth-cancel"),
	OAUTH_DEVICE: eventChannel<[info: { url: string; userCode: string }]>("vetta:models:oauth-device"),
	CHANGED: eventChannel<[event: { providerIds: string[] }]>("vetta:models:changed"),
	PRESETS_UPDATED: eventChannel("vetta:models:presets-updated"),
} as const;
