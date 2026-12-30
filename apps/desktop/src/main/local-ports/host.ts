import { createLocalPortsService, type LocalPortsService } from "./local-ports-service.js";

let service: LocalPortsService | undefined;

export function getLocalPortsService(): LocalPortsService {
	service ??= createLocalPortsService();
	return service;
}

export function disposeLocalPortsService(): void {
	service?.dispose();
	service = undefined;
}
