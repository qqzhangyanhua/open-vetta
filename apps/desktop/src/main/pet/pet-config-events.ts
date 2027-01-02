import { sendIpc } from "../../shared/ipc-contract.js";
import type { PetConfig } from "../../shared/pet-config.js";
import { PET_CHANNELS } from "../../shared/pet-ipc.js";
import { getMainWindow } from "../window-manager.js";

export function broadcastPetConfigChanged(config: PetConfig): void {
	const mainWindow = getMainWindow();
	if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
	sendIpc(mainWindow.webContents, PET_CHANNELS.CONFIG_CHANGED, config);
}
