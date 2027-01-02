import type { PetActionVideo, PetDecoration } from "../preload/api-types/pet.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";
import type { PetActionId } from "./pet-actions.js";
import type { PetConfig } from "./pet-config.js";

export type PetResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type PetCommandSource = "app" | "user" | "config";
export type PetActivityState = "idle" | "thinking" | "working" | "waiting_input" | "success" | "error" | "paused";

export type PetVideoHitbox = {
	x: number;
	y: number;
	width: number;
	height: number;
};

/** 桌宠窗口贴合的内容尺寸，由渲染层按实际画面测量后上报。 */
export type PetContentSize = {
	width: number;
	height: number;
};

export type PetCommand =
	| {
			type: "set-state";
			state: PetActivityState;
			actionId: PetActionId;
			sessionId?: string;
	  }
	| {
			type: "set-action";
			actionId: PetActionId;
			source?: PetCommandSource;
			holdMs?: number;
	  }
	| {
			type: "random-action";
			source?: PetCommandSource;
			holdMs?: number;
	  }
	| {
			type: "set-auto-mode";
			enabled: boolean;
	  }
	| {
			type: "set-debug-frame";
			enabled: boolean;
	  }
	| {
			type: "set-video-scale";
			scale: number;
	  }
	| {
			type: "set-video-base-size";
			actionId: PetActionId;
			baseSize: number;
	  }
	| {
			// 系统锁屏或休眠时暂停桌宠视频解码，解锁或唤醒后恢复。
			type: "set-playback";
			playing: boolean;
	  };

export const PET_CHANNELS = {
	GET_CONFIG: invokeChannel<[], PetConfig>("vetta:pet:get-config"),
	SET_CONFIG: invokeChannel<[patch: Partial<PetConfig>], PetConfig>("vetta:pet:set-config"),
	SHOW: invokeChannel<[], PetConfig>("vetta:pet:show"),
	HIDE: invokeChannel<[], PetConfig>("vetta:pet:hide"),
	SET_ACTION: invokeChannel<[actionId: string], void>("vetta:pet:set-action"),
	GET_DECORATIONS: invokeChannel<[], PetDecoration[]>("vetta:pet:get-decorations"),
	GET_ACTION_VIDEOS: invokeChannel<[], PetActionVideo[]>("vetta:pet:get-action-videos"),
	RESIZE_BY_WHEEL: invokeChannel<[deltaY: number], void>("vetta:pet:resize-by-wheel"),
	RESIZE_VIDEO_BY_WHEEL: invokeChannel<[actionId: PetActionId, deltaY: number], void>(
		"vetta:pet:resize-video-by-wheel",
	),
	BEGIN_WINDOW_MOVE: invokeChannel<[], void>("vetta:pet:begin-window-move"),
	MOVE_WINDOW_BY: invokeChannel<[], void>("vetta:pet:move-window-by"),
	END_WINDOW_MOVE: invokeChannel<[], void>("vetta:pet:end-window-move"),
	BEGIN_WINDOW_RESIZE: invokeChannel<[corner: PetResizeCorner], void>("vetta:pet:begin-window-resize"),
	SET_WINDOW_SIZE: invokeChannel<[size: number, corner?: PetResizeCorner], void>("vetta:pet:set-window-size"),
	SET_CONTENT_SIZE: invokeChannel<[content: number | PetContentSize], void>("vetta:pet:set-content-size"),
	END_WINDOW_RESIZE: invokeChannel<[size: number], void>("vetta:pet:end-window-resize"),
	SET_VIDEO_BASE_SIZE: invokeChannel<[actionId: PetActionId, baseSize: number], void>("vetta:pet:set-video-base-size"),
	SET_MOUSE_PASSTHROUGH: invokeChannel<[enabled: boolean], void>("vetta:pet:set-mouse-passthrough"),
	SET_VIDEO_HITBOX: invokeChannel<[hitbox: PetVideoHitbox | undefined], void>("vetta:pet:set-video-hitbox"),
	COMMAND: eventChannel<[command: PetCommand]>("vetta:pet:command"),
	CONFIG_CHANGED: eventChannel<[config: PetConfig]>("vetta:pet:config-changed"),
} as const;

export const PET_COMMAND_CHANNEL = PET_CHANNELS.COMMAND;
export const PET_CONFIG_CHANGED_CHANNEL = PET_CHANNELS.CONFIG_CHANGED;
export const PET_RESIZE_BY_WHEEL_CHANNEL = PET_CHANNELS.RESIZE_BY_WHEEL;
export const PET_RESIZE_VIDEO_BY_WHEEL_CHANNEL = PET_CHANNELS.RESIZE_VIDEO_BY_WHEEL;
export const PET_BEGIN_WINDOW_MOVE_CHANNEL = PET_CHANNELS.BEGIN_WINDOW_MOVE;
export const PET_MOVE_WINDOW_BY_CHANNEL = PET_CHANNELS.MOVE_WINDOW_BY;
export const PET_END_WINDOW_MOVE_CHANNEL = PET_CHANNELS.END_WINDOW_MOVE;
export const PET_BEGIN_WINDOW_RESIZE_CHANNEL = PET_CHANNELS.BEGIN_WINDOW_RESIZE;
export const PET_SET_WINDOW_SIZE_CHANNEL = PET_CHANNELS.SET_WINDOW_SIZE;
export const PET_SET_CONTENT_SIZE_CHANNEL = PET_CHANNELS.SET_CONTENT_SIZE;
export const PET_END_WINDOW_RESIZE_CHANNEL = PET_CHANNELS.END_WINDOW_RESIZE;
export const PET_SET_VIDEO_BASE_SIZE_CHANNEL = PET_CHANNELS.SET_VIDEO_BASE_SIZE;
export const PET_SET_MOUSE_PASSTHROUGH_CHANNEL = PET_CHANNELS.SET_MOUSE_PASSTHROUGH;
export const PET_SET_VIDEO_HITBOX_CHANNEL = PET_CHANNELS.SET_VIDEO_HITBOX;

export type PetCommandListener = (command: PetCommand) => void;

export type PetBridge = {
	onCommand(listener: PetCommandListener): () => void;
	resizeByWheel(deltaY: number): Promise<void>;
	resizeVideoByWheel(actionId: PetActionId, deltaY: number): Promise<void>;
	beginWindowMove(): Promise<void>;
	moveWindow(): Promise<void>;
	endWindowMove(): Promise<void>;
	beginWindowResize(corner: PetResizeCorner): Promise<void>;
	setWindowSize(size: number, corner?: PetResizeCorner): Promise<void>;
	setContentSize(content: number | PetContentSize): Promise<void>;
	endWindowResize(size: number): Promise<void>;
	setVideoBaseSize(actionId: PetActionId, baseSize: number): Promise<void>;
	setMousePassthrough(enabled: boolean): Promise<void>;
	setVideoHitbox(hitbox: PetVideoHitbox | undefined): Promise<void>;
};
