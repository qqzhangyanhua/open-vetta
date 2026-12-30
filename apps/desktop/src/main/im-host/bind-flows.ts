import { mainT } from "../i18n/index.js";
import type { ImConfig } from "./config-store.js";
import type { TransportStatus } from "./host-protocol.js";
import type { SidecarManager } from "./sidecar-manager.js";
import { detectSignalCli } from "./signal-cli-locator.js";
import type { BindEventMap, BindPlatform, BindResult } from "./types.js";

/**
 * How long startBind waits for the sidecar before sending the bind-start
 * frame anyway, and how often it re-checks. The SidecarManager spawn →
 * ready handshake takes a few hundred ms.
 */
const READY_TIMEOUT_MS = 5000;
const READY_POLL_MS = 100;

/** What sets one platform's bind flow apart; everything else is shared by BindFlows. */
interface BindFlow {
	/** Error text when switching to this transport fails without a reason. */
	switchFailed(): string;
	/** Whether the sidecar can take the bind-start frame now. */
	isReady(status: TransportStatus, config: ImConfig): boolean;
	/** Send the bind-start frame. */
	start(sidecar: SidecarManager): void;
	/** Error text when the flow cannot start at all; checked before anything else. */
	precheck?(config: ImConfig): string | undefined;
	logout?: {
		/** Ask the sidecar running this transport to clear its session; it emits the unbound event. */
		send(sidecar: SidecarManager): void;
		/** Wipe the cached bound state; used when the sidecar is not running this transport. */
		reset(config: ImConfig): ImConfig;
	};
}

const BIND_FLOWS = {
	wechat: {
		switchFailed: () => mainT("imBridge.switchFailedWechat"),
		isReady: (status, config) => status === "awaiting_bind" || config.wechat.bound,
		start: (sidecar) => sidecar.startWechatBind(),
		logout: {
			send: (sidecar) => sidecar.wechatLogout(),
			reset: (config) => ({ ...config, wechat: { ...config.wechat, bound: false } }),
		},
	},
	whatsapp: {
		switchFailed: () => mainT("imBridge.switchFailedWhatsapp"),
		isReady: (status, config) => status === "awaiting_bind" || config.whatsapp.bound,
		start: (sidecar) => sidecar.startWhatsappBind(),
		logout: {
			send: (sidecar) => sidecar.whatsappLogout(),
			reset: (config) => ({ ...config, whatsapp: { ...config.whatsapp, bound: false } }),
		},
	},
	// Scan-to-create: with no credentials yet the sidecar parks in
	// awaiting_bind, which is exactly the state this flow fills in.
	// Unbinding goes through clearChannel, so there is no logout.
	feishu: {
		switchFailed: () => mainT("imBridge.switchFailedFeishu"),
		isReady: (status) => status === "awaiting_bind" || status === "online",
		start: (sidecar) => sidecar.startFeishuBind(),
	},
	signal: {
		switchFailed: () => mainT("imBridge.switchFailedSignal"),
		isReady: (status, config) => status === "awaiting_bind" || config.signal.bound,
		start: (sidecar) => sidecar.startSignalBind(),
		// Without signal-cli there is nothing the sidecar could do: the user
		// needs the install command, not a QR dialog that never fills in.
		precheck: (config) => {
			const detected = detectSignalCli(config.signal.cliPath);
			return detected.path ? undefined : mainT("imBridge.signalCliMissing", { hint: detected.installHint });
		},
		logout: {
			send: (sidecar) => sidecar.signalLogout(),
			// Also forget the number discovered when the device was linked.
			reset: (config) => ({ ...config, signal: { ...config.signal, bound: false, account: undefined } }),
		},
	},
} satisfies Record<BindPlatform, BindFlow>;

/** Platforms with a bind-flow logout; feishu unbinds through clearChannel. */
export type LogoutPlatform = Exclude<BindPlatform, "feishu">;

/** What ImHost lends the bind flows. */
export interface BindFlowHost {
	readonly sidecar: SidecarManager;
	config(): ImConfig;
	/** Adopt `next` in memory, then persist it; throws when the write fails. */
	saveConfig(next: ImConfig): void;
	/** Make `transport` the active channel and enable the bridge. */
	activate(transport: BindPlatform): Promise<BindResult>;
	transportStatus(): TransportStatus;
	warn(message: string): void;
}

/**
 * The QR / device-link bind flows of wechat, whatsapp, feishu and signal:
 * one copy of start, logout and the subscriber fan-out, with the
 * per-platform differences in BIND_FLOWS.
 */
export class BindFlows {
	// Multiple renderer windows may subscribe; each gets every event in arrival order.
	private readonly handlers: { [P in BindPlatform]: Set<(event: BindEventMap[P]) => void> } = {
		wechat: new Set(),
		whatsapp: new Set(),
		feishu: new Set(),
		signal: new Set(),
	};

	constructor(private readonly host: BindFlowHost) {}

	/**
	 * Begin (or restart) the platform's bind flow from any starting state:
	 * switch the config to this transport and enable it if needed, wait
	 * briefly for the sidecar to be ready, then send the bind-start frame —
	 * also when the wait timed out.
	 */
	async startBind(platform: BindPlatform): Promise<BindResult> {
		const flow: BindFlow = BIND_FLOWS[platform];
		const blocked = flow.precheck?.(this.host.config());
		if (blocked) return { ok: false, error: blocked };

		const { transport, enabled } = this.host.config();
		if (transport !== platform || !enabled) {
			const flip = await this.host.activate(platform);
			if (!flip.ok) return { ok: false, error: flip.error ?? flow.switchFailed() };
		}

		const deadline = Date.now() + READY_TIMEOUT_MS;
		while (Date.now() < deadline && !flow.isReady(this.host.transportStatus(), this.host.config())) {
			await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
		}
		flow.start(this.host.sidecar);
		return { ok: true };
	}

	/**
	 * Drop the platform's linked account. When the sidecar runs this
	 * transport it clears its own session and reports unbound; otherwise
	 * only the cached state is reset so the UI updates.
	 */
	async logout(platform: LogoutPlatform): Promise<BindResult> {
		const { logout } = BIND_FLOWS[platform];
		if (this.host.config().transport === platform && this.host.sidecar.getCurrentChild()) {
			logout.send(this.host.sidecar);
			return { ok: true };
		}
		try {
			this.host.saveConfig(logout.reset(this.host.config()));
		} catch (err) {
			return { ok: false, error: (err as Error).message };
		}
		return { ok: true };
	}

	/** Subscribe to one platform's bind events. Returns an unsubscribe function. */
	subscribe<P extends BindPlatform>(platform: P, handler: (event: BindEventMap[P]) => void): () => void {
		const handlers = this.handlers[platform];
		handlers.add(handler);
		return () => {
			handlers.delete(handler);
		};
	}

	/** Hand a sidecar bind event to every subscriber of its platform; a throwing one only costs a warn. */
	dispatch<P extends BindPlatform>(platform: P, event: BindEventMap[P]): void {
		for (const handler of this.handlers[platform]) {
			try {
				handler(event);
			} catch (err) {
				this.host.warn(`${platform} bind handler threw: ${(err as Error).message}`);
			}
		}
	}
}
