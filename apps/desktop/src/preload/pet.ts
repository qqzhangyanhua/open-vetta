import { contextBridge, ipcRenderer } from "electron";
import { PET_CHANNELS, type PetBridge } from "../shared/pet-ipc.js";
import { invokeIpc, onIpc } from "./apis/helper.js";

const api: PetBridge = {
	onCommand(listener) {
		return onIpc(ipcRenderer, PET_CHANNELS.COMMAND, listener);
	},
	resizeByWheel(deltaY) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.RESIZE_BY_WHEEL, deltaY);
	},
	resizeVideoByWheel(actionId, deltaY) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.RESIZE_VIDEO_BY_WHEEL, actionId, deltaY);
	},
	beginWindowMove() {
		return invokeIpc(ipcRenderer, PET_CHANNELS.BEGIN_WINDOW_MOVE);
	},
	moveWindow() {
		return invokeIpc(ipcRenderer, PET_CHANNELS.MOVE_WINDOW_BY);
	},
	endWindowMove() {
		return invokeIpc(ipcRenderer, PET_CHANNELS.END_WINDOW_MOVE);
	},
	beginWindowResize(corner) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.BEGIN_WINDOW_RESIZE, corner);
	},
	setWindowSize(size, corner) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.SET_WINDOW_SIZE, size, corner);
	},
	setContentSize(size) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.SET_CONTENT_SIZE, size);
	},
	endWindowResize(size) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.END_WINDOW_RESIZE, size);
	},
	setVideoBaseSize(actionId, baseSize) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.SET_VIDEO_BASE_SIZE, actionId, baseSize);
	},
	setMousePassthrough(enabled) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.SET_MOUSE_PASSTHROUGH, enabled);
	},
	setVideoHitbox(hitbox) {
		return invokeIpc(ipcRenderer, PET_CHANNELS.SET_VIDEO_HITBOX, hitbox);
	},
};

contextBridge.exposeInMainWorld("vettaPet", api);
