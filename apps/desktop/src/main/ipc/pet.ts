import type { PetActionVideo, PetDecoration } from "../../preload/api-types/pet.js";
import { isPetActionId, type PetConfig } from "../../shared/pet-config.js";
import { PET_CHANNELS, type PetContentSize, type PetResizeCorner, type PetVideoHitbox } from "../../shared/pet-ipc.js";
import {
	beginDesktopPetWindowMove,
	beginDesktopPetWindowResize,
	endDesktopPetWindowMove,
	endDesktopPetWindowResize,
	hideDesktopPet,
	listDesktopPetActionVideos,
	listPetDecorations,
	moveDesktopPetWindow,
	readCurrentPetConfig,
	resizeDesktopPetVideoByWheel,
	resizeDesktopPetWindowByWheel,
	setDesktopPetActionFromUser,
	setDesktopPetContentSize,
	setDesktopPetMousePassthrough,
	setDesktopPetVideoBaseSize,
	setDesktopPetVideoHitbox,
	setDesktopPetWindowSize,
	showDesktopPet,
	updatePetConfig,
} from "../pet/pet-service.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

const PET_RESIZE_CORNERS = new Set<PetResizeCorner>(["top-left", "top-right", "bottom-left", "bottom-right"]);

function isPetResizeCorner(value: unknown): value is PetResizeCorner {
	return typeof value === "string" && PET_RESIZE_CORNERS.has(value as PetResizeCorner);
}

function isPetVideoHitbox(value: unknown): value is PetVideoHitbox {
	if (typeof value !== "object" || value === null) return false;
	const hitbox = value as Record<string, unknown>;
	return (
		typeof hitbox.x === "number" &&
		Number.isFinite(hitbox.x) &&
		typeof hitbox.y === "number" &&
		Number.isFinite(hitbox.y) &&
		typeof hitbox.width === "number" &&
		Number.isFinite(hitbox.width) &&
		typeof hitbox.height === "number" &&
		Number.isFinite(hitbox.height)
	);
}

function isPetContentSize(value: unknown): value is PetContentSize {
	if (typeof value !== "object" || value === null) return false;
	const content = value as Record<string, unknown>;
	return (
		typeof content.width === "number" &&
		Number.isFinite(content.width) &&
		typeof content.height === "number" &&
		Number.isFinite(content.height)
	);
}

export function registerPetIpc(): () => void {
	return composeDisposers(
		handleIpc(PET_CHANNELS.GET_CONFIG, async (): Promise<PetConfig> => {
			return readCurrentPetConfig();
		}),
		handleIpc(PET_CHANNELS.SET_CONFIG, async (_event, patch): Promise<PetConfig> => {
			if (typeof patch !== "object" || patch === null) {
				throw new Error("Invalid pet config");
			}
			return updatePetConfig(patch as Partial<PetConfig>);
		}),
		handleIpc(PET_CHANNELS.SHOW, async (): Promise<PetConfig> => {
			return showDesktopPet();
		}),
		handleIpc(PET_CHANNELS.HIDE, async (): Promise<PetConfig> => {
			return hideDesktopPet();
		}),
		handleIpc(PET_CHANNELS.SET_ACTION, (_event, actionId): void => {
			if (!isPetActionId(actionId)) return;
			setDesktopPetActionFromUser(actionId);
		}),
		handleIpc(PET_CHANNELS.GET_DECORATIONS, (): PetDecoration[] => {
			return listPetDecorations();
		}),
		handleIpc(PET_CHANNELS.GET_ACTION_VIDEOS, (): PetActionVideo[] => {
			return listDesktopPetActionVideos();
		}),
		handleIpc(PET_CHANNELS.RESIZE_BY_WHEEL, async (_event, deltaY): Promise<void> => {
			if (typeof deltaY !== "number") return;
			await resizeDesktopPetWindowByWheel(deltaY);
		}),
		handleIpc(PET_CHANNELS.RESIZE_VIDEO_BY_WHEEL, async (_event, actionId, deltaY): Promise<void> => {
			if (!isPetActionId(actionId) || typeof deltaY !== "number") return;
			await resizeDesktopPetVideoByWheel(actionId, deltaY);
		}),
		handleIpc(PET_CHANNELS.BEGIN_WINDOW_MOVE, (): void => {
			beginDesktopPetWindowMove();
		}),
		handleIpc(PET_CHANNELS.MOVE_WINDOW_BY, (): void => {
			moveDesktopPetWindow();
		}),
		handleIpc(PET_CHANNELS.END_WINDOW_MOVE, (): void => {
			endDesktopPetWindowMove();
		}),
		handleIpc(PET_CHANNELS.BEGIN_WINDOW_RESIZE, (_event, corner): void => {
			if (!isPetResizeCorner(corner)) return;
			beginDesktopPetWindowResize(corner);
		}),
		handleIpc(PET_CHANNELS.SET_WINDOW_SIZE, async (_event, size, corner): Promise<void> => {
			if (typeof size !== "number") return;
			await setDesktopPetWindowSize(size, isPetResizeCorner(corner) ? corner : undefined);
		}),
		handleIpc(PET_CHANNELS.SET_CONTENT_SIZE, (_event, content): void => {
			if (typeof content !== "number" && !isPetContentSize(content)) return;
			setDesktopPetContentSize(content);
		}),
		handleIpc(PET_CHANNELS.END_WINDOW_RESIZE, async (_event, size): Promise<void> => {
			if (typeof size !== "number") return;
			await endDesktopPetWindowResize(size);
		}),
		handleIpc(PET_CHANNELS.SET_VIDEO_BASE_SIZE, async (_event, actionId, baseSize): Promise<void> => {
			if (!isPetActionId(actionId) || typeof baseSize !== "number") return;
			await setDesktopPetVideoBaseSize(actionId, baseSize);
		}),
		handleIpc(PET_CHANNELS.SET_MOUSE_PASSTHROUGH, (_event, enabled): void => {
			if (typeof enabled !== "boolean") return;
			setDesktopPetMousePassthrough(enabled);
		}),
		handleIpc(PET_CHANNELS.SET_VIDEO_HITBOX, (_event, hitbox): void => {
			setDesktopPetVideoHitbox(isPetVideoHitbox(hitbox) ? hitbox : undefined);
		}),
	);
}
