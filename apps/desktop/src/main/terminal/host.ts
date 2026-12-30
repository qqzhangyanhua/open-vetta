import { getLocalPortsService } from "../local-ports/host.js";
import { TerminalQuickCommandsService } from "./quick-commands-service.js";
import { TerminalService } from "./terminal-service.js";

let service: TerminalService | undefined;
let quickCommandsService: TerminalQuickCommandsService | undefined;

export function getDesktopTerminalService(): TerminalService {
	if (!service) {
		const localPorts = getLocalPortsService();
		service = new TerminalService({
			localOutputObserver: {
				onOpen: (terminalId, cwd) => {
					localPorts.registerOutputSource({
						sourceId: `terminal:${terminalId}`,
						cwd,
						sourceKind: "terminal",
					});
				},
				onData: (terminalId, chunk) => {
					localPorts.ingestOutput(`terminal:${terminalId}`, chunk);
				},
				onClose: (terminalId) => {
					localPorts.unregisterOutputSource(`terminal:${terminalId}`);
				},
			},
		});
	}
	return service;
}

export function getDesktopTerminalServiceIfReady(): TerminalService | undefined {
	return service;
}

export function disposeAllTerminals(): void {
	service?.disposeAll();
}

export function hasActiveTerminals(): boolean {
	return (service?.size ?? 0) > 0;
}

export function getDesktopTerminalQuickCommandsService(): TerminalQuickCommandsService {
	quickCommandsService ??= new TerminalQuickCommandsService();
	return quickCommandsService;
}

/** 仅供测试注入 fake service。 */
export function setTerminalServiceForTests(next: TerminalService | undefined): void {
	service = next;
}
