import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import {
	type HelperPermissions,
	ONBOARDING_CHANNELS,
	type OnboardingBridge,
	type OnboardingPaneKind,
} from "../shared/onboarding-ipc.js";
import { invokeIpc, onIpc } from "./apis/helper.js";

// i18n 通道字面量（与 src/main/ipc/i18n.ts 一致）。
const I18N_GET_INITIAL = "vetta:i18n:get-initial-language";
const I18N_LANGUAGE_CHANGED = "vetta:i18n:language-changed";

// preload 求值期同步取主进程当前语言，供引导窗 i18n 首帧前读取。
// get-initial 返回 { preference, language }；引导窗只需要解析后的 language。
function readInitialLanguage(): string {
	const raw = ipcRenderer.sendSync(I18N_GET_INITIAL) as unknown;
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		const language = (raw as { language?: unknown }).language;
		if (typeof language === "string" && language.length > 0) return language;
	}
	if (typeof raw === "string" && raw.length > 0 && raw !== "system") return raw;
	return "en";
}

function languageFromChangedPayload(payload: unknown): string {
	if (payload && typeof payload === "object" && !Array.isArray(payload)) {
		const language = (payload as { language?: unknown }).language;
		if (typeof language === "string" && language.length > 0) return language;
	}
	if (typeof payload === "string" && payload.length > 0 && payload !== "system") return payload;
	return "en";
}

const initialLanguage = readInitialLanguage();

const api: OnboardingBridge = {
	initialLanguage,
	checkPermissions(): Promise<HelperPermissions> {
		return invokeIpc(ipcRenderer, ONBOARDING_CHANNELS.CHECK_PERMISSIONS);
	},
	requestPermissions(): Promise<HelperPermissions> {
		return invokeIpc(ipcRenderer, ONBOARDING_CHANNELS.REQUEST_PERMISSIONS);
	},
	openPane(kind: OnboardingPaneKind): Promise<void> {
		return invokeIpc(ipcRenderer, ONBOARDING_CHANNELS.OPEN_PANE, kind);
	},
	startDrag(): void {
		ipcRenderer.send(ONBOARDING_CHANNELS.START_DRAG);
	},
	close(): Promise<void> {
		return invokeIpc(ipcRenderer, ONBOARDING_CHANNELS.CLOSE);
	},
	onPermissionsUpdated(handler: (perms: HelperPermissions) => void): () => void {
		return onIpc(ipcRenderer, ONBOARDING_CHANNELS.PERMISSIONS_UPDATED, handler);
	},
	onDragError(handler: () => void): () => void {
		return onIpc(ipcRenderer, ONBOARDING_CHANNELS.DRAG_ERROR, handler);
	},
	onLanguageChanged(handler: (lang: string) => void): () => void {
		const listener = (_event: IpcRendererEvent, payload: unknown) => {
			handler(languageFromChangedPayload(payload));
		};
		ipcRenderer.on(I18N_LANGUAGE_CHANGED, listener);
		return () => ipcRenderer.removeListener(I18N_LANGUAGE_CHANGED, listener);
	},
};

contextBridge.exposeInMainWorld("vettaOnboarding", api);
