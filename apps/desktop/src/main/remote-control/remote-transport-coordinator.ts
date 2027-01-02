import type {
	RemoteConnection,
	RemoteEventJournal,
	RemoteHello,
	RemoteHelloDecision,
	RemoteIdentityKeyPair,
} from "@vetta/remote-control";
import type { RemoteControlConfig } from "../config/desktop-config-store.js";
import { mainT } from "../i18n/index.js";
import { getAppLogger } from "../logger.js";
import { describeRemoteError } from "./desktop-remote-access-types.js";
import { DesktopRemoteLanServer, type LanAcceptedLink, type LanDeviceCredential } from "./desktop-remote-lan-server.js";
import { DesktopRemoteRelayLink } from "./desktop-remote-relay-link.js";
import type { RemoteDeviceStore } from "./remote-device-store.js";
import { watchNetworkChanges } from "./remote-network-watch.js";

const log = getAppLogger("remote-access");
/** How long the settings page keeps saying another Vetta took the relay after the last time it did. */
const RELAY_CONFLICT_NOTICE_MS = 10 * 60_000;

export interface RemoteTransportCoordinatorHost {
	readonly store: RemoteDeviceStore;
	readonly deviceId: string;
	readonly deviceName: string;
	readonly identity: () => RemoteIdentityKeyPair;
	readonly lookupDevice: (pairingId: string) => LanDeviceCredential | undefined;
	readonly onDeviceHello: (device: LanDeviceCredential, hello: RemoteHello) => RemoteHelloDecision;
	readonly onManualHello: (hello: RemoteHello, code: string, connectionId: string) => Promise<boolean>;
	readonly onLanAccepted: (
		kind: { readonly type: "device"; readonly id: string } | { readonly type: "manual" },
		link: LanAcceptedLink,
	) => void;
	readonly onRelayConnection: (pairingId: string, connection: RemoteConnection) => void;
	readonly journalFor: (pairingId: string) => RemoteEventJournal;
	readonly legacyRelaysFor: (pairingId: string) => string[];
	readonly onNetworkChanged: () => void;
	readonly onLanPortUpdated: (port: number) => Promise<void>;
	readonly onStateChanged: () => void;
	readonly createLanServer?: (
		options: ConstructorParameters<typeof DesktopRemoteLanServer>[0],
	) => Pick<DesktopRemoteLanServer, "start" | "stop" | "listeningPort">;
	readonly createRelayLink?: (
		options: ConstructorParameters<typeof DesktopRemoteRelayLink>[0],
	) => Pick<DesktopRemoteRelayLink, "start" | "stop" | "reconnectNow">;
	readonly watchNetwork?: (onChange: () => void) => () => void;
}

/** 协调远程访问的 LAN 监听服务、多条 Relay 长连接、网络变化监听与抢占告警计时器。 */
export class RemoteTransportCoordinator {
	private lanServer: Pick<DesktopRemoteLanServer, "start" | "stop" | "listeningPort"> | undefined;
	/** Keyed by `relayLinkKey`: a pairing has a link on the current relay, and maybe old ones. */
	private readonly relayLinks = new Map<string, Pick<DesktopRemoteRelayLink, "start" | "stop" | "reconnectNow">>();
	private relayConflictTimer: ReturnType<typeof setTimeout> | undefined;
	private stopNetworkWatch: (() => void) | undefined;
	private currentError: string | undefined;

	constructor(private readonly host: RemoteTransportCoordinatorHost) {}

	get listeningPort(): number | undefined {
		return this.lanServer?.listeningPort;
	}

	get hasRelayConflict(): boolean {
		return this.relayConflictTimer !== undefined;
	}

	get error(): string | undefined {
		return this.currentError;
	}

	private setError(value: string | undefined): void {
		this.currentError = value;
		this.host.onStateChanged();
	}

	/** 按当前设备/待配对列表和云端配置收敛 LAN 服务与 Relay 连接（无配对则零驻留）。 */
	async reconcile(pairings: readonly LanDeviceCredential[], config: RemoteControlConfig): Promise<void> {
		if (pairings.length === 0) {
			this.stopNetworkWatch?.();
			this.stopNetworkWatch = undefined;
			await this.stopAllRelayLinks();
			await this.lanServer?.stop();
			this.lanServer = undefined;
			return;
		}
		this.stopNetworkWatch ??= (this.host.watchNetwork ?? watchNetworkChanges)(() => this.host.onNetworkChanged());
		if (!this.lanServer) {
			const server = (this.host.createLanServer ?? ((opts) => new DesktopRemoteLanServer(opts)))({
				identity: this.host.identity(),
				deviceId: this.host.deviceId,
				deviceName: this.host.deviceName,
				lookupDevice: (pairingId) => this.host.lookupDevice(pairingId),
				onDeviceHello: (device, hello) => this.host.onDeviceHello(device, hello),
				onManualHello: (hello, code, connectionId) => this.host.onManualHello(hello, code, connectionId),
				onAccepted: (kind, link) => this.host.onLanAccepted(kind, link),
				journalFor: (pairingId) => this.host.journalFor(pairingId),
			});
			this.lanServer = server;
			try {
				const port = await server.start(config.lanPort);
				if (port !== config.lanPort) {
					await this.host.onLanPortUpdated(port);
				}
				this.setError(undefined);
			} catch (error) {
				this.lanServer = undefined;
				this.setError(mainT("remote.lanPortUnavailable", { detail: describeRemoteError(error) }));
				log.warn("remote LAN server failed to start", { error: describeRemoteError(error) });
			}
		}
		const wanted = new Map<string, { readonly pairing: LanDeviceCredential; readonly relayBaseUrl: string }>();
		const current = config.cloudEnabled ? config.relayBaseUrl : undefined;
		if (current) {
			for (const pairing of pairings) {
				for (const relayBaseUrl of [current, ...this.host.legacyRelaysFor(pairing.id)]) {
					wanted.set(relayLinkKey(pairing.id, relayBaseUrl), { pairing, relayBaseUrl });
				}
			}
		}
		for (const [key, link] of [...this.relayLinks]) {
			if (wanted.has(key)) continue;
			await link.stop();
			this.relayLinks.delete(key);
		}
		for (const [key, { pairing, relayBaseUrl }] of wanted) {
			if (this.relayLinks.has(key)) continue;
			const desktopSecret = this.host.store.relaySecret(pairing.id);
			if (!desktopSecret) continue;
			const link = (this.host.createRelayLink ?? ((opts) => new DesktopRemoteRelayLink(opts)))({
				relayBaseUrl,
				pairingId: pairing.id,
				desktopSecret,
				mobileSecretHash: pairing.mobileSecretHash,
				identity: this.host.identity(),
				deviceId: this.host.deviceId,
				deviceName: this.host.deviceName,
				mobileIdentityKey: pairing.mobileIdentityKey,
				journal: this.host.journalFor(pairing.id),
				onConnection: (connection) => {
					this.host.onRelayConnection(pairing.id, connection);
				},
				onReplaced: () => this.relayReplaced(),
			});
			this.relayLinks.set(key, link);
			link.start();
		}
	}

	reconnectRelays(): void {
		for (const link of this.relayLinks.values()) link.reconnectNow();
	}

	async stopRelayLinks(pairingId: string): Promise<void> {
		for (const [key, link] of [...this.relayLinks]) {
			if (!key.startsWith(relayLinkKey(pairingId, ""))) continue;
			await link.stop();
			this.relayLinks.delete(key);
		}
	}

	async stopAllRelayLinks(): Promise<void> {
		for (const link of this.relayLinks.values()) await link.stop();
		this.relayLinks.clear();
	}

	async shutdown(): Promise<void> {
		await this.stopAllRelayLinks();
		if (this.relayConflictTimer) clearTimeout(this.relayConflictTimer);
		this.relayConflictTimer = undefined;
		this.stopNetworkWatch?.();
		this.stopNetworkWatch = undefined;
		await this.lanServer?.stop();
		this.lanServer = undefined;
	}

	private relayReplaced(): void {
		if (this.relayConflictTimer) clearTimeout(this.relayConflictTimer);
		this.relayConflictTimer = setTimeout(() => {
			this.relayConflictTimer = undefined;
			this.host.onStateChanged();
		}, RELAY_CONFLICT_NOTICE_MS);
		this.relayConflictTimer.unref?.();
		this.host.onStateChanged();
	}
}

function relayLinkKey(pairingId: string, relayBaseUrl: string): string {
	return `${pairingId} ${relayBaseUrl}`;
}
