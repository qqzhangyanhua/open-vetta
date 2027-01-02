// Vetta Computer Use 授权引导窗主进程 <-> 渲染进程 IPC 契约（ADR-0198）。
// 各 preload 入口已由 vite.preload.config.ts 单独内联打包（inlineDynamicImports: true），
// 可直接共享本文件中的通道声明。

import { eventChannel, invokeChannel } from "./ipc-contract.js";

export interface HelperPermissions {
	accessibility: boolean;
	screenRecording: boolean;
}

export type OnboardingPaneKind = "accessibility" | "screen-recording";

export const ONBOARDING_CHANNELS = {
	// onboarding renderer → main invoke
	CHECK_PERMISSIONS: invokeChannel<[], HelperPermissions>("vetta:onboarding:check-permissions"),
	REQUEST_PERMISSIONS: invokeChannel<[], HelperPermissions>("vetta:onboarding:request-permissions"),
	OPEN_PANE: invokeChannel<[kind: OnboardingPaneKind], void>("vetta:permissions:open-pane"), // 复用 permissions.ts 已注册通道
	START_DRAG: "vetta:onboarding:start-drag", // 拖 helper.app 到系统设置；main 侧 event.sender.startDrag({file, icon})
	CLOSE: invokeChannel<[], void>("vetta:onboarding:close"),
	// 主窗口 → main invoke：唤出引导窗
	SHOW: invokeChannel<[], void>("vetta:onboarding:show"),
	// main → onboarding renderer event
	PERMISSIONS_UPDATED: eventChannel<[perms: HelperPermissions]>("vetta:onboarding:permissions-updated"),
	DRAG_ERROR: eventChannel<[]>("vetta:onboarding:drag-error"),
} as const;

export interface OnboardingBridge {
	// App 语言真相源（desktop-config），preload 求值期同步 sendSync 取得。
	initialLanguage: string;
	checkPermissions(): Promise<HelperPermissions>;
	requestPermissions(): Promise<HelperPermissions>;
	openPane(kind: OnboardingPaneKind): Promise<void>;
	startDrag(): void;
	close(): Promise<void>;
	onPermissionsUpdated(handler: (perms: HelperPermissions) => void): () => void;
	onDragError(handler: () => void): () => void;
	onLanguageChanged(handler: (lang: string) => void): () => void;
}
