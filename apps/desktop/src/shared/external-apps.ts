export const EXTERNAL_APPS_CHANNELS = {
	list: "vetta:external-apps:list",
	open: "vetta:external-apps:open",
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
