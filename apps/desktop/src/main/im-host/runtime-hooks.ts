import { addAllowedUser } from "./access-pairing.js";
import type { ImConfig } from "./config-store.js";
import { saveImConfig } from "./config-store.js";
import type { LogEvent } from "./host-protocol.js";
import type { SidecarConfig, SidecarHooks, SidecarManager } from "./sidecar-manager.js";
import type { ImStateFile } from "./state-store.js";
import { applyDeliveryChat, applyStatePatch, saveImState } from "./state-store.js";
import type { StatusStore } from "./status-store.js";

/**
 * What ImHost lends the runtime hooks. Config and state are replaced
 * wholesale, so they are read and written through calls, never held here.
 */
export interface RuntimeHookHost {
	readonly statusStore: StatusStore;
	config(): ImConfig;
	/** Adopt `next` in memory; the hook persists it itself. */
	replaceConfig(next: ImConfig): void;
	state(): ImStateFile;
	/** Adopt `next` in memory; the hook persists it itself. */
	replaceState(next: ImStateFile): void;
	stateChangeHandlers(): ReadonlySet<() => void>;
	sidecar(): Pick<SidecarManager, "applyConfig">;
	buildSidecarConfig(): SidecarConfig;
	persistState(): void;
	syncDeliveryChatStatus(): void;
	appendLog(level: LogEvent["level"], msg: string): void;
	pushLog(event: LogEvent): void;
}

/**
 * Sidecar hooks for everything but the bind flows: ready / status / log /
 * metric, routing-table and delivery-chat updates, access pairing, and the
 * process lifecycle.
 */
export function createRuntimeHooks(host: RuntimeHookHost): SidecarHooks {
	return {
		onReady: (event) => {
			// Don't override an awaiting_bind status that the
			// sidecar emits immediately after ready: the wechat
			// path uses ready+awaiting_bind as a normal state.
			if (host.statusStore.get().transport !== "awaiting_bind") {
				host.statusStore.patch({ transport: "online", lastError: undefined });
			}
			host.pushLog({
				type: "log",
				level: "info",
				msg: `sidecar ready ${event.transport} v${event.version}`,
				time: new Date().toISOString(),
			});
		},
		onStatus: (event) => {
			host.statusStore.patch({
				transport: event.transport,
				lastError: event.lastError,
				lastErrorAt: event.lastError ? event.time : undefined,
			});
		},
		onLog: (event) => {
			host.pushLog(event);
		},
		onMetric: (event) => {
			if (event.name === "active_sessions") {
				host.statusStore.patch({ activeSessions: Math.round(event.value) });
			}
		},
		onStatePatch: (event) => {
			host.replaceState(
				applyStatePatch(host.state(), {
					userId: event.userId,
					chatId: event.chatId,
					sessionPath: event.sessionPath,
					updatedAt: event.updatedAt,
				}),
			);
			try {
				saveImState(host.state());
			} catch (err) {
				host.appendLog("warn", `state save failed: ${(err as Error).message}`);
			}
			for (const h of host.stateChangeHandlers()) {
				try {
					h();
				} catch (err) {
					host.appendLog("warn", `state change handler threw: ${(err as Error).message}`);
				}
			}
		},
		onDeliveryChat: (event) => {
			const next = applyDeliveryChat(host.state(), host.config().transport, event);
			if (next === host.state()) return;
			host.replaceState(next);
			host.persistState();
			host.syncDeliveryChatStatus();
			host.appendLog(
				"info",
				`automation results now go to ${event.explicit ? "the chat chosen with /notify" : "the first private chat"}`,
			);
		},
		onAccessPaired: (event) => {
			const transport = host.config().transport;
			const next = addAllowedUser(host.config(), transport, event.userId);
			if (next === host.config()) return;
			host.replaceConfig(next);
			try {
				saveImConfig(host.config());
			} catch (err) {
				host.appendLog("warn", `save paired allowlist failed: ${(err as Error).message}`);
			}
			host.appendLog("info", `im access: paired ${event.userId} on ${transport}`);
			void host.sidecar().applyConfig(host.buildSidecarConfig());
		},
		onAccessPairingEnded: (event) => {
			host.appendLog("warn", `im access: pairing ended (${event.reason})`);
		},
		onSpawned: (pid) => {
			host.statusStore.patch({
				sidecarPid: pid,
				sidecarStartedAt: new Date().toISOString(),
				consecutiveStartFailures: 0,
			});
		},
		onExit: () => {
			host.statusStore.patch({ sidecarPid: undefined });
		},
		onFatal: (reason) => {
			host.statusStore.patch({
				transport: "error",
				lastError: reason,
				lastErrorAt: new Date().toISOString(),
			});
			host.appendLog("error", reason);
		},
	};
}
