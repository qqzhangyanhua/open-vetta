import type { MediaProviderDescriptor } from "@vetta-org/capability-sdk";
import { parseFile } from "music-metadata";
import type {
	AudioMetadata,
	CustomImageModel,
	CustomImageModelsRequest,
	CustomImageModelsResult,
	CustomImageProviderInput,
	CustomImageProviderSummary,
} from "../../preload/api-types/media.js";
import { MEDIA_CHANNELS } from "../../shared/media-ipc.js";
import { getDesktopMediaRuntime } from "../capabilities/media-providers.js";
import { assertPathReadableForPreview } from "./fs.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

function parseCustomImageModel(value: unknown): CustomImageModel {
	if (typeof value !== "object" || value === null) throw new Error("Invalid custom image model");
	const raw = value as Record<string, unknown>;
	if (typeof raw.id !== "string") throw new Error("Invalid custom image model");
	return {
		id: raw.id,
		supportsTextToImage: raw.supportsTextToImage === true,
		supportsImageToImage: raw.supportsImageToImage === true,
	};
}

function parseCustomImageModelsRequest(value: unknown): CustomImageModelsRequest {
	if (typeof value !== "object" || value === null) throw new Error("Invalid image models request");
	const raw = value as Record<string, unknown>;
	if (typeof raw.baseUrl !== "string") throw new Error("Invalid image models request");
	return {
		...(typeof raw.id === "string" ? { id: raw.id } : {}),
		baseUrl: raw.baseUrl,
		...(typeof raw.apiKey === "string" ? { apiKey: raw.apiKey } : {}),
	};
}

function parseCustomImageProviderInput(value: unknown): CustomImageProviderInput {
	if (typeof value !== "object" || value === null) throw new Error("Invalid custom image provider");
	const raw = value as Record<string, unknown>;
	if (typeof raw.name !== "string" || typeof raw.baseUrl !== "string" || !Array.isArray(raw.models)) {
		throw new Error("Invalid custom image provider");
	}
	return {
		...(typeof raw.id === "string" ? { id: raw.id } : {}),
		name: raw.name,
		baseUrl: raw.baseUrl,
		models: raw.models.map(parseCustomImageModel),
		...(typeof raw.apiKey === "string" ? { apiKey: raw.apiKey } : {}),
	};
}

/**
 * 音频元数据解析（黑胶播放器，见 CONTEXT.md「黑胶播放器」）：
 * 内嵌封面（ID3 APIC / FLAC picture）+ 标题/艺术家。在主进程解析，
 * 渲染进程只拿到一张小封面 DataURL 而非整个音频文件。
 */
export function registerMediaIpc(): () => void {
	return composeDisposers(
		handleIpc(MEDIA_CHANNELS.LIST_PROVIDERS, (): MediaProviderDescriptor[] => {
			try {
				return getDesktopMediaRuntime().providers.listProviders();
			} catch {
				return [];
			}
		}),
		handleIpc(MEDIA_CHANNELS.CUSTOM_PROVIDERS_LIST, (): CustomImageProviderSummary[] => {
			try {
				return getDesktopMediaRuntime().customImageProviders.list();
			} catch {
				return [];
			}
		}),
		handleIpc(MEDIA_CHANNELS.CUSTOM_PROVIDERS_SAVE, (_event, input): CustomImageProviderSummary => {
			return getDesktopMediaRuntime().customImageProviders.save(parseCustomImageProviderInput(input));
		}),
		handleIpc(MEDIA_CHANNELS.CUSTOM_PROVIDERS_REMOVE, (_event, id): void => {
			if (typeof id !== "string" || id.length === 0) throw new Error("Invalid id");
			getDesktopMediaRuntime().customImageProviders.remove(id);
		}),
		handleIpc(
			MEDIA_CHANNELS.CUSTOM_PROVIDERS_FETCH_MODELS,
			(_event, request): Promise<CustomImageModelsResult> =>
				getDesktopMediaRuntime().customImageProviders.fetchModels(parseCustomImageModelsRequest(request)),
		),
		handleIpc(MEDIA_CHANNELS.AUDIO_METADATA, async (_event, filePath): Promise<AudioMetadata> => {
			if (typeof filePath !== "string" || filePath.trim().length === 0) {
				throw new Error("Invalid filePath");
			}
			assertPathReadableForPreview(filePath);
			try {
				// duration 留给 <audio> 元素自己上报，跳过可避免部分格式的全文件扫描
				const metadata = await parseFile(filePath, { duration: false });
				const picture = metadata.common.picture?.[0];
				return {
					title: metadata.common.title ?? undefined,
					artist: metadata.common.artist ?? undefined,
					coverDataUrl: picture
						? `data:${picture.format};base64,${Buffer.from(picture.data).toString("base64")}`
						: undefined,
				};
			} catch {
				// 解析失败不阻断播放：渲染端降级为纯 CSS 盘面 + 文件名
				return {};
			}
		}),
	);
}
