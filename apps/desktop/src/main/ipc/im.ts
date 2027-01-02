import { mkdirSync, watch } from "node:fs";
import type { WebContents } from "electron";
import { IM_CHANNELS } from "../../shared/im-ipc.js";
import { sendIpc } from "../../shared/ipc-contract.js";
import {
	getImChannelDescriptor,
	type ImTestConnectionPayload,
	isImTransportSelector,
	testConnectionPassMessage,
} from "../im-host/channels.js";
import type { LogEvent } from "../im-host/host-protocol.js";
import {
	type FeishuBindEvent,
	getImHost,
	type SetConfigPayload,
	type SignalBindEvent,
	type WechatBindEvent,
	type WhatsappBindEvent,
} from "../im-host/index.js";
import type { LegacyDetection } from "../im-host/migration.js";
import { DEFAULT_IM_CONVERSATION_SESSION_DIR } from "./fs.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

interface SubscriptionEntry {
	statusUnsub: () => void;
	logUnsub: () => void;
}

const subscriptions = new Map<string, SubscriptionEntry>();
const wechatSubscriptions = new Map<string, () => void>();
const whatsappSubscriptions = new Map<string, () => void>();
const signalSubscriptions = new Map<string, () => void>();
const feishuSubscriptions = new Map<string, () => void>();
let counter = 0;
let wechatCounter = 0;
let whatsappCounter = 0;
let signalCounter = 0;
let feishuCounter = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSetConfigPayload(value: unknown): SetConfigPayload {
	if (!isRecord(value) || typeof value.enabled !== "boolean") {
		throw new Error("Invalid IM config payload");
	}
	return value as unknown as SetConfigPayload;
}

function parseProbeAgentModel(value: unknown): { provider: string; model: string; reasoningLevel?: string } {
	if (!isRecord(value) || typeof value.provider !== "string" || typeof value.model !== "string") {
		throw new Error("Invalid IM agent model reference");
	}
	return {
		provider: value.provider,
		model: value.model,
		...(typeof value.reasoningLevel === "string" ? { reasoningLevel: value.reasoningLevel } : {}),
	};
}

function parseLegacyDetection(value: unknown): LegacyDetection {
	if (!isRecord(value) || typeof value.hasLegacyData !== "boolean") {
		throw new Error("Invalid IM legacy detection payload");
	}
	return value as unknown as LegacyDetection;
}

export function registerImIpc(webContents: WebContents): () => void {
	const host = getImHost();

	// Broadcast a "session list changed" ping after every sidecar
	// state_patch so the renderer's sidebar can refresh without a manual
	// reload. Lives outside the SUBSCRIBE_STATUS handshake on purpose:
	// the renderer hooks this in App boot and never unsubscribes.
	const sessionChangeUnsub = host.subscribeStateChange(() => {
		if (webContents.isDestroyed()) return;
		sendIpc(webContents, IM_CHANNELS.SESSION_CHANGED);
	});

	// Belt-and-suspenders: also watch the IM sessions dir directly (ADR-0005
	// 分家后 IM session 写到独立 cwd，桌面「对话」cwd 已不再有 IM 文件)。
	try {
		mkdirSync(DEFAULT_IM_CONVERSATION_SESSION_DIR, { recursive: true });
	} catch {
		// best-effort; watcher attempt below will simply error and we skip
	}
	let fsDebounce: NodeJS.Timeout | undefined;
	let fsWatcher: ReturnType<typeof watch> | undefined;
	try {
		fsWatcher = watch(DEFAULT_IM_CONVERSATION_SESSION_DIR, (_event, filename) => {
			if (filename && !filename.endsWith(".jsonl")) return;
			if (webContents.isDestroyed()) return;
			if (fsDebounce) clearTimeout(fsDebounce);
			fsDebounce = setTimeout(() => {
				if (webContents.isDestroyed()) return;
				sendIpc(webContents, IM_CHANNELS.SESSION_CHANGED);
			}, 80);
		});
	} catch {
		// Watcher init can fail on some platforms (e.g. transient missing dir).
	}

	const unsubscribeMap = (map: Map<string, () => void>, id: unknown): void => {
		if (typeof id !== "string") return;
		const unsub = map.get(id);
		if (unsub) {
			unsub();
			map.delete(id);
		}
	};

	return composeDisposers(
		() => {
			sessionChangeUnsub();
			if (fsDebounce) clearTimeout(fsDebounce);
			try {
				fsWatcher?.close();
			} catch {
				// ignore
			}
			for (const entry of subscriptions.values()) {
				entry.statusUnsub();
				entry.logUnsub();
			}
			subscriptions.clear();
			for (const unsub of wechatSubscriptions.values()) unsub();
			wechatSubscriptions.clear();
			for (const unsub of whatsappSubscriptions.values()) unsub();
			whatsappSubscriptions.clear();
			for (const unsub of feishuSubscriptions.values()) unsub();
			feishuSubscriptions.clear();
			for (const unsub of signalSubscriptions.values()) unsub();
			signalSubscriptions.clear();
		},
		handleIpc(IM_CHANNELS.GET_CONFIG, () => host.getPublicConfig()),
		handleIpc(IM_CHANNELS.SET_CONFIG, async (_event, payload) => host.setConfig(parseSetConfigPayload(payload))),
		handleIpc(IM_CHANNELS.GET_STATUS, () => host.getStatus()),
		handleIpc(IM_CHANNELS.SUBSCRIBE_STATUS, () => {
			counter += 1;
			const id = `im-sub-${counter}`;
			const statusUnsub = host.subscribeStatus((snapshot) => {
				if (webContents.isDestroyed()) return;
				sendIpc(webContents, IM_CHANNELS.STATUS_EVENT, id, snapshot);
			});
			const logUnsub = host.subscribeLog((event: LogEvent) => {
				if (webContents.isDestroyed()) return;
				sendIpc(webContents, IM_CHANNELS.LOG_EVENT, id, event);
			});
			subscriptions.set(id, { statusUnsub, logUnsub });
			// Push initial snapshot so the UI doesn't have to make a separate
			// get-status call after subscribing.
			sendIpc(webContents, IM_CHANNELS.STATUS_EVENT, id, host.getStatus());
			return { subscriptionId: id };
		}),
		handleIpc(IM_CHANNELS.UNSUBSCRIBE_STATUS, (_event, id) => {
			if (typeof id !== "string") return;
			const entry = subscriptions.get(id);
			if (entry) {
				entry.statusUnsub();
				entry.logUnsub();
				subscriptions.delete(id);
			}
		}),
		handleIpc(IM_CHANNELS.TEST_CONNECTION, async (_event, rawPayload) => {
			const payload = isRecord(rawPayload) ? (rawPayload as ImTestConnectionPayload) : undefined;
			// An absent transport defaults to feishu for backwards compat with older renderers.
			const transport = isImTransportSelector(payload?.transport) ? payload.transport : "feishu";
			const descriptor = getImChannelDescriptor(transport);
			if (!descriptor.validate) {
				return { ok: true, message: testConnectionPassMessage() };
			}
			const error = descriptor.validate(payload ?? {});
			if (error) return { ok: false, error };
			return { ok: true, message: testConnectionPassMessage() };
		}),
		handleIpc(IM_CHANNELS.RESTART, async () => {
			await host.restart();
			return { ok: true };
		}),
		handleIpc(IM_CHANNELS.GET_RECENT_LOGS, () => host.getRecentLogs()),
		handleIpc(IM_CHANNELS.GET_PATHS, () => host.getPaths()),
		handleIpc(IM_CHANNELS.PROBE_AGENT_MODEL, async (_event, ref) => host.probeAgentModel(parseProbeAgentModel(ref))),
		handleIpc(IM_CHANNELS.DETECT_LEGACY, () => host.detectLegacy()),
		handleIpc(IM_CHANNELS.IMPORT_LEGACY, async (_event, detection) =>
			host.importLegacy(parseLegacyDetection(detection)),
		),
		handleIpc(IM_CHANNELS.WECHAT_START_BIND, async () => host.startWechatBind()),
		handleIpc(IM_CHANNELS.WECHAT_LOGOUT, async () => host.wechatLogout()),
		handleIpc(IM_CHANNELS.WECHAT_SUBSCRIBE, () => {
			wechatCounter += 1;
			const id = `im-wechat-sub-${wechatCounter}`;
			const unsub = host.subscribeWechatBind((event: WechatBindEvent) => {
				if (webContents.isDestroyed()) return;
				sendIpc(webContents, IM_CHANNELS.WECHAT_BIND_EVENT, id, event);
			});
			wechatSubscriptions.set(id, unsub);
			return { subscriptionId: id };
		}),
		handleIpc(IM_CHANNELS.WECHAT_UNSUBSCRIBE, (_event, id) => unsubscribeMap(wechatSubscriptions, id)),
		handleIpc(IM_CHANNELS.WHATSAPP_START_BIND, async () => host.startWhatsappBind()),
		handleIpc(IM_CHANNELS.WHATSAPP_LOGOUT, async () => host.whatsappLogout()),
		handleIpc(IM_CHANNELS.WHATSAPP_SUBSCRIBE, () => {
			whatsappCounter += 1;
			const id = `im-whatsapp-sub-${whatsappCounter}`;
			const unsub = host.subscribeWhatsappBind((event: WhatsappBindEvent) => {
				if (webContents.isDestroyed()) return;
				sendIpc(webContents, IM_CHANNELS.WHATSAPP_BIND_EVENT, id, event);
			});
			whatsappSubscriptions.set(id, unsub);
			return { subscriptionId: id };
		}),
		handleIpc(IM_CHANNELS.WHATSAPP_UNSUBSCRIBE, (_event, id) => unsubscribeMap(whatsappSubscriptions, id)),
		handleIpc(IM_CHANNELS.CLEAR_CHANNEL, async (_event, transport) => {
			if (!isImTransportSelector(transport)) {
				return { ok: false, error: `unknown transport: ${String(transport)}` };
			}
			return host.clearChannel(transport);
		}),
		handleIpc(IM_CHANNELS.ACCESS_START_PAIRING, () => host.startAccessPairing()),
		handleIpc(IM_CHANNELS.ACCESS_CANCEL_PAIRING, () => host.cancelAccessPairing()),
		handleIpc(IM_CHANNELS.CLEAR_AUTOMATION_DELIVERY_CHAT, () => {
			host.clearAutomationDeliveryChat();
		}),
		handleIpc(IM_CHANNELS.SIGNAL_START_BIND, async () => host.startSignalBind()),
		handleIpc(IM_CHANNELS.SIGNAL_LOGOUT, async () => host.signalLogout()),
		handleIpc(IM_CHANNELS.SIGNAL_SUBSCRIBE, () => {
			signalCounter += 1;
			const id = `im-signal-sub-${signalCounter}`;
			const unsub = host.subscribeSignalBind((event: SignalBindEvent) => {
				if (webContents.isDestroyed()) return;
				sendIpc(webContents, IM_CHANNELS.SIGNAL_BIND_EVENT, id, event);
			});
			signalSubscriptions.set(id, unsub);
			return { subscriptionId: id };
		}),
		handleIpc(IM_CHANNELS.SIGNAL_UNSUBSCRIBE, (_event, id) => unsubscribeMap(signalSubscriptions, id)),
		handleIpc(IM_CHANNELS.FEISHU_START_BIND, async () => host.startFeishuBind()),
		handleIpc(IM_CHANNELS.FEISHU_SUBSCRIBE, () => {
			feishuCounter += 1;
			const id = `im-feishu-sub-${feishuCounter}`;
			const unsub = host.subscribeFeishuBind((event: FeishuBindEvent) => {
				if (webContents.isDestroyed()) return;
				sendIpc(webContents, IM_CHANNELS.FEISHU_BIND_EVENT, id, event);
			});
			feishuSubscriptions.set(id, unsub);
			return { subscriptionId: id };
		}),
		handleIpc(IM_CHANNELS.FEISHU_UNSUBSCRIBE, (_event, id) => unsubscribeMap(feishuSubscriptions, id)),
	);
}
