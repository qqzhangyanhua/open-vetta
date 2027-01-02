import { BrowserWindow } from "electron";
import { sendIpc } from "../../shared/ipc-contract.js";
import type { ThemeStorageChangedEvent, ThemeStorageJson } from "../../shared/theme-storage.js";
import { THEMES_CHANNELS } from "../../shared/themes-ipc.js";
import { getDesktopCapabilityHost } from "../capabilities/capability-host.js";
import { listThemes } from "../themes/theme-store.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

function broadcastStorageChanged(themeId: string, data: Record<string, ThemeStorageJson>): void {
	const payload: ThemeStorageChangedEvent = { themeId, data };
	for (const win of BrowserWindow.getAllWindows()) {
		if (win.isDestroyed()) continue;
		sendIpc(win.webContents, THEMES_CHANNELS.STORAGE_CHANGED, payload);
	}
}

export function registerThemesIpc(): () => void {
	const themeAdapter = getDesktopCapabilityHost().adapters.theme;

	return composeDisposers(
		handleIpc(THEMES_CHANNELS.LIST, () => listThemes()),
		handleIpc(THEMES_CHANNELS.STORAGE_GET_ALL, async (_event, themeId) => {
			if (typeof themeId !== "string") throw new Error("themeId must be a string");
			return themeAdapter.getStorage(themeId);
		}),
		handleIpc(THEMES_CHANNELS.STORAGE_SET, async (_event, themeId, key, value) => {
			if (typeof themeId !== "string") throw new Error("themeId must be a string");
			if (typeof key !== "string") throw new Error("key must be a string");
			const data = await themeAdapter.setStorage(themeId, key, value);
			broadcastStorageChanged(themeId, data);
			return data;
		}),
		handleIpc(THEMES_CHANNELS.STORAGE_REMOVE, async (_event, themeId, key) => {
			if (typeof themeId !== "string") throw new Error("themeId must be a string");
			if (typeof key !== "string") throw new Error("key must be a string");
			const data = await themeAdapter.removeStorage(themeId, key);
			broadcastStorageChanged(themeId, data);
			return data;
		}),
		handleIpc(THEMES_CHANNELS.STORAGE_CLEAR, async (_event, themeId) => {
			if (typeof themeId !== "string") throw new Error("themeId must be a string");
			const data = await themeAdapter.clearStorage(themeId);
			broadcastStorageChanged(themeId, data);
			return data;
		}),
	);
}
