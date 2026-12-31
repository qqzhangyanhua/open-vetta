import { electronProxyResolver, resolveSystemProxyEnv } from "../proxy/system-proxy-env.js";
import type { ImConfig } from "./config-store.js";
import { defaultImConfig, loadImConfig } from "./config-store.js";
import type { ImCredentials } from "./credential-store.js";
import { loadCredentials } from "./credential-store.js";
import type { LogEvent } from "./host-protocol.js";
import type { SidecarConfig, SidecarManager } from "./sidecar-manager.js";
import type { ImStateFile } from "./state-store.js";
import { loadImState } from "./state-store.js";
import type { StatusStore } from "./status-store.js";

/**
 * Host used to ask Electron which proxy the sidecar should take; its own
 * targets (Discord, Telegram, Slack, Feishu, …) are all public HTTPS endpoints.
 */
const PROXY_PROBE_URL = "https://discord.com";

/**
 * What ImHost lends the start-up path. Config, credentials, state and the
 * proxy env are replaced wholesale, so they are read and written through
 * calls, never held here.
 */
export interface StartupHost {
	readonly statusStore: StatusStore;
	config(): ImConfig;
	replaceConfig(next: ImConfig): void;
	replaceCredentials(next: ImCredentials): void;
	replaceState(next: ImStateFile): void;
	/** Adopt the env the next buildSidecarConfig() hands the sidecar. */
	replaceProxyEnv(next: Record<string, string>): void;
	sidecar(): Pick<SidecarManager, "start">;
	hasRequiredCredentials(): boolean;
	buildSidecarConfig(): SidecarConfig;
	syncDeliveryChatStatus(): void;
	appendLog(level: LogEvent["level"], msg: string): void;
}

/**
 * Resolve the proxy the way Electron would and log the outcome, so a
 * "cannot reach the platform" report can be told apart from a bad
 * credential at a glance.
 */
async function refreshProxyEnv(host: StartupHost): Promise<void> {
	const resolved = await resolveSystemProxyEnv(electronProxyResolver, PROXY_PROBE_URL);
	host.replaceProxyEnv(resolved.env);
	if (resolved.source === "system") {
		host.appendLog("info", `sidecar proxy: following system proxy ${resolved.proxy}`);
	} else if (resolved.source === "inherited") {
		host.appendLog("info", "sidecar proxy: inheriting proxy environment from the app");
	}
}

/** Start the sidecar with a fresh proxy env; a failure is reported in the status and log, not thrown. */
export async function launchSidecar(host: StartupHost): Promise<void> {
	try {
		await refreshProxyEnv(host);
		const cfg = host.buildSidecarConfig();
		host.statusStore.patch({ transport: "connecting", lastError: undefined });
		await host.sidecar().start(cfg);
	} catch (err) {
		const msg = (err as Error).message;
		host.statusStore.patch({
			transport: "error",
			lastError: msg,
			lastErrorAt: new Date().toISOString(),
		});
		host.appendLog("error", `start sidecar failed: ${msg}`);
	}
}

/** The body of ImHost.bootstrap; its doc comment describes the contract. */
export async function bootstrapImHost(host: StartupHost): Promise<void> {
	try {
		host.replaceConfig(loadImConfig());
	} catch {
		host.replaceConfig(defaultImConfig());
	}
	try {
		host.replaceCredentials(loadCredentials());
	} catch {
		host.replaceCredentials({});
	}
	try {
		host.replaceState(loadImState());
	} catch {
		host.replaceState({ version: 3, sessions: [] });
	}
	host.syncDeliveryChatStatus();

	if (host.config().enabled && host.hasRequiredCredentials()) {
		await launchSidecar(host);
	}
}
