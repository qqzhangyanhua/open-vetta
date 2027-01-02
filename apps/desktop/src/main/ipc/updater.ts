import { app } from "electron";
import { UPDATER_CHANNELS } from "../../shared/updater-ipc.js";
import { readCurrentReleaseNote } from "../current-release-note.js";
import { getAppLanguage } from "../i18n/index.js";
import { getAppVersion, updaterService } from "../updater.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export function registerUpdaterIpc(): () => void {
	return composeDisposers(
		handleIpc(UPDATER_CHANNELS.CHECK, async () => updaterService.check()),
		handleIpc(UPDATER_CHANNELS.SYNC, async () => {
			await updaterService.syncInBackground();
		}),
		handleIpc(UPDATER_CHANNELS.GET_STATE, () => updaterService.getState()),
		handleIpc(UPDATER_CHANNELS.GET_CURRENT_VERSION, () => getAppVersion()),
		handleIpc(UPDATER_CHANNELS.GET_CURRENT_RELEASE_NOTE, () => {
			return (
				readCurrentReleaseNote({
					version: getAppVersion(),
					isPackaged: app.isPackaged,
					resourcesPath: process.resourcesPath,
					cwd: process.cwd(),
					language: getAppLanguage(),
				}) ?? null
			);
		}),
		handleIpc(UPDATER_CHANNELS.DOWNLOAD, async () => updaterService.startDownload()),
		handleIpc(UPDATER_CHANNELS.INSTALL, async () => {
			await updaterService.install();
		}),
		handleIpc(UPDATER_CHANNELS.DISMISS, () => {
			updaterService.dismissReady();
		}),
		handleIpc(UPDATER_CHANNELS.CANCEL, () => {
			updaterService.cancel();
		}),
	);
}
