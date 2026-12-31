import { getImChannelDescriptor } from "./channels.js";
import type { ImConfig, ImTransportSelector } from "./config-store.js";
import { saveImConfig } from "./config-store.js";
import type { ImCredentials } from "./credential-store.js";
import { saveCredentials } from "./credential-store.js";
import type { LogEvent } from "./host-protocol.js";
import type { SidecarConfig, SidecarManager } from "./sidecar-manager.js";
import type { ImStateFile } from "./state-store.js";
import { clearDeliveryChat } from "./state-store.js";
import type { StatusStore } from "./status-store.js";

/**
 * What ImHost lends clearImChannel. Config, credentials and state are
 * replaced wholesale, so they are read and written through calls, never
 * held here.
 */
export interface ClearChannelHost {
	readonly statusStore: StatusStore;
	config(): ImConfig;
	/** Adopt `next` in memory; clearImChannel persists it itself. */
	replaceConfig(next: ImConfig): void;
	credentials(): ImCredentials;
	/** Adopt `next` in memory; clearImChannel persists it itself. */
	replaceCredentials(next: ImCredentials): void;
	state(): ImStateFile;
	replaceState(next: ImStateFile): void;
	sidecar(): Pick<
		SidecarManager,
		"getCurrentChild" | "wechatLogout" | "whatsappLogout" | "signalLogout" | "feishuLogout" | "applyConfig" | "stop"
	>;
	hasRequiredCredentials(): boolean;
	buildSidecarConfig(): SidecarConfig;
	persistState(): void;
	syncDeliveryChatStatus(): void;
	appendLog(level: LogEvent["level"], msg: string): void;
}

/** The body of ImHost.clearChannel; its doc comment describes the contract. */
export async function clearImChannel(
	host: ClearChannelHost,
	transport: ImTransportSelector,
): Promise<{ ok: boolean; error?: string }> {
	const descriptor = getImChannelDescriptor(transport);
	const isActive = host.config().transport === transport;

	// Pairing channels own state inside the sidecar (wechat credentials
	// file, whatsapp session db, signal-cli config dir). Let the
	// existing logout paths clear it while the sidecar is still up.
	const sidecarOwnsSession = descriptor.credentialKind === "qr-bind" || descriptor.credentialKind === "scan-or-static";
	if (sidecarOwnsSession && isActive && host.sidecar().getCurrentChild()) {
		if (transport === "wechat") host.sidecar().wechatLogout();
		if (transport === "whatsapp") host.sidecar().whatsappLogout();
		if (transport === "signal") host.sidecar().signalLogout();
		// Feishu credentials live in the parent's stores, but the
		// sidecar holds a copy in memory for the running transport.
		if (transport === "feishu") host.sidecar().feishuLogout();
	}

	const nextConfig = descriptor.clearConfig(host.config());
	const nextCredentials = descriptor.clearCredentials(host.credentials());
	const mustDisable = isActive && !descriptor.hasRequiredCredentials(nextConfig, nextCredentials);

	host.replaceConfig(mustDisable ? { ...nextConfig, enabled: false } : nextConfig);
	host.replaceCredentials(nextCredentials);

	try {
		saveImConfig(host.config());
	} catch (err) {
		return { ok: false, error: `save config failed: ${(err as Error).message}` };
	}
	try {
		saveCredentials(host.credentials());
	} catch (err) {
		return { ok: false, error: `save credentials failed: ${(err as Error).message}` };
	}

	host.appendLog("info", `channel ${transport} disconnected by user`);

	// A reconnected channel may be a different account, so its old chat
	// id must not keep receiving automation results.
	host.replaceState(clearDeliveryChat(host.state(), transport));
	host.persistState();
	host.syncDeliveryChatStatus();

	if (!isActive) {
		return { ok: true };
	}
	if (host.config().enabled && host.hasRequiredCredentials()) {
		if (host.sidecar().getCurrentChild()) {
			await host.sidecar().applyConfig(host.buildSidecarConfig());
		}
	} else {
		await host.sidecar().stop();
		host.statusStore.patch({ transport: "offline", lastError: undefined });
	}
	return { ok: true };
}
