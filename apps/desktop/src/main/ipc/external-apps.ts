import { ipcMain } from "electron";
import { EXTERNAL_APPS_CHANNELS, type ExternalAppId, type OpenExternalAppRequest } from "../../shared/external-apps.js";
import { findExternalAppDefinition } from "../external-apps/external-apps-service.js";
import { getExternalAppsService } from "../external-apps/host.js";

function parseListOptions(value: unknown): { readonly forceRefresh?: boolean } {
	if (value === undefined || value === null) return {};
	if (typeof value !== "object") {
		throw new Error("external-apps: list options must be an object");
	}
	const input = value as { forceRefresh?: unknown };
	return { forceRefresh: input.forceRefresh === true };
}

function parseOpenRequest(value: unknown): OpenExternalAppRequest {
	if (typeof value !== "object" || value === null) {
		throw new Error("external-apps: open request must be an object");
	}
	const input = value as { appId?: unknown; targetPath?: unknown };
	if (typeof input.appId !== "string" || !findExternalAppDefinition(input.appId)) {
		throw new Error("external-apps: unknown external application id");
	}
	if (typeof input.targetPath !== "string" || input.targetPath.trim().length === 0) {
		throw new Error("external-apps: targetPath must be a non-empty string");
	}
	return {
		appId: input.appId as ExternalAppId,
		targetPath: input.targetPath,
	};
}

/** 外部编辑器与终端自动探测及打开目录 IPC（薄桥接层，业务逻辑位于 `main/external-apps/`）。 */
export function registerExternalAppsIpc(): () => void {
	const service = getExternalAppsService();

	ipcMain.handle(EXTERNAL_APPS_CHANNELS.list, (_event, options?: unknown) => {
		return service.list(parseListOptions(options));
	});

	ipcMain.handle(EXTERNAL_APPS_CHANNELS.open, (_event, request: unknown) => {
		return service.open(parseOpenRequest(request));
	});

	return () => {
		ipcMain.removeHandler(EXTERNAL_APPS_CHANNELS.list);
		ipcMain.removeHandler(EXTERNAL_APPS_CHANNELS.open);
	};
}
