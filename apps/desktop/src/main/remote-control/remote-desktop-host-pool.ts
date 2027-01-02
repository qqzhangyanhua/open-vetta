import { decodePublicKey, RemoteConnection, type RemoteIdentityKeyPair } from "@vetta/remote-control";
import type { RemoteControlDeviceRecord } from "../config/desktop-config-store.js";
import { getAppLogger } from "../logger.js";
import { DESKTOP_REMOTE_CAPABILITIES } from "./desktop-capabilities.js";
import { type DesktopRemoteDesktopController, describeRemoteError } from "./desktop-remote-access-types.js";
import type { DesktopRemoteDesktopHostHandle } from "./desktop-remote-desktop-host.js";
import type { DesktopRemoteDeviceHub } from "./desktop-remote-device-hub.js";
import type { RemoteDeviceStore } from "./remote-device-store.js";
import { RemoteOperationError } from "./remote-error-mapping.js";
import type { RemoteScreenShare } from "./remote-screen-share.js";

const log = getAppLogger("remote-access");

export interface RemoteDesktopHostPoolHost {
	readonly controller: DesktopRemoteDesktopController | undefined;
	readonly store: RemoteDeviceStore;
	readonly hub: DesktopRemoteDeviceHub;
	readonly screenShare: RemoteScreenShare;
	readonly deviceId: string;
	readonly deviceName: string;
	readonly identity: () => RemoteIdentityKeyPair;
	readonly activeRelayBaseUrl: () => string | undefined;
	readonly deviceForPairing: (pairingId: string) => RemoteControlDeviceRecord | undefined;
	readonly rememberScreenOnDemand: (deviceId: string) => Promise<void>;
}

/** 管理每个配对设备的远程桌面 WebRTC P2P Host 实例、按需采集升级与掉线自恢复。 */
export class RemoteDesktopHostPool {
	private readonly desktopHosts = new Map<string, DesktopRemoteDesktopHostHandle>();
	private readonly desktopHostStarts = new Set<string>();
	private readonly desktopHostStops = new Map<string, Promise<void>>();
	/** Phones that declared `screen` in their hello and so subscribe to it on demand. */
	private readonly screenOnDemand = new Map<string, boolean>();
	/** Whether each running host captures on demand, to replace one that does not. */
	private readonly hostOnDemand = new Map<string, boolean>();

	constructor(private readonly host: RemoteDesktopHostPoolHost) {}

	hostFor(deviceId: string): DesktopRemoteDesktopHostHandle | undefined {
		return this.desktopHosts.get(deviceId);
	}

	/** 记录对端握手声明的按需屏幕能力；必须在任何异步等待前调用以供随后的 Host 启动读取。 */
	notePeerScreenCapability(deviceId: string, screenDeclared: boolean, persistedOnDemand: boolean): void {
		this.screenOnDemand.set(deviceId, screenDeclared);
		if (screenDeclared && !persistedOnDemand) {
			void this.host.rememberScreenOnDemand(deviceId);
		}
	}

	async start(deviceId: string): Promise<void> {
		const controller = this.host.controller;
		const relayBaseUrl = this.host.activeRelayBaseUrl();
		const desktopSecret = this.host.store.relaySecret(deviceId);
		if (!controller || !relayBaseUrl || !desktopSecret) return;
		// The screen is shared only with a phone the person allowed it for.
		if (this.host.deviceForPairing(deviceId)?.desktopControl === false) return;
		if (this.desktopHosts.has(deviceId) || this.desktopHostStarts.has(deviceId)) return;
		this.desktopHostStarts.add(deviceId);
		try {
			// A host still stopping would be handed back instead of a new one.
			await this.desktopHostStops.get(deviceId)?.catch(() => undefined);
			const onDemand = this.capturesOnDemand(deviceId);
			const hostHandle = await controller.start({
				relayBaseUrl,
				pairingId: deviceId,
				desktopSecret,
				screenOnDemand: onDemand,
			});
			if (!this.host.hub.isOnline(deviceId)) {
				await hostHandle.stop();
				return;
			}
			const device = this.host.deviceForPairing(deviceId);
			// Turned off, or never claimed, while the host was starting.
			if (!device?.mobileIdentityKey || device.desktopControl === false) {
				await hostHandle.stop();
				return;
			}
			const connection = new RemoteConnection(hostHandle.controlTransport, {
				role: "desktop",
				handshake: "accept",
				deviceId: this.host.deviceId,
				deviceName: this.host.deviceName,
				capabilities: DESKTOP_REMOTE_CAPABILITIES,
				identity: this.host.identity(),
				expectedPeerIdentityKey: decodePublicKey(device.mobileIdentityKey),
				journal: this.host.hub.journalFor(deviceId),
				onHello: () => ({ kind: "approve" }),
				logger: {
					debug: (message, fields) => log.debug(message, fields),
					info: (message, fields) => log.info(message, fields),
					warn: (message, fields) => log.warn(message, fields),
				},
			});
			this.desktopHosts.set(deviceId, hostHandle);
			this.hostOnDemand.set(deviceId, onDemand);
			const detach = this.host.hub.attach(deviceId, { channel: "p2p", connection });
			let released = false;
			const release = (): void => {
				if (released) return;
				released = true;
				unsubscribe();
				detach();
				if (this.desktopHosts.get(deviceId) === hostHandle) {
					this.desktopHosts.delete(deviceId);
					this.hostOnDemand.delete(deviceId);
				}
				const stopped = hostHandle.stop();
				this.desktopHostStops.set(deviceId, stopped);
				void stopped.finally(() => {
					if (this.desktopHostStops.get(deviceId) === stopped) this.desktopHostStops.delete(deviceId);
					if (this.host.hub.onlineChannels(deviceId).some((activeChannel) => activeChannel !== "p2p")) {
						void this.start(deviceId);
					}
				});
			};
			const unsubscribe = connection.onEvent((event) => {
				if (
					event.type === "state" &&
					(event.state === "closed" || event.state === "failed" || event.state === "reconnecting")
				) {
					release();
				}
			});
			try {
				await connection.connect();
			} catch (error) {
				release();
				throw error;
			}
			// A phone that kept the screen open across a dropped P2P link sees it again.
			await this.host.screenShare.hostReady(deviceId);
		} catch (error) {
			log.warn("remote desktop host failed to start", {
				deviceId: deviceId.slice(0, 6),
				error: describeRemoteError(error),
			});
		} finally {
			this.desktopHostStarts.delete(deviceId);
		}
	}

	async subscribeScreen(deviceId: string, payload: unknown): Promise<unknown> {
		const fields =
			typeof payload === "object" && payload !== null ? (payload as { active?: unknown; cursor?: unknown }) : {};
		const active = fields.active;
		if (typeof active !== "boolean") throw new RemoteOperationError("invalid_frame", "screen.subscribe needs active");
		const device = this.host.deviceForPairing(deviceId);
		if (active && device?.desktopControl === false) {
			throw new RemoteOperationError("forbidden", "This desktop does not share its screen with this phone");
		}
		if (active && !this.capturesOnDemand(deviceId)) {
			// Only a phone that captures on demand subscribes. Over the relay its handshake did
			// not say so, and its host streams the whole time: remember it, and replace that host.
			this.screenOnDemand.set(deviceId, true);
			await this.host.rememberScreenOnDemand(deviceId);
			if (this.hostOnDemand.get(deviceId) === false) {
				log.info("remote desktop host restarts to capture on demand", { pairingId: deviceId.slice(0, 6) });
				await this.desktopHosts
					.get(deviceId)
					?.stop()
					.catch(() => undefined);
			}
		}
		return this.host.screenShare.subscribe(deviceId, active, fields.cursor === true);
	}

	async stopDevice(deviceId: string): Promise<void> {
		await this.desktopHosts
			.get(deviceId)
			?.stop()
			.catch(() => undefined);
		this.desktopHosts.delete(deviceId);
	}

	async forgetDevice(deviceId: string): Promise<void> {
		this.screenOnDemand.delete(deviceId);
		this.hostOnDemand.delete(deviceId);
		await this.stopDevice(deviceId);
		this.desktopHostStarts.delete(deviceId);
	}

	stopAllDetached(): void {
		for (const [deviceId, hostHandle] of this.desktopHosts) {
			void hostHandle.stop().finally(() => this.desktopHosts.delete(deviceId));
		}
	}

	async stopAll(clearStarts = false): Promise<void> {
		for (const hostHandle of this.desktopHosts.values()) await hostHandle.stop().catch(() => undefined);
		this.desktopHosts.clear();
		if (clearStarts) this.desktopHostStarts.clear();
	}

	/** Said in this phone's handshake, or learnt earlier and kept with its pairing. */
	private capturesOnDemand(deviceId: string): boolean {
		return this.screenOnDemand.get(deviceId) ?? this.host.deviceForPairing(deviceId)?.screenOnDemand === true;
	}
}
