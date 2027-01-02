import {
	buildInviteQr,
	buildPairingUri,
	formatInviteCode,
	generateInviteCode,
	generateInvitePassword,
	inviteBoxId,
	inviteBoxUrl,
	type RemoteIdentityKeyPair,
	randomToken,
	sealInvite,
	toBase64Url,
} from "@vetta/remote-control";
import { getAppLogger } from "../logger.js";
import { describeRemoteError, type InviteCode, type RemoteAccessInviteView } from "./desktop-remote-access-types.js";
import type { RemoteDeviceStore } from "./remote-device-store.js";
import type { RemoteInviteMailbox } from "./remote-invite-mailbox.js";

const log = getAppLogger("remote-access");

interface ActiveInvite {
	readonly pairingId: string;
	readonly expiresAt: number;
	readonly timer: ReturnType<typeof setTimeout>;
	readonly code?: InviteCode;
}

export interface RemoteInviteControllerHost {
	readonly store: RemoteDeviceStore;
	readonly mailbox: RemoteInviteMailbox;
	readonly deviceName: string;
	readonly now: () => number;
	readonly inviteTtlMs: number;
	readonly identity: () => RemoteIdentityKeyPair;
	readonly lanPort: () => number | undefined;
	readonly lanEndpoints: (port: number) => string[];
	readonly activeRelayBaseUrl: () => string | undefined;
	readonly onStateChanged: () => void;
}

/** 管理当前配对邀请的生命周期、连接码加密投递/撤回与二维码视图投影。 */
export class RemoteInviteController {
	private current: ActiveInvite | undefined;

	constructor(private readonly host: RemoteInviteControllerHost) {}

	get pairingId(): string | undefined {
		return this.current?.pairingId;
	}

	/** 启用新邀请并挂载过期定时器；写入前会清理旧邀请定时器并撤回旧信箱连接码。 */
	activate(pairingId: string, expiresAt: number, onExpire: (pairingId: string) => void): void {
		const timer = setTimeout(() => onExpire(pairingId), this.host.inviteTtlMs);
		timer.unref?.();
		this.setInvite({ pairingId, expiresAt, timer });
	}

	/** 清除当前邀请及其过期定时器；若此前在 relay 发布了连接码则异步撤回。 */
	clear(): void {
		if (this.current) clearTimeout(this.current.timer);
		this.setInvite(undefined);
	}

	/** 仅当当前激活邀请匹配指定 pairingId 时清除。 */
	clearIfMatching(pairingId: string): void {
		if (this.current?.pairingId === pairingId) this.clear();
	}

	/**
	 * Seals the invite under a fresh connection code and password and leaves it on the
	 * relay, so a phone elsewhere can pair by typing both in. Needs the relay; the QR
	 * code works either way.
	 */
	async publishCode(pairingId: string): Promise<void> {
		const relayBaseUrl = this.host.activeRelayBaseUrl();
		const invite = this.current;
		if (!relayBaseUrl || invite?.pairingId !== pairingId) return;
		const view = this.buildInviteView(pairingId, invite.expiresAt);
		if (!view) return;
		const rawCode = generateInviteCode();
		const code: InviteCode = {
			code: rawCode,
			password: generateInvitePassword(),
			boxUrl: inviteBoxUrl(relayBaseUrl, inviteBoxId(rawCode)),
			token: randomToken(32),
			status: "preparing",
		};
		const settle = (status: InviteCode["status"]): void => {
			const current = this.current;
			if (current?.pairingId === pairingId) this.setInvite({ ...current, code: { ...code, status } });
		};
		settle("preparing");
		try {
			const envelope = await sealInvite(view.inviteUri, code.code, code.password);
			await this.host.mailbox.publish(
				code.boxUrl,
				code.token,
				envelope,
				Math.max(invite.expiresAt - this.host.now(), 1_000),
			);
			if (this.current?.pairingId !== pairingId) {
				// Gone while it was being published: take it straight back.
				await this.host.mailbox.withdraw(code.boxUrl, code.token).catch(() => undefined);
				return;
			}
			settle("ready");
		} catch (error) {
			log.warn("remote invite code publish failed", { error: describeRemoteError(error) });
			settle("failed");
		}
	}

	getView(): RemoteAccessInviteView | undefined {
		const invite = this.current;
		if (!invite) return undefined;
		return this.buildInviteView(invite.pairingId, invite.expiresAt, invite.code);
	}

	private setInvite(value: ActiveInvite | undefined): void {
		const previous = this.current;
		this.current = value;
		this.host.onStateChanged();
		// Claimed, discarded or expired: nobody should find this invite on the relay any more.
		if (previous?.code && previous.pairingId !== value?.pairingId) {
			const { boxUrl, token } = previous.code;
			void this.host.mailbox.withdraw(boxUrl, token).catch((error: unknown) => {
				log.warn("remote invite code withdraw failed", { error: describeRemoteError(error) });
			});
		}
	}

	private buildInviteView(
		pairingId: string,
		expiresAt: number,
		code?: InviteCode,
	): RemoteAccessInviteView | undefined {
		const mobileSecret = this.host.store.mobileSecret(pairingId);
		if (!mobileSecret) return undefined;
		const port = this.host.lanPort();
		const relayBaseUrl = this.host.activeRelayBaseUrl();
		const inviteUri = buildPairingUri({
			version: 2,
			pairingId,
			mobileSecret,
			desktopIdentityKey: toBase64Url(this.host.identity().publicKey),
			desktopName: this.host.deviceName,
			lanEndpoints: port ? this.host.lanEndpoints(port) : [],
			relayBaseUrl,
		});
		// With a relay a code is always on its way (publishCode), even before it is recorded.
		const qrText =
			code?.status === "ready"
				? buildInviteQr({
						code: code.code,
						password: code.password,
						// The phones know the default relay; name it only when this desktop uses another.
						relayBaseUrl: relayBaseUrl === this.host.store.defaultRelayBaseUrl() ? undefined : relayBaseUrl,
					})
				: code?.status === "failed" || !relayBaseUrl
					? inviteUri
					: undefined;
		return {
			pairingId,
			expiresAt,
			inviteUri,
			...(qrText ? { qrText } : {}),
			...(code ? { code: { code: formatInviteCode(code.code), password: code.password, status: code.status } } : {}),
		};
	}
}
