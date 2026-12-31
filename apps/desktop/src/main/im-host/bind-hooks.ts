import { addAllowedUser } from "./access-pairing.js";
import { getImChannelDescriptor } from "./channels.js";
import type { ImConfig } from "./config-store.js";
import { saveImConfig } from "./config-store.js";
import type { ImCredentials } from "./credential-store.js";
import { saveCredentials } from "./credential-store.js";
import type { LogEvent } from "./host-protocol.js";
import type { SidecarHooks } from "./sidecar-manager.js";
import type { StatusStore } from "./status-store.js";
import type { BindEventMap, BindPlatform } from "./types.js";

/**
 * API host for apps created inside a Lark (international) tenant. Pinned
 * on the config when the registration reports that brand, so the transport
 * does not call open.feishu.cn with credentials it does not know.
 */
const LARK_OPEN_BASE_URL = "https://open.larksuite.com";

/**
 * What ImHost lends the bind-flow hooks. Config and credentials are
 * replaced wholesale, so they are read and written through calls, never
 * held here.
 */
export interface BindHookHost {
	readonly statusStore: StatusStore;
	config(): ImConfig;
	/** Adopt `next` in memory; the hook persists it itself. */
	replaceConfig(next: ImConfig): void;
	credentials(): ImCredentials;
	/** Adopt `next` in memory; the hook persists it itself. */
	replaceCredentials(next: ImCredentials): void;
	dispatchBind<P extends BindPlatform>(platform: P, event: BindEventMap[P]): void;
	appendLog(level: LogEvent["level"], msg: string): void;
}

/** Sidecar hooks for the wechat / whatsapp / feishu / signal bind flows. */
export function createBindHooks(host: BindHookHost): SidecarHooks {
	return {
		onWechatQR: (event) => {
			host.dispatchBind("wechat", { kind: "qr", ...event });
		},
		onWechatBindStatus: (event) => {
			host.dispatchBind("wechat", { kind: "status", ...event });
		},
		onWechatBound: (event) => {
			// Persist the bound state into im-config so the
			// renderer can show "已绑定" without an extra
			// roundtrip on next launch.
			host.replaceConfig({
				...host.config(),
				wechat: {
					...host.config().wechat,
					bound: true,
					ilinkBotId: event.ilink_bot_id,
					ilinkUserId: event.ilink_user_id,
				},
			});
			// 属主自动进入白名单，避免扫码绑定后把自己锁在外面。
			if (event.ilink_user_id) {
				host.replaceConfig(addAllowedUser(host.config(), "wechat", event.ilink_user_id));
			}
			try {
				saveImConfig(host.config());
			} catch (err) {
				host.appendLog("warn", `save wechat bound state failed: ${(err as Error).message}`);
			}
			host.dispatchBind("wechat", { kind: "bound", ...event });
		},
		onWechatUnbound: (event) => {
			// 解绑不清空白名单：换绑同一账号时可直接复用。
			host.replaceConfig({
				...host.config(),
				wechat: { ...host.config().wechat, bound: false },
			});
			try {
				saveImConfig(host.config());
			} catch (err) {
				host.appendLog("warn", `save wechat unbound state failed: ${(err as Error).message}`);
			}
			host.dispatchBind("wechat", { kind: "unbound", ...event });
		},
		onWhatsappQR: (event) => {
			host.dispatchBind("whatsapp", { kind: "qr", ...event });
		},
		onWhatsappBindStatus: (event) => {
			host.dispatchBind("whatsapp", { kind: "status", ...event });
		},
		onWhatsappBound: (event) => {
			// Same convenience-cache persistence as the wechat path:
			// flip `bound` so the renderer shows the state without an
			// extra roundtrip on next launch.
			host.replaceConfig({
				...host.config(),
				whatsapp: { ...host.config().whatsapp, bound: true },
			});
			try {
				saveImConfig(host.config());
			} catch (err) {
				host.appendLog("warn", `save whatsapp bound state failed: ${(err as Error).message}`);
			}
			host.dispatchBind("whatsapp", { kind: "bound", ...event });
		},
		onWhatsappUnbound: (event) => {
			host.replaceConfig({
				...host.config(),
				whatsapp: { ...host.config().whatsapp, bound: false },
			});
			try {
				saveImConfig(host.config());
			} catch (err) {
				host.appendLog("warn", `save whatsapp unbound state failed: ${(err as Error).message}`);
			}
			host.dispatchBind("whatsapp", { kind: "unbound", ...event });
		},
		onFeishuQR: (event) => {
			host.dispatchBind("feishu", { kind: "qr", ...event });
		},
		onFeishuBindStatus: (event) => {
			// The registration dialog closes itself moments after a
			// successful scan, but the sidecar's follow-up work (stating
			// the app's event subscription) reports back later. Record
			// the failure where the settings page can still show it,
			// otherwise the user is left with a bot that connects and
			// never answers.
			if (event.status === "failed" && event.error) {
				host.appendLog("warn", `feishu: ${event.error}`);
				host.statusStore.patch({ lastError: event.error, lastErrorAt: new Date().toISOString() });
			}
			host.dispatchBind("feishu", { kind: "status", ...event });
		},
		onFeishuBound: (event) => {
			// The sidecar keeps no copy on disk: this is the only
			// moment the freshly minted credentials can be saved.
			// appSecret must not reach the log.
			host.replaceConfig({
				...host.config(),
				feishu: {
					...host.config().feishu,
					appId: event.appId,
					baseUrl: event.tenantBrand === "lark" ? LARK_OPEN_BASE_URL : host.config().feishu.baseUrl,
				},
			});
			if (event.openId) {
				host.replaceConfig(addAllowedUser(host.config(), "feishu", event.openId));
			}
			host.replaceCredentials({
				...host.credentials(),
				feishu: { ...host.credentials().feishu, appSecret: event.appSecret },
			});
			try {
				saveImConfig(host.config());
				saveCredentials(host.credentials());
			} catch (err) {
				host.appendLog("error", `save feishu credentials failed: ${(err as Error).message}`);
			}
			host.appendLog("info", `feishu app registered: ${event.appId}`);
			host.dispatchBind("feishu", { kind: "bound", ...event });
		},
		onFeishuUnbound: (event) => {
			host.replaceConfig({ ...host.config(), feishu: { ...host.config().feishu, appId: "" } });
			host.replaceCredentials(getImChannelDescriptor("feishu").clearCredentials(host.credentials()));
			try {
				saveImConfig(host.config());
				saveCredentials(host.credentials());
			} catch (err) {
				host.appendLog("warn", `clear feishu credentials failed: ${(err as Error).message}`);
			}
			host.dispatchBind("feishu", { kind: "unbound", ...event });
		},
		onSignalQR: (event) => {
			host.dispatchBind("signal", { kind: "qr", ...event });
		},
		onSignalBindStatus: (event) => {
			host.dispatchBind("signal", { kind: "status", ...event });
		},
		onSignalBound: (event) => {
			// Cache both the linked flag and the discovered number:
			// the account is what the user would otherwise have had
			// to look up and type into settings.
			host.replaceConfig({
				...host.config(),
				signal: { ...host.config().signal, bound: true, account: event.account },
			});
			try {
				saveImConfig(host.config());
			} catch (err) {
				host.appendLog("warn", `save signal bound state failed: ${(err as Error).message}`);
			}
			host.dispatchBind("signal", { kind: "bound", ...event });
		},
		onSignalUnbound: (event) => {
			host.replaceConfig({
				...host.config(),
				signal: { ...host.config().signal, bound: false, account: undefined },
			});
			try {
				saveImConfig(host.config());
			} catch (err) {
				host.appendLog("warn", `save signal unbound state failed: ${(err as Error).message}`);
			}
			host.dispatchBind("signal", { kind: "unbound", ...event });
		},
	};
}
