import type { ImTransportSelector } from "./config-store.js";
import type {
	FeishuBindStatusEvent,
	FeishuBoundEvent,
	FeishuQREvent,
	FeishuUnboundEvent,
	SignalBindStatusEvent,
	SignalBoundEvent,
	SignalQREvent,
	SignalUnboundEvent,
	WechatBindStatusEvent,
	WechatBoundEvent,
	WechatQREvent,
	WechatUnboundEvent,
	WhatsappBindStatusEvent,
	WhatsappBoundEvent,
	WhatsappQREvent,
	WhatsappUnboundEvent,
} from "./host-protocol.js";

/**
 * Public union of bind-flow events the renderer can subscribe to. The
 * IPC layer maps each onWechat* hook from SidecarManager into this
 * tagged union and pushes it through one observable.
 */
export type WechatBindEvent =
	| ({ kind: "qr" } & WechatQREvent)
	| ({ kind: "status" } & WechatBindStatusEvent)
	| ({ kind: "bound" } & WechatBoundEvent)
	| ({ kind: "unbound" } & WechatUnboundEvent);

/** Whatsapp counterpart of WechatBindEvent, same dispatch shape. */
export type WhatsappBindEvent =
	| ({ kind: "qr" } & WhatsappQREvent)
	| ({ kind: "status" } & WhatsappBindStatusEvent)
	| ({ kind: "bound" } & WhatsappBoundEvent)
	| ({ kind: "unbound" } & WhatsappUnboundEvent);

/**
 * Feishu one-click registration events. "bound" carries the credentials
 * the platform minted; they are persisted before the event is dispatched,
 * so subscribers only need it to close the dialog.
 */
export type FeishuBindEvent =
	| ({ kind: "qr" } & FeishuQREvent)
	| ({ kind: "status" } & FeishuBindStatusEvent)
	| ({ kind: "bound" } & FeishuBoundEvent)
	| ({ kind: "unbound" } & FeishuUnboundEvent);

/**
 * Signal counterpart of WechatBindEvent. The "qr" variant carries the
 * `sgnl://linkdevice?...` URI signal-cli printed rather than an image.
 */
export type SignalBindEvent =
	| ({ kind: "qr" } & SignalQREvent)
	| ({ kind: "status" } & SignalBindStatusEvent)
	| ({ kind: "bound" } & SignalBoundEvent)
	| ({ kind: "unbound" } & SignalUnboundEvent);

/** Bind-flow events of each QR / device-link platform, keyed by the transport the flow binds. */
export interface BindEventMap {
	wechat: WechatBindEvent;
	whatsapp: WhatsappBindEvent;
	feishu: FeishuBindEvent;
	signal: SignalBindEvent;
}

export type BindPlatform = keyof BindEventMap;

/** Outcome of a bind-flow call; `error` is shown to the user as is. */
export interface BindResult {
	ok: boolean;
	error?: string;
}

export interface ImAgentModelRef {
	provider: string;
	model: string;
	reasoningLevel?: string;
}

export interface ImHostPublicConfig {
	enabled: boolean;
	transport: ImTransportSelector;
	feishu: {
		appId: string;
		appSecret: string;
		verificationToken: string;
		encryptKey: string;
		baseUrl?: string;
		allowedUserIds?: string[];
	};
	wechat: {
		bound: boolean;
		ilinkBotId?: string;
		ilinkUserId?: string;
		allowedUserIds?: string[];
	};
	// Static-credential channels mirror the feishu pattern: secrets are
	// echoed back so the settings form can re-render saved values.
	telegram: {
		botToken: string;
		allowedUserIds?: number[];
	};
	slack: {
		botToken: string;
		appToken: string;
		allowedUserIds?: string[];
		allowedChannelIds?: string[];
	};
	discord: {
		botToken: string;
		allowedUserIds?: string[];
		allowedGuildIds?: string[];
	};
	signal: {
		/** A signal-cli device is linked (cached; see ImConfig.signal). */
		bound: boolean;
		/** Account signal-cli is registered as, once linked. */
		account?: string;
		/** Set only in the advanced "I run my own daemon" mode. */
		endpoint?: string;
		cliPath?: string;
		allowedNumbers?: string[];
		attachmentsDir?: string;
		/** Resolved signal-cli path, or undefined when it is not installed. */
		cliDetectedPath?: string;
		/** Install command to show when signal-cli is missing. */
		cliInstallHint: string;
	};
	whatsapp: {
		bound: boolean;
		allowedNumbers?: string[];
	};
	imessage: {
		dbPath?: string;
		allowedHandles?: string[];
	};
	transportMode: "long-connection";
	// Retained for backwards compat with renderer; always false now that
	// we no longer encrypt via safeStorage.
	encryptionAvailable: boolean;
	// Optional override telling IM-session coding-agent which model to
	// use. Undefined → fall back to agent settings default.
	agentModel?: ImAgentModelRef;
	/** Execution mode for IM sessions; defaults to sandbox when omitted. */
	agentExecutionMode?: "sandbox" | "full-access";
}

export interface SetConfigPayload {
	enabled: boolean;
	// Optional: lets the renderer flip the active transport in the same
	// call as a feishu credential update. Omitting it preserves the
	// current selection.
	transport?: ImTransportSelector;
	feishu?: {
		appId: string;
		appSecret?: string;
		verificationToken?: string;
		encryptKey?: string;
		baseUrl?: string;
	};
	// Per-channel blocks follow the feishu convention: omitting a block
	// preserves the stored values; sending one replaces that channel's
	// config (and, for secret fields, its credentials).
	telegram?: {
		botToken?: string;
		allowedUserIds?: number[];
	};
	slack?: {
		botToken?: string;
		appToken?: string;
		allowedUserIds?: string[];
		allowedChannelIds?: string[];
	};
	discord?: {
		botToken?: string;
		allowedUserIds?: string[];
		allowedGuildIds?: string[];
	};
	signal?: {
		// Empty endpoint (the default) keeps Signal in managed mode: the
		// sidecar runs signal-cli itself and the account comes from the
		// device link, so neither field needs filling in.
		endpoint?: string;
		account?: string;
		cliPath?: string;
		allowedNumbers?: string[];
		attachmentsDir?: string;
	};
	whatsapp?: {
		allowedNumbers?: string[];
	};
	imessage?: {
		dbPath?: string;
		allowedHandles?: string[];
	};
	// `null` clears the override (use agent settings default).
	// `undefined` (key omitted) preserves the existing value.
	agentModel?: ImAgentModelRef | null;
}

export interface SetConfigResult {
	ok: boolean;
	mode?: "plaintext";
	error?: string;
}
