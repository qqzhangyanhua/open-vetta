import type { TerminalAppearanceSettings } from "../../shared/terminal-appearance.js";
import { getDesktopAgentAccountsService } from "../agent-accounts/host.js";
import { getLocalPortsService } from "../local-ports/host.js";
import {
	createPersistentLocalPtyBackendFactory,
	TerminalDaemonClient,
	type TerminalDaemonStatusSnapshot,
} from "./daemon-client.js";
import { TerminalQuickCommandsService } from "./quick-commands-service.js";
import { TerminalAppearanceService } from "./terminal-appearance-service.js";
import { TerminalService } from "./terminal-service.js";

let service: TerminalService | undefined;
let daemonClient: TerminalDaemonClient | undefined;
let quickCommandsService: TerminalQuickCommandsService | undefined;
let appearanceService: TerminalAppearanceService | undefined;
let appearanceChangeListener: ((settings: TerminalAppearanceSettings) => void) | undefined;

export function getDesktopTerminalDaemonClient(): TerminalDaemonClient {
	daemonClient ??= new TerminalDaemonClient();
	return daemonClient;
}

export function getDesktopTerminalService(): TerminalService {
	if (!service) {
		const localPorts = getLocalPortsService();
		const client = getDesktopTerminalDaemonClient();
		service = new TerminalService({
			localFactory: createPersistentLocalPtyBackendFactory({
				daemonClient: client,
				resolveEnvironmentOverlay: (cwd) => getDesktopAgentAccountsService().resolveLaunchOverlay(cwd),
			}),
			disposeDetachedBySessionKey: async (sessionKey) => {
				await client.disposeBySessionKey(sessionKey);
			},
			onDetachAll: () => {
				client.disconnect();
			},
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

export async function getDesktopTerminalDaemonStatus(): Promise<TerminalDaemonStatusSnapshot> {
	return await getDesktopTerminalDaemonClient().getStatus();
}

export async function shutdownDesktopTerminalDaemon(): Promise<boolean> {
	service?.disposeAll();
	return await getDesktopTerminalDaemonClient().shutdown(true);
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

export function getDesktopTerminalAppearanceService(): TerminalAppearanceService {
	appearanceService ??= new TerminalAppearanceService({
		onChanged: (settings) => appearanceChangeListener?.(settings),
	});
	return appearanceService;
}

export function setTerminalAppearanceChangeListener(
	listener: ((settings: TerminalAppearanceSettings) => void) | undefined,
): void {
	appearanceChangeListener = listener;
}

/** 仅供测试注入 fake service。 */
export function setTerminalServiceForTests(next: TerminalService | undefined): void {
	service = next;
}
