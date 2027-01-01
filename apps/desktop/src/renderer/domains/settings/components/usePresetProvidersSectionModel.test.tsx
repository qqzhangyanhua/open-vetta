// @vitest-environment jsdom

import type { ModelsConfigData, PresetProviderInfo } from "@preload/api.js";
import { confirmDialogAtom } from "@shared/store/atoms";
import { act, renderHook, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GROK_PRESET_PROVIDER_ID } from "../../../../shared/grok-oauth.js";
import { usePresetProvidersSectionModel } from "./usePresetProvidersSectionModel";

vi.mock("react-i18next", () => {
	// 引用要稳定：t 每次渲染都换新，目录加载的 effect 会反复重跑。
	const translation = { t: (key: string) => key, i18n: { language: "zh-CN" } };
	return { useTranslation: () => translation };
});

vi.mock("@shared/store/toast-atoms", () => ({ showToast: vi.fn() }));

interface ModelsApiMock {
	listPresets: ReturnType<typeof vi.fn>;
	onPresetsUpdated: ReturnType<typeof vi.fn>;
	oauthStatus: ReturnType<typeof vi.fn>;
	loginOAuth: ReturnType<typeof vi.fn>;
	logoutOAuth: ReturnType<typeof vi.fn>;
	cancelOAuth: ReturnType<typeof vi.fn>;
	onOAuthDevice: ReturnType<typeof vi.fn>;
	copyApiKey: ReturnType<typeof vi.fn>;
	refreshPresetCatalog: ReturnType<typeof vi.fn>;
	refreshPresetModels: ReturnType<typeof vi.fn>;
}

function grokPreset(): PresetProviderInfo {
	return {
		id: GROK_PRESET_PROVIDER_ID,
		displayName: "Grok",
		api: "openai-completions",
		baseUrl: "https://api.x.ai/v1",
		icon: "grok",
		catalogModels: [],
	};
}

const deepseekPreset: PresetProviderInfo = {
	id: "deepseek",
	displayName: "DeepSeek",
	api: "openai-completions-deepseek",
	baseUrl: "https://api.deepseek.com",
	icon: "deepseek",
	catalogModels: [],
};

const magpiePreset: PresetProviderInfo = {
	id: "magpie",
	displayName: "Magpie",
	api: "openai-completions",
	baseUrl: "http://127.0.0.1:3425/v1",
	icon: "magpie",
	managedBy: "magpie",
	catalogModels: [],
};

function mockModels(overrides: Partial<ModelsApiMock> = {}): ModelsApiMock {
	const models: ModelsApiMock = {
		listPresets: vi.fn(async () => ({ providers: [grokPreset()], catalogSource: "live" as const })),
		onPresetsUpdated: vi.fn(() => () => undefined),
		oauthStatus: vi.fn(async () => ({ grok: false })),
		loginOAuth: vi.fn(async () => ({ ok: true })),
		logoutOAuth: vi.fn(async () => undefined),
		cancelOAuth: vi.fn(async () => undefined),
		onOAuthDevice: vi.fn(() => () => undefined),
		copyApiKey: vi.fn(async () => false),
		refreshPresetCatalog: vi.fn(async () => ({ ok: true, elapsedMs: 1, modelCount: 0 })),
		refreshPresetModels: vi.fn(async () => ({ models: [] })),
		...overrides,
	};
	window.vetta = { models, auth: { openExternal: vi.fn(async () => undefined) } } as unknown as typeof window.vetta;
	return models;
}

/** Signed-in accounts as the main process holds them, so a logout is only visible when it names the right provider. */
function mockSignedInGrok(): Set<string> {
	const signedIn = new Set<string>([GROK_PRESET_PROVIDER_ID]);
	mockModels({
		oauthStatus: vi.fn(async () => ({ grok: signedIn.has(GROK_PRESET_PROVIDER_ID) })),
		logoutOAuth: vi.fn(async (providerId: string) => {
			signedIn.delete(providerId);
		}),
	});
	return signedIn;
}

function grokConfig(): ModelsConfigData {
	return {
		providers: {
			grok: {
				source: "template",
				templateId: "grok",
				api: "openai-completions",
				baseUrl: "https://api.x.ai/v1",
				models: [],
			},
		},
	};
}

afterEach(() => {
	getDefaultStore().set(confirmDialogAtom, null);
	vi.restoreAllMocks();
});

describe("usePresetProvidersSectionModel SuperGrok login", () => {
	it("shows the device code then marks Grok signed in after SuperGrok authorizes", async () => {
		let resolveLogin: ((result: { ok: boolean }) => void) | undefined;
		let reportDevice: ((info: { url: string; userCode: string }) => void) | undefined;
		mockModels({
			loginOAuth: vi.fn(
				() =>
					new Promise<{ ok: boolean }>((resolve) => {
						resolveLogin = resolve;
					}),
			),
			onOAuthDevice: vi.fn((handler: (info: { url: string; userCode: string }) => void) => {
				reportDevice = handler;
				return () => undefined;
			}),
		});
		const { result } = renderHook(() =>
			usePresetProvidersSectionModel({ config: { providers: {} }, saveConfig: vi.fn(async () => undefined) }),
		);
		await waitFor(() => expect(result.current.loading).toBe(false));
		expect(result.current.grokLoggedIn).toBe(false);

		act(() => {
			void result.current.onGrokLogin();
		});
		await waitFor(() => expect(result.current.grokDialog.open).toBe(true));
		act(() => {
			reportDevice?.({ url: "https://accounts.x.ai/oauth2/device", userCode: "WXYZ-9876" });
		});
		expect(result.current.grokDialog.userCode).toBe("WXYZ-9876");

		await act(async () => {
			resolveLogin?.({ ok: true });
		});
		await waitFor(() => expect(result.current.grokLoggedIn).toBe(true));
		expect(result.current.grokDialog.open).toBe(false);
	});

	it("cancels an in-flight SuperGrok login from the dialog", async () => {
		let settleLogin: ((result: { ok: boolean; cancelled: boolean }) => void) | undefined;
		mockModels({
			loginOAuth: vi.fn(
				() =>
					new Promise<{ ok: boolean; cancelled: boolean }>((resolve) => {
						settleLogin = resolve;
					}),
			),
			cancelOAuth: vi.fn(async () => settleLogin?.({ ok: false, cancelled: true })),
		});
		const { result } = renderHook(() =>
			usePresetProvidersSectionModel({ config: { providers: {} }, saveConfig: vi.fn(async () => undefined) }),
		);
		await waitFor(() => expect(result.current.loading).toBe(false));
		act(() => {
			void result.current.onGrokLogin();
		});
		await waitFor(() => expect(result.current.grokDialog.open).toBe(true));
		act(() => {
			result.current.onGrokDialogCancel();
		});
		expect(result.current.grokDialog.open).toBe(false);

		// Only a cancel that reached the main process settles the login first, so a later browser approval is ignored.
		await act(async () => {
			settleLogin?.({ ok: true, cancelled: false });
		});
		expect(result.current.grokLoggedIn).toBe(false);
		expect(result.current.grokBusy).toBe(false);
		expect(result.current.grokDialog.open).toBe(false);
	});

	it("signs out SuperGrok from the preset row", async () => {
		const signedIn = mockSignedInGrok();
		const { result } = renderHook(() =>
			usePresetProvidersSectionModel({ config: grokConfig(), saveConfig: vi.fn(async () => undefined) }),
		);
		await waitFor(() => expect(result.current.grokLoggedIn).toBe(true));
		await act(async () => {
			await result.current.onGrokLogout();
		});
		expect(result.current.grokLoggedIn).toBe(false);
		expect([...signedIn]).toEqual([]);
	});

	it("logs out SuperGrok when the Grok preset is removed", async () => {
		const signedIn = mockSignedInGrok();
		const saved: ModelsConfigData[] = [];
		const saveConfig = async (next: ModelsConfigData) => {
			saved.push(next);
		};
		const { result } = renderHook(() => usePresetProvidersSectionModel({ config: grokConfig(), saveConfig }));
		await waitFor(() => expect(result.current.grokLoggedIn).toBe(true));
		const grokRow = result.current.rows.find((row) => row.id === GROK_PRESET_PROVIDER_ID);
		expect(grokRow).toBeDefined();
		if (!grokRow) throw new Error("expected Grok preset row");
		await act(async () => {
			await result.current.onRemove(grokRow);
		});
		const confirmation = getDefaultStore().get(confirmDialogAtom);
		expect(confirmation?.title).toBeTruthy();
		await act(async () => {
			confirmation?.onConfirm(false);
		});
		expect([...signedIn]).toEqual([]);
		expect(result.current.grokLoggedIn).toBe(false);
		expect(saved).toEqual([{ providers: {} }]);
	});
});

describe("预设服务商启用", () => {
	it("改 key 重新启用时保留用户手加的请求头", async () => {
		mockModels({
			listPresets: vi.fn(async () => ({ providers: [deepseekPreset, magpiePreset], catalogSource: "live" as const })),
			refreshPresetModels: vi.fn(async () => ({ models: [{ id: "deepseek-chat" }] })),
		});
		const saved: ModelsConfigData[] = [];
		const saveConfig = async (next: ModelsConfigData) => {
			saved.push(next);
		};
		const config: ModelsConfigData = {
			providers: {
				deepseek: { source: "template", templateId: "deepseek", apiKey: "old", headers: { "X-Trace": "1" } },
			},
		};
		const { result } = renderHook(() => usePresetProvidersSectionModel({ config, saveConfig }));
		await waitFor(() => expect(result.current.rows.some((row) => row.id === "deepseek")).toBe(true));
		act(() => result.current.onDraftKeyChange("deepseek", "sk-new"));
		const row = result.current.rows.find((item) => item.id === "deepseek");
		if (!row) throw new Error("missing deepseek row");
		await act(async () => {
			await result.current.onAdopt(row);
		});
		expect(saved).toHaveLength(1);
		expect(saved[0]?.providers.deepseek).toMatchObject({
			apiKey: "sk-new",
			headers: { "X-Trace": "1" },
		});
	});

	it("Magpie 写进来的条目算已接入并展示它的模型,同名的自建条目不算", async () => {
		mockModels({
			listPresets: vi.fn(async () => ({ providers: [deepseekPreset, magpiePreset], catalogSource: "live" as const })),
			refreshPresetModels: vi.fn(async () => ({ models: [{ id: "deepseek-chat" }] })),
		});
		const saveConfig = vi.fn(async (_next: ModelsConfigData) => {});
		const connected: ModelsConfigData = {
			providers: { magpie: { source: "magpie", apiKey: "***", models: [{ id: "codex/gpt-6.1-sol" }] } },
		};
		const { result, rerender } = renderHook(({ config }) => usePresetProvidersSectionModel({ config, saveConfig }), {
			initialProps: { config: connected },
		});
		await waitFor(() => expect(result.current.rows.some((row) => row.id === "magpie")).toBe(true));
		expect(result.current.rows.find((row) => row.id === "magpie")).toMatchObject({
			managedBy: "magpie",
			adopted: true,
			models: [{ id: "codex/gpt-6.1-sol" }],
		});

		rerender({ config: { providers: { magpie: { baseUrl: "http://127.0.0.1:3425/v1", models: [{ id: "x" }] } } } });
		expect(result.current.rows.find((row) => row.id === "magpie")).toMatchObject({ adopted: false, models: [] });
	});

	it("折叠中的预设服务商跳过模型行映射，展开后才生成 modelRows", async () => {
		const saveConfig = vi.fn(async (_next: ModelsConfigData) => {});
		const config: ModelsConfigData = {
			providers: {
				deepseek: {
					source: "template",
					templateId: "deepseek",
					apiKey: "sk-1",
					models: [
						{ id: "deepseek-chat", name: "DeepSeek Chat" },
						{ id: "deepseek-reasoner", name: "DeepSeek Reasoner", reasoning: true },
					],
				},
			},
		};
		const { result } = renderHook(() => usePresetProvidersSectionModel({ config, saveConfig }));
		await waitFor(() => expect(result.current.rows.some((row) => row.id === "deepseek")).toBe(true));

		const collapsed = result.current.rows.find((row) => row.id === "deepseek");
		expect(collapsed?.models).toHaveLength(2);
		expect(collapsed?.isExpanded).toBe(false);
		expect(collapsed?.modelRows).toEqual([]);

		act(() => {
			if (collapsed) result.current.onToggleExpanded(collapsed);
		});

		const expanded = result.current.rows.find((row) => row.id === "deepseek");
		expect(expanded?.isExpanded).toBe(true);
		expect(expanded?.modelRows).toHaveLength(2);
		expect(expanded?.modelRows[1]).toMatchObject({ id: "deepseek-reasoner", hasReasoning: true });
	});
});
