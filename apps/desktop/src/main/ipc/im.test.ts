import type { IpcRenderer, IpcRendererEvent, WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ImBridgeConfig,
	ImBridgeStatus,
	ImFeishuBindEvent,
	ImLogEvent,
	ImSignalBindEvent,
	ImWechatBindEvent,
	ImWhatsappBindEvent,
} from "../../preload/api-types/im.js";
import { createImApi } from "../../preload/apis/im.js";
import { registerImIpc } from "./im.js";

type MainHandler = (event: unknown, ...args: unknown[]) => unknown;
type IpcListener = (event: IpcRendererEvent, ...args: unknown[]) => void;

const fake = vi.hoisted(() => ({
	handlers: new Map<string, MainHandler>(),
	statusListeners: new Set<(s: ImBridgeStatus) => void>(),
	logListeners: new Set<(e: ImLogEvent) => void>(),
	stateChangeListeners: new Set<() => void>(),
	wechatListeners: new Set<(e: ImWechatBindEvent) => void>(),
	whatsappListeners: new Set<(e: ImWhatsappBindEvent) => void>(),
	signalListeners: new Set<(e: ImSignalBindEvent) => void>(),
	feishuListeners: new Set<(e: ImFeishuBindEvent) => void>(),
	actions: [] as Array<{ op: string; arg?: unknown }>,
	status: {
		transport: "online",
		activeSessions: 1,
		consecutiveStartFailures: 0,
	} as ImBridgeStatus,
	config: {
		enabled: true,
		transport: "feishu",
		feishu: { appId: "app-1", appSecret: "sec", verificationToken: "", encryptKey: "" },
		wechat: { bound: false },
		telegram: { botToken: "" },
		slack: { botToken: "", appToken: "" },
		discord: { botToken: "" },
		signal: { bound: false, cliInstallHint: "brew install signal-cli" },
		whatsapp: { bound: false },
		imessage: {},
		transportMode: "long-connection",
		encryptionAvailable: false,
	} as ImBridgeConfig,
	recentLogs: [{ type: "log", level: "info", msg: "ready", time: "2026-12-31T00:00:00Z" }] as ImLogEvent[],
	paths: {
		config: "/tmp/im/config.json",
		credentials: "/tmp/im/cred.json",
		state: "/tmp/im/state.json",
		wechatState: "/tmp/im/wechat.json",
		whatsappState: "/tmp/im/whatsapp.json",
		signalConfigDir: "/tmp/im/signal",
	},
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: MainHandler) => {
			if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
			fake.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			fake.handlers.delete(channel);
		},
	},
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		mkdirSync: () => {},
		watch: () => ({ close: () => {} }),
	};
});

vi.mock("../i18n/index.js", () => ({
	mainT: (key: string) => key,
}));

vi.mock("./fs.js", () => ({
	DEFAULT_IM_CONVERSATION_SESSION_DIR: "/tmp/vetta-im-sessions-test",
}));

vi.mock("../im-host/index.js", () => ({
	getImHost: () => ({
		subscribeStateChange: (listener: () => void) => {
			fake.stateChangeListeners.add(listener);
			return () => fake.stateChangeListeners.delete(listener);
		},
		getPublicConfig: () => fake.config,
		setConfig: async (payload: unknown) => {
			fake.actions.push({ op: "setConfig", arg: payload });
			return { ok: true };
		},
		getStatus: () => fake.status,
		subscribeStatus: (listener: (s: ImBridgeStatus) => void) => {
			fake.statusListeners.add(listener);
			return () => fake.statusListeners.delete(listener);
		},
		subscribeLog: (listener: (e: ImLogEvent) => void) => {
			fake.logListeners.add(listener);
			return () => fake.logListeners.delete(listener);
		},
		restart: async () => {
			fake.actions.push({ op: "restart" });
		},
		getRecentLogs: () => fake.recentLogs,
		getPaths: () => fake.paths,
		probeAgentModel: async (ref: unknown) => {
			fake.actions.push({ op: "probeAgentModel", arg: ref });
			return { ok: true, message: "ok" };
		},
		detectLegacy: () => ({ hasLegacyData: false }),
		importLegacy: async (detection: unknown) => {
			fake.actions.push({ op: "importLegacy", arg: detection });
			return { ok: true };
		},
		startWechatBind: async () => ({ ok: true }),
		wechatLogout: async () => ({ ok: true }),
		subscribeWechatBind: (listener: (e: ImWechatBindEvent) => void) => {
			fake.wechatListeners.add(listener);
			return () => fake.wechatListeners.delete(listener);
		},
		startWhatsappBind: async () => ({ ok: true }),
		whatsappLogout: async () => ({ ok: true }),
		subscribeWhatsappBind: (listener: (e: ImWhatsappBindEvent) => void) => {
			fake.whatsappListeners.add(listener);
			return () => fake.whatsappListeners.delete(listener);
		},
		startSignalBind: async () => ({ ok: true }),
		signalLogout: async () => ({ ok: true }),
		subscribeSignalBind: (listener: (e: ImSignalBindEvent) => void) => {
			fake.signalListeners.add(listener);
			return () => fake.signalListeners.delete(listener);
		},
		startFeishuBind: async () => ({ ok: true }),
		subscribeFeishuBind: (listener: (e: ImFeishuBindEvent) => void) => {
			fake.feishuListeners.add(listener);
			return () => fake.feishuListeners.delete(listener);
		},
		clearChannel: async (transport: unknown) => {
			fake.actions.push({ op: "clearChannel", arg: transport });
			return { ok: true };
		},
		startAccessPairing: () => ({ ok: true, code: "123456", expiresInSeconds: 300 }),
		cancelAccessPairing: () => ({ ok: true }),
		clearAutomationDeliveryChat: () => {
			fake.actions.push({ op: "clearAutomationDeliveryChat" });
		},
	}),
}));

const INVOKE_CHANNELS = [
	"vetta:im:get-config",
	"vetta:im:set-config",
	"vetta:im:get-status",
	"vetta:im:subscribe-status",
	"vetta:im:unsubscribe-status",
	"vetta:im:test-connection",
	"vetta:im:restart",
	"vetta:im:get-recent-logs",
	"vetta:im:get-paths",
	"vetta:im:probe-agent-model",
	"vetta:im:detect-legacy",
	"vetta:im:import-legacy",
	"vetta:im:wechat:start-bind",
	"vetta:im:wechat:logout",
	"vetta:im:wechat:subscribe",
	"vetta:im:wechat:unsubscribe",
	"vetta:im:whatsapp:start-bind",
	"vetta:im:whatsapp:logout",
	"vetta:im:whatsapp:subscribe",
	"vetta:im:whatsapp:unsubscribe",
	"vetta:im:signal:start-bind",
	"vetta:im:signal:logout",
	"vetta:im:signal:subscribe",
	"vetta:im:signal:unsubscribe",
	"vetta:im:feishu:start-bind",
	"vetta:im:feishu:subscribe",
	"vetta:im:feishu:unsubscribe",
	"vetta:im:clear-channel",
	"vetta:im:clear-automation-delivery-chat",
	"vetta:im:access:start-pairing",
	"vetta:im:access:cancel-pairing",
];

function connectRenderer() {
	const listeners = new Map<string, Set<IpcListener>>();
	let destroyed = false;
	const webContents = {
		isDestroyed: () => destroyed,
		send: (channel: string, ...args: unknown[]) => {
			for (const listener of listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
		},
	} as unknown as WebContents;
	const invoke = async (channel: string, ...args: unknown[]) => {
		const handler = fake.handlers.get(channel);
		if (!handler) throw new Error(`No handler registered for '${channel}'`);
		return handler({ sender: webContents }, ...args);
	};
	const ipc = {
		invoke,
		on: (channel: string, listener: IpcListener) => {
			listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener));
		},
		removeListener: (channel: string, listener: IpcListener) => {
			listeners.get(channel)?.delete(listener);
		},
	} as unknown as IpcRenderer;

	return {
		api: createImApi(ipc).im,
		webContents,
		invoke,
		destroy: () => {
			destroyed = true;
		},
		listenerChannels: () => [...listeners].filter(([, set]) => set.size > 0).map(([channel]) => channel),
	};
}

describe("im preload/main contract", () => {
	let dispose: () => void = () => {};
	let renderer: ReturnType<typeof connectRenderer>;

	beforeEach(() => {
		fake.handlers.clear();
		fake.statusListeners.clear();
		fake.logListeners.clear();
		fake.stateChangeListeners.clear();
		fake.wechatListeners.clear();
		fake.whatsappListeners.clear();
		fake.signalListeners.clear();
		fake.feishuListeners.clear();
		fake.actions = [];
		renderer = connectRenderer();
		dispose = registerImIpc(renderer.webContents);
	});

	afterEach(() => {
		dispose();
	});

	it("registers all 31 IM invoke channels and cleans up handlers and subscriptions on teardown", async () => {
		expect([...fake.handlers.keys()].sort()).toEqual([...INVOKE_CHANNELS].sort());
		expect(fake.stateChangeListeners.size).toBe(1);

		await renderer.api.subscribeStatus(
			() => {},
			() => {},
		);
		await renderer.api.wechat.subscribeBind(() => {});
		await renderer.api.whatsapp.subscribeBind(() => {});
		await renderer.api.signal.subscribeBind(() => {});
		await renderer.api.feishu.subscribeBind(() => {});

		dispose();
		expect([...fake.handlers.keys()]).toEqual([]);
		expect(fake.stateChangeListeners.size).toBe(0);
		expect(fake.statusListeners.size).toBe(0);
		expect(fake.logListeners.size).toBe(0);
		expect(fake.wechatListeners.size).toBe(0);
		expect(fake.whatsappListeners.size).toBe(0);
		expect(fake.signalListeners.size).toBe(0);
		expect(fake.feishuListeners.size).toBe(0);
	});

	it("forwards config, status, logs, paths, pairing, clearChannel, and legacy operations", async () => {
		const { api, invoke } = renderer;

		expect(await api.getConfig()).toEqual(fake.config);
		expect(await api.setConfig({ enabled: true, transport: "feishu" })).toEqual({ ok: true });
		expect(await api.getStatus()).toEqual(fake.status);
		expect(await api.restart()).toEqual({ ok: true });
		expect(await api.getRecentLogs()).toEqual(fake.recentLogs);
		expect(await api.getPaths()).toEqual(fake.paths);
		expect(await api.probeAgentModel({ provider: "openai", model: "gpt-4o" })).toEqual({ ok: true, message: "ok" });
		expect(await api.detectLegacy()).toEqual({ hasLegacyData: false });
		expect(await api.importLegacy({ hasLegacyData: false })).toEqual({ ok: true });
		expect(await api.startAccessPairing()).toEqual({ ok: true, code: "123456", expiresInSeconds: 300 });
		expect(await api.cancelAccessPairing()).toEqual({ ok: true });
		await api.clearAutomationDeliveryChat();
		expect(await api.clearChannel("feishu")).toEqual({ ok: true });
		expect(await invoke("vetta:im:clear-channel", "invalid-channel")).toEqual({
			ok: false,
			error: "unknown transport: invalid-channel",
		});
		expect(await api.testConnection({ transport: "wechat" })).toMatchObject({ ok: true });
		expect(await api.testConnection({ transport: "feishu" })).toMatchObject({ ok: false });
	});

	it("streams status, logs, session-changed pings, and all four platform bind flows", async () => {
		const { api, listenerChannels } = renderer;
		const statuses: ImBridgeStatus[] = [];
		const logs: ImLogEvent[] = [];
		let sessionChanged = 0;

		const stopSession = api.onSessionChanged(() => {
			sessionChanged += 1;
		});
		for (const listener of fake.stateChangeListeners) listener();
		expect(sessionChanged).toBe(1);
		stopSession();

		const stopStatus = await api.subscribeStatus(
			(s) => statuses.push(s),
			(l) => logs.push(l),
		);
		expect(statuses).toEqual([fake.status]);
		for (const listener of fake.statusListeners) {
			listener({ ...fake.status, activeSessions: 2 });
		}
		for (const listener of fake.logListeners) {
			listener({ type: "log", level: "warn", msg: "ping", time: "2026-12-31T00:00:01Z" });
		}
		expect(statuses).toHaveLength(2);
		expect(logs).toEqual([{ type: "log", level: "warn", msg: "ping", time: "2026-12-31T00:00:01Z" }]);
		stopStatus();
		await Promise.resolve();
		expect(fake.statusListeners.size).toBe(0);
		expect(fake.logListeners.size).toBe(0);

		const wechatEvents: ImWechatBindEvent[] = [];
		const stopWechat = await api.wechat.subscribeBind((e) => wechatEvents.push(e));
		expect(await api.wechat.startBind()).toEqual({ ok: true });
		expect(await api.wechat.logout()).toEqual({ ok: true });
		for (const listener of fake.wechatListeners) {
			listener({ kind: "qr", type: "wechat_qr", url: "https://qr.example", attempt: 1 });
		}
		expect(wechatEvents).toEqual([{ kind: "qr", type: "wechat_qr", url: "https://qr.example", attempt: 1 }]);
		stopWechat();

		const whatsappEvents: ImWhatsappBindEvent[] = [];
		const stopWhatsapp = await api.whatsapp.subscribeBind((e) => whatsappEvents.push(e));
		expect(await api.whatsapp.startBind()).toEqual({ ok: true });
		expect(await api.whatsapp.logout()).toEqual({ ok: true });
		for (const listener of fake.whatsappListeners) {
			listener({ kind: "qr", type: "whatsapp_qr", code: "abc", attempt: 1 });
		}
		expect(whatsappEvents).toEqual([{ kind: "qr", type: "whatsapp_qr", code: "abc", attempt: 1 }]);
		stopWhatsapp();

		const signalEvents: ImSignalBindEvent[] = [];
		const stopSignal = await api.signal.subscribeBind((e) => signalEvents.push(e));
		expect(await api.signal.startBind()).toEqual({ ok: true });
		expect(await api.signal.logout()).toEqual({ ok: true });
		for (const listener of fake.signalListeners) {
			listener({ kind: "qr", type: "signal_qr", uri: "sgnl://link", attempt: 1 });
		}
		expect(signalEvents).toEqual([{ kind: "qr", type: "signal_qr", uri: "sgnl://link", attempt: 1 }]);
		stopSignal();

		const feishuEvents: ImFeishuBindEvent[] = [];
		const stopFeishu = await api.feishu.subscribeBind((e) => feishuEvents.push(e));
		expect(await api.feishu.startBind()).toEqual({ ok: true });
		for (const listener of fake.feishuListeners) {
			listener({ kind: "qr", type: "feishu_qr", url: "https://feishu.example", attempt: 1 });
		}
		expect(feishuEvents).toEqual([{ kind: "qr", type: "feishu_qr", url: "https://feishu.example", attempt: 1 }]);
		stopFeishu();

		await Promise.resolve();
		expect(listenerChannels()).toEqual([]);
	});
});
