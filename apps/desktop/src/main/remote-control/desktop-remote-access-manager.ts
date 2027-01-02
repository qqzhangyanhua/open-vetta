import type { RemoteRequest } from "@vetta/remote-control";
import {
	normalizeRelayBaseUrl,
	type RemoteConnection,
	type RemoteDevicePaired,
	type RemoteDeviceStatus,
	RemoteEventJournal,
	type RemoteHello,
	type RemoteHelloDecision,
	type RemoteIdentityKeyPair,
	randomToken,
	sha256Hex,
} from "@vetta/remote-control";
import type { RemoteControlConfig, RemoteControlDeviceRecord } from "../config/desktop-config-store.js";
import { getAppLogger } from "../logger.js";
import { DESKTOP_REMOTE_CAPABILITIES } from "./desktop-capabilities.js";
import {
	type DesktopRemoteAccessManagerOptions,
	describeRemoteError,
	type PendingApproval,
	type RemoteAccessState,
} from "./desktop-remote-access-types.js";
import type { RemoteDeviceLink } from "./desktop-remote-device-hub.js";
import { DesktopRemoteDeviceHub } from "./desktop-remote-device-hub.js";
import type { LanAcceptedLink, LanDeviceCredential } from "./desktop-remote-lan-server.js";
import type { DesktopRemoteMirror } from "./desktop-remote-mirror.js";
import { RemoteDesktopHostPool } from "./remote-desktop-host-pool.js";
import { pairingIdOf } from "./remote-device-pairings.js";
import { RemoteOperationError, toRemoteError } from "./remote-error-mapping.js";
import { RemoteInviteController } from "./remote-invite-controller.js";
import { createRemoteInviteMailbox } from "./remote-invite-mailbox.js";
import { listLanEndpoints } from "./remote-lan-endpoints.js";
import { probeRemoteRelay, type RemoteRelayProbeResult } from "./remote-relay-probe.js";
import { RemoteScreenShare } from "./remote-screen-share.js";
import { RemoteTransportCoordinator } from "./remote-transport-coordinator.js";

export type {
	DesktopRemoteAccessManagerOptions,
	DesktopRemoteDesktopController,
	RemoteAccessApprovalView,
	RemoteAccessDeviceView,
	RemoteAccessInviteCodeView,
	RemoteAccessInviteView,
	RemoteAccessNotifications,
	RemoteAccessState,
} from "./desktop-remote-access-types.js";

const log = getAppLogger("remote-access");
const DEFAULT_INVITE_TTL_MS = 10 * 60_000;
const MANUAL_LINK_LINGER_MS = 3_000;

/**
 * Owns everything about paired phones on the desktop side and enforces the
 * "no phone, no cost" rule: with no paired device and no outstanding invite
 * it holds no port, no relay socket and no runtime subscription. The LAN
 * server and relay links come up only for devices that exist; the session
 * mirror comes up only while a phone is actually online.
 */
export class DesktopRemoteAccessManager {
	/** Runtime resources follow pairing IDs; public device IDs survive credential rotation. */
	private readonly hub: DesktopRemoteDeviceHub;
	private mirror: DesktopRemoteMirror | undefined;
	private currentConfig: RemoteControlConfig = { cloudEnabled: true, devices: [] };
	private identityCache: RemoteIdentityKeyPair | undefined;
	private readonly transports: RemoteTransportCoordinator;
	private readonly desktopHosts: RemoteDesktopHostPool;
	private readonly invites: RemoteInviteController;
	private readonly screenShare: RemoteScreenShare;
	private readonly approvals = new Map<string, PendingApproval>();
	private pairingMutation: Promise<unknown> = Promise.resolve();
	private readonly pendingLinks = new Map<string, Set<RemoteConnection>>();
	private readonly pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly deviceClaims = new Map<string, Promise<void>>();
	private readonly lanLinks = new Map<string, Set<() => void>>();
	private readonly stateListeners = new Set<(state: RemoteAccessState) => void>();
	private stateNotice: ReturnType<typeof setTimeout> | undefined;
	private lastNotified: string | undefined;
	private readonly now: () => number;
	private readonly inviteTtlMs: number;

	constructor(private readonly options: DesktopRemoteAccessManagerOptions) {
		this.now = options.now ?? Date.now;
		this.inviteTtlMs = options.inviteTtlMs ?? DEFAULT_INVITE_TTL_MS;
		this.hub = new DesktopRemoteDeviceHub(
			{
				handleRequest: (pairingId, request, link) => this.handleRequest(pairingId, request, link),
				toRemoteError,
				onLinkOnline: (deviceId, link) =>
					void this.handleLinkOnline(deviceId, link).catch((error: unknown) =>
						log.warn("remote link online handling failed", { error: describeRemoteError(error) }),
					),
				onDeviceOnline: (deviceId) =>
					void this.handleDeviceOnline(deviceId).catch((error: unknown) =>
						log.warn("remote device online handling failed", { error: describeRemoteError(error) }),
					),
				onDeviceOffline: (deviceId) => {
					this.screenShare.forget(deviceId);
					this.mirror?.forgetDevice(deviceId);
					this.handleDeviceOffline();
				},
				onLinksChanged: () => this.stateChanged(),
			},
			{ offlineGraceMs: options.hubGraceMs },
		);
		this.screenShare = new RemoteScreenShare({
			permissions: options.screenPermissions ?? { screenAllowed: () => true, inputAllowed: () => true },
			hostFor: (deviceId) => this.desktopHosts.hostFor(deviceId),
			emit: (deviceId, status) => void this.hub.emit(deviceId, "screen.status", status).catch(() => undefined),
			notifyMissing: (deviceId, missing) =>
				this.options.notifications.screenPermissionMissing?.({
					deviceName: this.deviceForPairing(deviceId)?.name || "手机",
					...missing,
				}),
			pollMs: options.screenPermissionPollMs,
			readCursor: options.readCursor,
			emitCursor: (deviceId, cursor) => void this.hub.emit(deviceId, "screen.cursor", cursor).catch(() => undefined),
		});
		this.transports = new RemoteTransportCoordinator({
			store: options.store,
			deviceId: options.deviceId,
			deviceName: options.deviceName,
			identity: () => this.identity(),
			lookupDevice: (pairingId) => this.credentialFor(pairingId),
			onDeviceHello: (device, hello) => this.decideDeviceHello(device, hello),
			onManualHello: (hello, code, connectionId) => this.requestApproval(hello, code, connectionId),
			onLanAccepted: (kind, link) => this.handleLanAccepted(kind, link),
			onRelayConnection: (pairingId, connection) => {
				this.attachConnection(pairingId, { channel: "relay", connection });
			},
			journalFor: (pairingId) => this.journalForPairing(pairingId),
			legacyRelaysFor: (pairingId) => this.legacyRelaysFor(pairingId),
			onNetworkChanged: () => this.networkChanged(),
			onLanPortUpdated: async (port) => {
				this.config = await this.options.store.update((current) => ({ ...current, lanPort: port }));
			},
			onStateChanged: () => this.stateChanged(),
			createLanServer: options.createLanServer,
			createRelayLink: options.createRelayLink,
			watchNetwork: options.watchNetwork,
		});
		this.desktopHosts = new RemoteDesktopHostPool({
			controller: options.remoteDesktop,
			store: options.store,
			hub: this.hub,
			screenShare: this.screenShare,
			deviceId: options.deviceId,
			deviceName: options.deviceName,
			identity: () => this.identity(),
			activeRelayBaseUrl: () => (this.config.cloudEnabled ? this.config.relayBaseUrl : undefined),
			deviceForPairing: (pairingId) => this.deviceForPairing(pairingId),
			rememberScreenOnDemand: (deviceId) => this.rememberScreenOnDemand(deviceId),
		});
		this.invites = new RemoteInviteController({
			store: options.store,
			mailbox: options.inviteMailbox ?? createRemoteInviteMailbox(),
			deviceName: options.deviceName,
			now: this.now,
			inviteTtlMs: this.inviteTtlMs,
			identity: () => this.identity(),
			lanPort: () => this.transports.listeningPort,
			lanEndpoints: (port) => this.lanEndpoints(port),
			activeRelayBaseUrl: () => (this.config.cloudEnabled ? this.config.relayBaseUrl : undefined),
			onStateChanged: () => this.stateChanged(),
		});
	}

	// ---- public state ----

	/**
	 * Tells the settings page about every change as it happens (a phone coming or going,
	 * a channel switching, an invite or approval appearing) instead of it asking every
	 * second. Changes are gathered for a tick and only a different state is sent.
	 */
	onStateChanged(listener: (state: RemoteAccessState) => void): () => void {
		this.stateListeners.add(listener);
		return () => this.stateListeners.delete(listener);
	}

	private stateChanged(): void {
		if (this.stateNotice || this.stateListeners.size === 0) return;
		this.stateNotice = setTimeout(() => {
			this.stateNotice = undefined;
			const state = this.getState();
			const serialized = JSON.stringify(state);
			if (serialized === this.lastNotified) return;
			this.lastNotified = serialized;
			for (const listener of this.stateListeners) listener(state);
		}, 0);
		this.stateNotice.unref?.();
	}

	// Every change to what the settings page shows passes through this accessor.
	private get config(): RemoteControlConfig {
		return this.currentConfig;
	}

	private set config(value: RemoteControlConfig) {
		this.currentConfig = value;
		this.stateChanged();
	}

	getState(): RemoteAccessState {
		const port = this.transports.listeningPort;
		return {
			devices: this.config.devices.map((device) => ({
				id: device.id,
				name: device.name,
				claimed: device.mobileIdentityKey !== undefined,
				online: this.hub.isOnline(pairingIdOf(device)),
				channels: this.hub.onlineChannels(pairingIdOf(device)),
				desktopControl: device.desktopControl !== false,
				createdAt: device.createdAt,
				lastSeenAt: device.lastSeenAt,
			})),
			invite: this.invites.getView(),
			approvals: [...this.approvals.values()].map((approval) => ({
				id: approval.id,
				deviceName: approval.hello.deviceName,
				code: approval.code,
				requestedAt: approval.requestedAt,
			})),
			lanPort: port,
			lanEndpoints: port ? this.lanEndpoints(port) : [],
			cloudEnabled: this.config.cloudEnabled,
			relayBaseUrl: this.config.relayBaseUrl,
			defaultRelayBaseUrl: this.options.store.defaultRelayBaseUrl(),
			vaultAvailable: this.options.store.vaultAvailable(),
			error: this.transports.error,
			...(this.transports.hasRelayConflict ? { relayConflict: true } : {}),
		};
	}

	/**
	 * The machine woke up or changed networks: relay sockets opened before are most likely
	 * dead without knowing it, so reopen them now rather than after the silence timeout.
	 */
	reconnectRelays(): void {
		this.transports.reconnectRelays();
	}

	/** Phones also need this desktop's new LAN addresses to find it on the new network. */
	private networkChanged(): void {
		log.info("remote network changed; reopening relay links");
		this.reconnectRelays();
		for (const device of this.config.devices) {
			const pairingId = pairingIdOf(device);
			if (!this.hub.isOnline(pairingId)) continue;
			void this.hub.emit(pairingId, "device.status", this.deviceStatus(pairingId)).catch(() => undefined);
		}
		this.stateChanged();
	}

	/** Loads persisted devices and brings up transports only if any exist. */
	async restore(): Promise<void> {
		this.config = await this.options.store.restorePairings();
		await this.cleanupRetiredPairings();
		if (this.config.devices.length === 0) return;
		await this.reconcile();
	}

	async shutdown(): Promise<void> {
		await this.pairingMutation;
		for (const timer of this.pendingTimers.values()) clearTimeout(timer);
		this.pendingTimers.clear();
		for (const connections of this.pendingLinks.values()) {
			for (const connection of connections) await connection.close().catch(() => undefined);
		}
		this.pendingLinks.clear();
		this.invites.clear();
		for (const approval of this.approvals.values()) approval.resolve(false);
		this.approvals.clear();
		this.screenShare.stop();
		await this.hub.dropAll();
		this.mirror?.stop();
		this.mirror = undefined;
		await this.desktopHosts.stopAll(true);
		await this.transports.shutdown();
	}

	// ---- invites & devices ----

	createInvite(): Promise<RemoteAccessState> {
		return this.mutatePairings(async () => {
			if (!this.options.store.vaultAvailable()) throw new Error("remote credential storage unavailable");
			await this.discardInvite();
			const pairingId = randomToken(24);
			const expiresAt = this.now() + this.inviteTtlMs;
			const mobileSecret = randomToken(32);
			try {
				this.options.store.putMobileSecret(pairingId, mobileSecret);
				this.options.store.putRelaySecret(pairingId, randomToken(32));
				this.config = await this.options.store.update((current) => ({
					...current,
					pendingPairings: [
						...(current.pendingPairings ?? []),
						{
							pairingId,
							expiresAt,
							mobileSecretHash: sha256Hex(mobileSecret),
						},
					],
				}));
			} catch (error) {
				this.options.store.clearPairingSecrets(pairingId);
				throw error;
			}
			this.invites.activate(pairingId, expiresAt, (expiredPairingId) => {
				void this.expireInvite(expiredPairingId).catch((error: unknown) =>
					log.warn("remote invite expiry failed", { error: describeRemoteError(error) }),
				);
			});
			await this.reconcile();
			void this.invites.publishCode(pairingId);
			return this.getState();
		});
	}

	cancelInvite(): Promise<RemoteAccessState> {
		return this.mutatePairings(async () => {
			await this.discardInvite();
			return this.getState();
		});
	}

	private async discardInvite(): Promise<void> {
		const pairingId = this.invites.pairingId;
		if (!pairingId) return;
		this.config = await this.options.store.update((current) => ({
			...current,
			pendingPairings: current.pendingPairings?.filter((pending) => pending.pairingId !== pairingId),
			retiredPairingIds: [...(current.retiredPairingIds ?? []), pairingId],
		}));
		this.invites.clear();
		await this.disposePairing(pairingId);
		await this.reconcile();
	}

	revokeDevice(id: string): Promise<RemoteAccessState> {
		return this.mutatePairings(async () => {
			const device = this.config.devices.find((entry) => entry.id === id);
			if (!device) return this.getState();
			this.config = await this.options.store.update((current) => ({
				...current,
				devices: current.devices.filter((entry) => entry.id !== id),
				retiredPairingIds: [...(current.retiredPairingIds ?? []), pairingIdOf(device)],
			}));
			const pairingId = pairingIdOf(device);
			if (this.hub.isOnline(pairingId)) await this.hub.emit(pairingId, "device.revoked").catch(() => undefined);
			await this.disposePairing(pairingId);
			await this.reconcile();
			return this.getState();
		});
	}

	private async disposePairing(pairingId: string): Promise<void> {
		clearTimeout(this.pendingTimers.get(pairingId));
		this.pendingTimers.delete(pairingId);
		for (const connection of this.pendingLinks.get(pairingId) ?? []) await connection.close().catch(() => undefined);
		this.pendingLinks.delete(pairingId);
		this.screenShare.forget(pairingId);
		await this.hub.drop(pairingId);
		await this.desktopHosts.forgetDevice(pairingId);
		await this.transports.stopRelayLinks(pairingId);
		this.lanLinks.delete(pairingId);
		await this.cleanupRetiredPairings();
	}

	private async cleanupRetiredPairings(): Promise<void> {
		try {
			this.config = await this.options.store.cleanupRetiredPairings();
		} catch (error) {
			log.warn("retired pairing credential cleanup will retry on restart", { error: describeRemoteError(error) });
		}
	}

	private mutatePairings<T>(action: () => Promise<T>): Promise<T> {
		const result = this.pairingMutation.then(action);
		this.pairingMutation = result.catch(() => undefined);
		return result;
	}

	renameDevice(id: string, name: string): Promise<RemoteAccessState> {
		return this.mutatePairings(() => this.updateRenameDevice(id, name));
	}

	private async updateRenameDevice(id: string, name: string): Promise<RemoteAccessState> {
		const trimmed = name.trim().slice(0, 64);
		if (trimmed) {
			await this.options.store.patchDevice(id, { name: trimmed, renamed: true });
			this.config = await this.options.store.read();
		}
		return this.getState();
	}

	/**
	 * Lets one phone view and operate this desktop's screen, or takes that back. The phone
	 * hears it at once, so its remote control shows why the screen is not there.
	 */
	setDesktopControl(id: string, enabled: boolean): Promise<RemoteAccessState> {
		return this.mutatePairings(() => this.updateSetDesktopControl(id, enabled));
	}

	private async updateSetDesktopControl(id: string, enabled: boolean): Promise<RemoteAccessState> {
		const device = this.config.devices.find((entry) => entry.id === id);
		if (!device) return this.getState();
		const pairingId = pairingIdOf(device);
		await this.options.store.patchDevice(id, { desktopControl: enabled });
		this.config = await this.options.store.read();
		this.stateChanged();
		if (enabled) {
			if (this.hub.isOnline(pairingId)) void this.desktopHosts.start(pairingId);
		} else {
			this.screenShare.forget(pairingId);
			await this.desktopHosts.stopDevice(pairingId);
		}
		if (this.hub.isOnline(pairingId)) {
			await this.hub.emit(pairingId, "device.status", this.deviceStatus(pairingId)).catch(() => undefined);
		}
		log.info("remote desktop control changed", { pairingId: id.slice(0, 6), enabled });
		return this.getState();
	}

	/**
	 * Moves access away from this network to another relay, or back to the default one
	 * (`undefined`). Connected phones hear the new address first, so they follow instead
	 * of losing the relay; the current QR code, made for the old relay, is replaced.
	 */
	setRelayBaseUrl(value: string | undefined): Promise<RemoteAccessState> {
		return this.mutatePairings(() => this.updateSetRelayBaseUrl(value));
	}

	private async updateSetRelayBaseUrl(value: string | undefined): Promise<RemoteAccessState> {
		const typed = value?.trim();
		const normalized = typed ? normalizeRelayBaseUrl(typed) : undefined;
		if (typed && !normalized) throw new Error("invalid relay address");
		const fallback = this.options.store.defaultRelayBaseUrl();
		const stored = normalized === fallback ? undefined : normalized;
		const next = stored ?? fallback;
		if (next === this.config.relayBaseUrl) return this.getState();
		for (const device of this.config.devices) {
			if (!this.hub.isOnline(pairingIdOf(device))) continue;
			await this.hub
				.emit(pairingIdOf(device), "device.status", {
					...this.deviceStatus(pairingIdOf(device)),
					relayBaseUrl: next,
				})
				.catch(() => undefined);
		}
		this.config = await this.options.store.update((current) => ({ ...current, relayBaseUrl: stored }));
		await this.transports.stopAllRelayLinks();
		await this.desktopHosts.stopAll();
		await this.discardInvite();
		await this.reconcile();
		for (const device of this.config.devices) {
			if (this.hub.isOnline(pairingIdOf(device))) void this.desktopHosts.start(pairingIdOf(device));
		}
		log.info("remote relay changed", { custom: stored !== undefined });
		return this.getState();
	}

	/** Whether a relay address answers, and whether it can hold connection codes. */
	testRelay(value: string): Promise<RemoteRelayProbeResult> {
		const normalized = normalizeRelayBaseUrl(value.trim());
		if (!normalized) return Promise.resolve("unreachable");
		return (this.options.probeRelay ?? probeRemoteRelay)(normalized);
	}

	setCloudEnabled(enabled: boolean): Promise<RemoteAccessState> {
		return this.mutatePairings(() => this.updateSetCloudEnabled(enabled));
	}

	private async updateSetCloudEnabled(enabled: boolean): Promise<RemoteAccessState> {
		this.config = await this.options.store.update((current) => ({ ...current, cloudEnabled: enabled }));
		this.config = await this.options.store.read();
		await this.reconcile();
		return this.getState();
	}

	async approvePairing(id: string, allow: boolean): Promise<RemoteAccessState> {
		const approval = this.approvals.get(id);
		if (approval) {
			this.approvals.delete(id);
			approval.resolve(allow);
			this.stateChanged();
		}
		return this.getState();
	}

	// ---- transports & pairing admission ----

	private reconcile(): Promise<void> {
		return this.transports.reconcile(this.pairings(), this.config);
	}

	/**
	 * A phone paired before the default relay moved still looks for this desktop on the old
	 * one. Until the phone has been told the current address (`device.status` carries it and
	 * the phone follows), the desktop waits for it there as well.
	 */
	private legacyRelaysFor(pairingId: string): string[] {
		const current = this.config.relayBaseUrl;
		const device = this.deviceForPairing(pairingId);
		if (!device || device.relayAnnounced === current || current !== this.options.store.defaultRelayBaseUrl()) {
			return [];
		}
		return (this.options.legacyRelayBaseUrls ?? []).filter((url) => url !== current);
	}

	/** The phone now knows the current relay; its link on an old one closes with the next reconcile. */
	private async rememberRelayAnnounced(pairingId: string): Promise<void> {
		const relay = this.config.cloudEnabled ? this.config.relayBaseUrl : undefined;
		const device = this.deviceForPairing(pairingId);
		if (!relay || !device || device.relayAnnounced === relay) return;
		try {
			await this.options.store.patchDevice(device.id, { relayAnnounced: relay }, pairingId);
			this.config = await this.options.store.read();
		} catch (error) {
			log.warn("remote relay announcement save failed", {
				pairingId: pairingId.slice(0, 6),
				error: describeRemoteError(error),
			});
		}
	}

	private journalForPairing(pairingId: string) {
		// A competing invitation claimant must never replay the winner's device history.
		return this.deviceForPairing(pairingId) ? this.hub.journalFor(pairingId) : new RemoteEventJournal();
	}

	private deviceForPairing(pairingId: string): RemoteControlDeviceRecord | undefined {
		return this.config.devices.find((device) => pairingIdOf(device) === pairingId);
	}

	private pairings(): LanDeviceCredential[] {
		return [
			...this.config.devices.map((device) => ({
				id: pairingIdOf(device),
				mobileSecretHash: device.mobileSecretHash,
				mobileIdentityKey: device.mobileIdentityKey,
			})),
			...(this.config.pendingPairings ?? [])
				.filter((pending) => pending.expiresAt > this.now())
				.map((pending) => ({
					id: pending.pairingId,
					mobileSecretHash: pending.mobileSecretHash,
					mobileIdentityKey: pending.mobileIdentityKey,
				})),
		];
	}

	private credentialFor(pairingId: string): LanDeviceCredential | undefined {
		return this.pairings().find((pairing) => pairing.id === pairingId);
	}

	private decideDeviceHello(device: LanDeviceCredential, hello: RemoteHello): RemoteHelloDecision {
		const current = this.credentialFor(device.id);
		if (!current || (current.mobileIdentityKey && current.mobileIdentityKey !== hello.identityKey)) {
			return { kind: "reject", reason: "pairing is no longer available" };
		}
		return { kind: "approve" };
	}

	private attachConnection(pairingId: string, link: RemoteDeviceLink): () => void {
		if (this.deviceForPairing(pairingId)) return this.hub.attach(pairingId, link);
		// Pending invitations must not join the device hub: another claimant could otherwise
		// receive the winner's traffic while its own unpinned handshake is still outstanding.
		const pending = this.pendingLinks.get(pairingId) ?? new Set<RemoteConnection>();
		pending.add(link.connection);
		this.pendingLinks.set(pairingId, pending);
		const removePending = () => {
			pending.delete(link.connection);
			if (!pending.size) this.pendingLinks.delete(pairingId);
		};
		const requests: RemoteRequest[] = [];
		let admitting = false;
		let detach: (() => void) | undefined;
		const stop = link.connection.onEvent((event) => {
			if (
				event.type === "state" &&
				(event.state === "closed" || event.state === "failed" || event.state === "reconnecting")
			) {
				removePending();
				stop();
				return;
			}
			if (event.type === "remote-request") {
				if (requests.length >= 32) void link.connection.close();
				else requests.push(event.request);
			}
			if (event.type !== "peer-authenticated" || admitting) return;
			const snapshot = link.connection.getSnapshot();
			if (!snapshot.peerIdentityKey) return;
			admitting = true;
			void this.claim(pairingId, snapshot.peerIdentityKey, snapshot.peerDeviceName)
				.then(async () => {
					const device = this.deviceForPairing(pairingId);
					const current = link.connection.getSnapshot();
					if (
						device?.mobileIdentityKey !== snapshot.peerIdentityKey ||
						current.peerIdentityKey !== snapshot.peerIdentityKey
					) {
						throw new Error("pairing identity changed");
					}
					if (current.state !== "online") return;
					stop();
					removePending();
					link.connection.adoptEventJournal(this.hub.journalFor(pairingId));
					detach = this.hub.attach(pairingId, link);
					for (const request of requests) {
						try {
							const payload = await this.handleRequest(pairingId, request, link);
							await link.connection.respond(request.requestId, { success: true, payload });
						} catch (error) {
							await link.connection
								.respond(request.requestId, { success: false, error: toRemoteError(error) })
								.catch(() => undefined);
						}
					}
				})
				.catch((error: unknown) => {
					log.warn("remote pairing admission failed", { error: describeRemoteError(error) });
					removePending();
					stop();
					void link.connection.close();
				});
		});
		return () => {
			removePending();
			stop();
			detach?.();
		};
	}

	private async handleRequest(pairingId: string, request: RemoteRequest, link: RemoteDeviceLink): Promise<unknown> {
		const device = this.deviceForPairing(pairingId);
		if (!device?.mobileIdentityKey || device.mobileIdentityKey !== link.connection.getSnapshot().peerIdentityKey) {
			throw new RemoteOperationError("unauthorized", "pairing is no longer available");
		}
		return request.method === "screen.subscribe"
			? this.desktopHosts.subscribeScreen(pairingId, request.payload)
			: this.requireMirror().handleRequest(request, pairingId);
	}

	private claim(pairingId: string, identityKey: string, name: string | undefined): Promise<void> {
		const active = this.deviceClaims.get(pairingId);
		if (active) return active;
		const claim = this.mutatePairings(async () => {
			if (this.deviceForPairing(pairingId)) return;
			const result = await this.options.store.completePairing(pairingId, identityKey, name, this.now());
			this.config = result.config;
			clearTimeout(this.pendingTimers.get(pairingId));
			this.pendingTimers.delete(pairingId);
			this.invites.clearIfMatching(pairingId);
			// Replacement retires the old connection without telling the same phone to erase its new pairing.
			for (const retired of result.retired) await this.disposePairing(retired);
			await this.transports.stopRelayLinks(pairingId);
			await this.reconcile();
			await this.cleanupRetiredPairings();
		}).finally(() => {
			if (this.deviceClaims.get(pairingId) === claim) this.deviceClaims.delete(pairingId);
		});
		this.deviceClaims.set(pairingId, claim);
		return claim;
	}

	private requestApproval(hello: RemoteHello, code: string, connectionId: string): Promise<boolean> {
		return new Promise<boolean>((resolve) => {
			const approval: PendingApproval = { id: connectionId, hello, code, requestedAt: this.now(), resolve };
			this.approvals.set(connectionId, approval);
			this.stateChanged();
			this.options.notifications.pairingRequested({ deviceName: hello.deviceName, code });
			const timer = setTimeout(() => {
				if (this.approvals.get(connectionId) === approval) {
					this.approvals.delete(connectionId);
					this.stateChanged();
					resolve(false);
				}
			}, 5 * 60_000);
			timer.unref?.();
		});
	}

	private handleLanAccepted(
		kind: { readonly type: "device"; readonly id: string } | { readonly type: "manual" },
		link: LanAcceptedLink,
	): void {
		if (kind.type === "device") {
			const detach = this.attachConnection(kind.id, { channel: "lan", connection: link.connection });
			const set = this.lanLinks.get(kind.id) ?? new Set();
			set.add(detach);
			this.lanLinks.set(kind.id, set);
			return;
		}
		// Manual pairing: once the person approved and the handshake finished,
		// mint the device and hand the phone its long-lived credential over the
		// encrypted link. The phone then reconnects on the normal path.
		const unsubscribe = link.connection.onEvent((event) => {
			if (event.type === "peer-authenticated") {
				unsubscribe();
				void this.finishManualPairing(link.connection, link.peerIdentityKey()).catch((error: unknown) => {
					log.warn("remote manual pairing failed", { error: describeRemoteError(error) });
					void link.connection.close();
				});
			} else if (event.type === "state" && (event.state === "failed" || event.state === "closed")) {
				unsubscribe();
			}
		});
	}

	private async finishManualPairing(connection: RemoteConnection, peerIdentityKey: string | undefined): Promise<void> {
		if (!peerIdentityKey) {
			await connection.close();
			return;
		}
		const pairingId = randomToken(24);
		const mobileSecret = randomToken(32);
		const relaySecret = randomToken(32);
		this.options.store.putRelaySecret(pairingId, relaySecret);
		await this.mutatePairings(async () => {
			this.config = await this.options.store.update((current) => ({
				...current,
				pendingPairings: [
					...(current.pendingPairings ?? []),
					{
						pairingId,
						mobileSecretHash: sha256Hex(mobileSecret),
						mobileIdentityKey: peerIdentityKey,
						expiresAt: this.now() + this.inviteTtlMs,
					},
				],
			}));
			await this.reconcile();
		});
		const port = this.transports.listeningPort;
		const expiry = setTimeout(
			() =>
				void this.mutatePairings(async () => {
					if (this.deviceForPairing(pairingId)) return;
					this.config = await this.options.store.update((current) => ({
						...current,
						pendingPairings: current.pendingPairings?.filter((pending) => pending.pairingId !== pairingId),
						retiredPairingIds: [...(current.retiredPairingIds ?? []), pairingId],
					}));
					await this.disposePairing(pairingId);
					await this.reconcile();
				}).catch((error: unknown) =>
					log.warn("remote manual pairing expiry failed", { error: describeRemoteError(error) }),
				),
			this.inviteTtlMs,
		);
		expiry.unref?.();
		this.pendingTimers.set(pairingId, expiry);
		const paired: RemoteDevicePaired = {
			pairingId,
			mobileSecret,
			desktopName: this.options.deviceName,
			lanEndpoints: port ? this.lanEndpoints(port) : [],
			relayBaseUrl: this.config.cloudEnabled ? this.config.relayBaseUrl : undefined,
		};
		try {
			await connection.emitEvent("device.paired", paired);
		} catch (error) {
			log.warn("remote manual pairing handoff failed", { error: describeRemoteError(error) });
		}
		const timer = setTimeout(() => void connection.close().catch(() => undefined), MANUAL_LINK_LINGER_MS);
		timer.unref?.();
		log.info("remote device paired manually", { pairingId: pairingId.slice(0, 6) });
	}

	// ---- hub callbacks ----

	private async handleLinkOnline(deviceId: string, link: RemoteDeviceLink): Promise<void> {
		const { channel, connection } = link;
		const device = this.deviceForPairing(deviceId);
		if (!device) return;
		const snapshot = connection.getSnapshot();
		if (snapshot.peerIdentityKey !== device.mobileIdentityKey) {
			await connection.close();
			return;
		}
		// Before any await: the screen host started for this phone right after reads it.
		if (snapshot.peerCapabilities) {
			this.desktopHosts.notePeerScreenCapability(
				deviceId,
				snapshot.peerCapabilities.screen === true,
				device.screenOnDemand === true,
			);
		}

		// A phone renamed since pairing (or paired before its name was kept) shows its current name,
		// unless the name was chosen on this desktop.
		const name = device.renamed ? undefined : snapshot.peerDeviceName?.trim();
		// Only a "last seen" time and the name: failing to save them must not keep the phone from being served.
		try {
			await this.options.store.patchDevice(
				device.id,
				{
					lastSeenAt: this.now(),
					...(name && name !== device.name ? { name } : {}),
				},
				deviceId,
			);
			this.config = await this.options.store.read();
		} catch (error) {
			log.warn("remote device last-seen save failed", {
				pairingId: deviceId.slice(0, 6),
				error: describeRemoteError(error),
			});
		}
		if (!this.deviceForPairing(deviceId)) {
			await connection.close();
			return;
		}
		const told = await this.hub.emitToLink(deviceId, link, "device.status", this.deviceStatus(deviceId)).then(
			() => true,
			() => false,
		);
		if (told) await this.rememberRelayAnnounced(deviceId);
		log.info("remote link online", { pairingId: deviceId.slice(0, 6), channel });
		// The screen may have gone while this link was reconnecting; the phone never counted as
		// offline (the grace period covers a brief absence), so nothing else would bring it back.
		if (channel !== "p2p") void this.desktopHosts.start(deviceId);
	}

	private async handleDeviceOnline(deviceId: string): Promise<void> {
		const device = this.deviceForPairing(deviceId);
		if (!device) return;
		if (!this.mirror) {
			this.mirror = this.options.createMirror(
				(name, payload, sessionId) => this.hub.broadcast(name, payload, sessionId),
				() => this.deviceStatus(),
				(targetDeviceId, name, payload, sessionId) => this.hub.emit(targetDeviceId, name, payload, sessionId),
			);
			try {
				await this.mirror.start();
			} catch (error) {
				log.warn("remote mirror failed to start", { error: describeRemoteError(error) });
			}
		}
		void this.desktopHosts.start(deviceId);
	}

	private handleDeviceOffline(): void {
		if (this.hub.hasOnlineDevices()) return;
		this.mirror?.stop();
		this.mirror = undefined;
		this.desktopHosts.stopAllDetached();
		log.info("remote mirror stopped: no phone online");
	}

	private async rememberScreenOnDemand(deviceId: string): Promise<void> {
		const device = this.deviceForPairing(deviceId);
		if (!device) return;
		try {
			await this.options.store.patchDevice(device.id, { screenOnDemand: true }, deviceId);
			this.config = await this.options.store.read();
		} catch (error) {
			log.warn("remote device screen mode save failed", {
				pairingId: deviceId.slice(0, 6),
				error: describeRemoteError(error),
			});
		}
	}

	private requireMirror(): DesktopRemoteMirror {
		if (!this.mirror) {
			this.mirror = this.options.createMirror(
				(name, payload, sessionId) => this.hub.broadcast(name, payload, sessionId),
				() => this.deviceStatus(),
				(deviceId, name, payload, sessionId) => this.hub.emit(deviceId, name, payload, sessionId),
			);
			void this.mirror.start();
		}
		return this.mirror;
	}

	// ---- helpers ----

	private identity(): RemoteIdentityKeyPair {
		this.identityCache ??= this.options.store.identity();
		return this.identityCache;
	}

	/** With `deviceId`, also says whether that phone may use the desktop's screen. */
	private deviceStatus(deviceId?: string): RemoteDeviceStatus {
		const port = this.transports.listeningPort;
		const device = deviceId ? this.deviceForPairing(deviceId) : undefined;
		return {
			deviceName: this.options.deviceName,
			osLabel: this.options.osLabel,
			lanEndpoints: port ? this.lanEndpoints(port) : [],
			relayEnabled: this.config.cloudEnabled && Boolean(this.config.relayBaseUrl),
			runningSessionCount: this.options.runningSessionCount(),
			fileRead: DESKTOP_REMOTE_CAPABILITIES.fileRead === true,
			screen: DESKTOP_REMOTE_CAPABILITIES.screen === true,
			toolResult: DESKTOP_REMOTE_CAPABILITIES.toolResult === true,
			actions: DESKTOP_REMOTE_CAPABILITIES.actions === true,
			pluginViews: DESKTOP_REMOTE_CAPABILITIES.pluginViews === true,
			swarm: true,
			swarmDetail: true,
			...(device ? { desktopControl: device.desktopControl !== false } : {}),
			...(this.config.cloudEnabled && this.config.relayBaseUrl ? { relayBaseUrl: this.config.relayBaseUrl } : {}),
		};
	}

	private lanEndpoints(port: number): string[] {
		return (this.options.listLanEndpoints ?? listLanEndpoints)(port);
	}

	private async expireInvite(pairingId: string): Promise<void> {
		await this.mutatePairings(async () => {
			if (this.invites.pairingId === pairingId) await this.discardInvite();
		});
	}
}
