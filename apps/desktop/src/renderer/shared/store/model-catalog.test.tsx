// @vitest-environment jsdom

import type { ModelsConfigData } from "@preload/api";
import { act, renderHook, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useModelOptions } from "../components/ModelSelect/useModelOptions";
import { useModelCatalogSync } from "../hooks/useModelCatalogSync";
import { localModelsConfigAtom, modelCatalog } from "./model-catalog";

function localCatalog(...modelIds: string[]): ModelsConfigData {
	return {
		providers: {
			local: {
				api: "openai-completions",
				baseUrl: "http://127.0.0.1:11434/v1",
				models: modelIds.map((id) => ({ id, name: id })),
			},
		},
	};
}

let currentConfig: ModelsConfigData = localCatalog("qwen-old");
let getCount = 0;
let fetchRemoteCount = 0;

beforeEach(() => {
	vi.stubEnv("VETTA_CLOUD_ENABLED", "true");
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.setSystemTime(new Date("2026-08-20T00:00:00Z"));
	currentConfig = localCatalog("qwen-old");
	getCount = 0;
	fetchRemoteCount = 0;
	Object.defineProperty(window, "vetta", {
		configurable: true,
		writable: true,
		value: {
			models: {
				get: async () => {
					getCount += 1;
					return currentConfig;
				},
				fetchRemote: async () => {
					fetchRemoteCount += 1;
					return [];
				},
			},
		},
	});
	getDefaultStore().set(localModelsConfigAtom, null);
	modelCatalog.reset();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe("模型目录与选择器的同步", () => {
	it("挂载后展示本地 models.json 中的模型", async () => {
		const { result } = renderHook(() => useModelOptions());
		await waitFor(() => expect(result.current.options.map((o) => o.modelId)).toEqual(["qwen-old"]));
	});

	it("本地配置变更后，已挂载的选择器无需重启即可看到（focus + TTL 过期重拉）", async () => {
		const { result } = renderHook(() => {
			useModelCatalogSync();
			return useModelOptions();
		});
		await waitFor(() => expect(result.current.options.map((o) => o.modelId)).toEqual(["qwen-old"]));

		currentConfig = localCatalog("qwen-new");

		vi.setSystemTime(new Date("2026-08-20T00:02:00Z"));
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
			await Promise.resolve();
		});

		await waitFor(() => expect(result.current.options.map((o) => o.modelId)).toEqual(["qwen-new"]));
	});

	it("TTL 内重复 focus 不会反复拉取配置", async () => {
		renderHook(() => {
			useModelCatalogSync();
			return useModelOptions();
		});
		await waitFor(() => expect(getCount).toBe(1));

		await act(async () => {
			window.dispatchEvent(new Event("focus"));
			window.dispatchEvent(new Event("focus"));
			await Promise.resolve();
		});
		expect(getCount).toBe(1);
	});

	it("多个选择器同时挂载只触发一次拉取", async () => {
		renderHook(() => {
			useModelOptions();
			useModelOptions();
			return useModelOptions();
		});
		await waitFor(() => expect(getCount).toBe(1));
	});

	it("配置为空时清掉可选模型", async () => {
		currentConfig = { providers: {} };
		const { result } = renderHook(() => useModelOptions());
		await waitFor(() => expect(getCount).toBe(1));
		expect(result.current.options).toEqual([]);
	});

	it("lite 构建窗口重新获得焦点时不请求远程目录", async () => {
		vi.stubEnv("VETTA_CLOUD_ENABLED", "false");
		modelCatalog.reset();
		renderHook(() => {
			useModelCatalogSync();
			return useModelOptions();
		});
		await waitFor(() => expect(getCount).toBe(1));
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
			await Promise.resolve();
		});
		expect(fetchRemoteCount).toBe(0);
	});
});
