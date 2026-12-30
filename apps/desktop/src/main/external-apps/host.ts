import { createExternalAppsService, type ExternalAppsService } from "./external-apps-service.js";

let service: ExternalAppsService | undefined;

export function getExternalAppsService(): ExternalAppsService {
	service ??= createExternalAppsService();
	return service;
}
