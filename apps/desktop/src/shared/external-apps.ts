import { invokeChannel } from "./ipc-contract.js";

export const EXTERNAL_APPS_CHANNELS = {
	list: invokeChannel<[options?: { readonly forceRefresh?: boolean }], readonly DetectedExternalApp[]>(
		"vetta:external-apps:list",
	),
	open: invokeChannel<[request: OpenExternalAppRequest], OpenExternalAppResult>("vetta:external-apps:open"),
} as const;

export type ExternalAppKind = "editor" | "terminal";

export type ExternalAppId =
	| "cursor"
	| "vscode"
	| "vscode-insiders"
	| "zed"
	| "windsurf"
	| "antigravity"
	| "trae"
	| "sublime"
	| "xcode"
	| "android-studio"
	| "intellij-idea"
	| "webstorm"
	| "pycharm"
	| "goland"
	| "rustrover"
	| "ghostty"
	| "iterm2"
	| "warp"
	| "kitty"
	| "alacritty"
	| "wezterm"
	| "windows-terminal"
	| "macos-terminal";

export interface DetectedExternalApp {
	readonly id: ExternalAppId;
	readonly label: string;
	readonly kind: ExternalAppKind;
}

export interface OpenExternalAppRequest {
	readonly appId: ExternalAppId;
	readonly targetPath: string;
}

export interface OpenExternalAppResult {
	readonly ok: boolean;
	readonly error?: string;
}
