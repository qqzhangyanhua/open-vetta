import type { RemoteDeviceStatus, RemoteHello, RemoteScreenCursor } from "@vetta/remote-control";
import type { DesktopRemoteDesktopHostHandle } from "./desktop-remote-desktop-host.js";
import type { DesktopRemoteDeviceHub, RemoteChannel } from "./desktop-remote-device-hub.js";
import type { DesktopRemoteLanServer } from "./desktop-remote-lan-server.js";
import type { DesktopRemoteMirror } from "./desktop-remote-mirror.js";
import type { DesktopRemoteRelayLink } from "./desktop-remote-relay-link.js";
import type { RemoteDeviceStore } from "./remote-device-store.js";
import type { RemoteInviteMailbox } from "./remote-invite-mailbox.js";
import type { RemoteRelayProbeResult } from "./remote-relay-probe.js";
import type { ScreenSharePermissions } from "./remote-screen-share.js";

export interface RemoteAccessDeviceView {
	readonly id: string;
	readonly name: string;
	readonly claimed: boolean;
	readonly online: boolean;
	readonly channels: readonly RemoteChannel[];
	/** May view and operate this desktop's screen. */
	readonly desktopControl: boolean;
	readonly createdAt: number;
	readonly lastSeenAt?: number;
}

export interface RemoteAccessInviteView {
	readonly pairingId: string;
	readonly inviteUri: string;
	/**
	 * What the QR code shows (ADR-0138): just the connection code and password once they are
	 * on the relay, the whole pairing URI when there is no code; undefined while the code is
	 * still being left on the relay, so the QR code does not change under a phone's camera.
	 */
	readonly qrText?: string;
	readonly expiresAt: number;
	/** The same invite as a connection code and password, for a phone that is not here (ADR-0136). */
	readonly code?: RemoteAccessInviteCodeView;
}

export interface RemoteAccessInviteCodeView {
	/** "K7Q2-9MXD" */
	readonly code: string;
	readonly password: string;
	/** Being sealed and left on the relay; ready once a phone can fetch it; failed when the relay refused. */
	readonly status: "preparing" | "ready" | "failed";
}

export interface InviteCode {
	readonly code: string;
	readonly password: string;
	readonly boxUrl: string;
	readonly token: string;
	readonly status: RemoteAccessInviteCodeView["status"];
}

export interface RemoteAccessApprovalView {
	readonly id: string;
	readonly deviceName: string;
	readonly code: string;
	readonly requestedAt: number;
}

export interface RemoteAccessState {
	readonly devices: readonly RemoteAccessDeviceView[];
	readonly invite?: RemoteAccessInviteView;
	readonly approvals: readonly RemoteAccessApprovalView[];
	readonly lanPort?: number;
	readonly lanEndpoints: readonly string[];
	readonly cloudEnabled: boolean;
	readonly relayBaseUrl?: string;
	/** The relay this build uses when none is set, for "restore default". */
	readonly defaultRelayBaseUrl?: string;
	readonly vaultAvailable: boolean;
	readonly error?: string;
	/** Another Vetta on this machine holds the same pairings and keeps taking the relay from this one. */
	readonly relayConflict?: boolean;
}

export interface RemoteAccessNotifications {
	pairingRequested(request: { readonly deviceName: string; readonly code: string }): void;
	/** A phone opened the screen but macOS withholds Screen Recording or Accessibility (ADR-0140). */
	screenPermissionMissing?(request: {
		readonly deviceName: string;
		readonly screen: boolean;
		readonly input: boolean;
	}): void;
}

export interface DesktopRemoteDesktopController {
	start(options: {
		readonly relayBaseUrl: string;
		readonly pairingId: string;
		readonly desktopSecret: string;
		/** The phone declared `screen`: capture only while it subscribes (ADR-0140). */
		readonly screenOnDemand: boolean;
	}): Promise<DesktopRemoteDesktopHostHandle>;
}

export interface DesktopRemoteAccessManagerOptions {
	readonly store: RemoteDeviceStore;
	readonly createMirror: (
		emit: DesktopRemoteDeviceHub["broadcast"],
		deviceStatus: () => RemoteDeviceStatus,
		emitTo: DesktopRemoteDeviceHub["emit"],
	) => DesktopRemoteMirror;
	readonly notifications: RemoteAccessNotifications;
	readonly remoteDesktop?: DesktopRemoteDesktopController;
	/** macOS privacy permissions the screen needs; granted everywhere when left out. */
	readonly screenPermissions?: ScreenSharePermissions;
	/** Test seam: how often a missing permission is checked again. */
	readonly screenPermissionPollMs?: number;
	/** The pointer the desktop shows now, for phones that draw it; left out where it cannot be read. */
	readonly readCursor?: () => RemoteScreenCursor | undefined;
	readonly deviceId: string;
	readonly deviceName: string;
	readonly osLabel?: string;
	readonly runningSessionCount: () => number;
	readonly listLanEndpoints?: (port: number) => string[];
	readonly inviteTtlMs?: number;
	/** Test seam: replaces checking a relay address. */
	readonly probeRelay?: (relayBaseUrl: string) => Promise<RemoteRelayProbeResult>;
	/** Test seam: replaces the relay's invite mailbox. */
	readonly inviteMailbox?: RemoteInviteMailbox;
	readonly now?: () => number;
	/** Test seam: replaces the LAN server. */
	readonly createLanServer?: (
		options: ConstructorParameters<typeof DesktopRemoteLanServer>[0],
	) => Pick<DesktopRemoteLanServer, "start" | "stop" | "listeningPort">;
	/** Test seam: replaces relay links. */
	readonly createRelayLink?: (
		options: ConstructorParameters<typeof DesktopRemoteRelayLink>[0],
	) => Pick<DesktopRemoteRelayLink, "start" | "stop" | "reconnectNow">;
	/**
	 * Relays this build used by default before. Phones paired then are also waited for
	 * there until they have learned the current one; empty once that move is long past.
	 */
	readonly legacyRelayBaseUrls?: readonly string[];
	/** Test seam: replaces watching this machine's addresses; returns the unsubscribe. */
	readonly watchNetwork?: (onChange: () => void) => () => void;
	readonly hubGraceMs?: number;
}

export interface PendingApproval {
	readonly id: string;
	readonly hello: RemoteHello;
	readonly code: string;
	readonly requestedAt: number;
	readonly resolve: (approved: boolean) => void;
}

export function describeRemoteError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
