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
