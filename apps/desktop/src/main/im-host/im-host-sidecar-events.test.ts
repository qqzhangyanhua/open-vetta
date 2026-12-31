import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImConfig } from "./config-store.js";
import type { LogEvent } from "./host-protocol.js";
import {
	CONFIG,
	CREDENTIALS,
	disk,
	type FakeSidecar,
	fake,
	fire,
	launch,
	NEXT_SESSION,
	NOW,
	resetWorld,
	restoreWorld,
	SESSION,
	sidecarConfig,
	type TraceEntry,
} from "./im-host.testing.js";

const LATER = "2026-12-31T09:00:00.000Z";

beforeEach(resetWorld);
afterEach(restoreWorld);

describe("sidecar 上报的状态与日志", () => {
	it("ready 把状态切到在线并清掉上次的错误；待绑定时只记日志", async () => {
		const { sidecar } = await launch(disk());

		fire(sidecar, "onStatus", { type: "status", transport: "error", lastError: "token revoked", time: LATER });
		fire(sidecar, "onReady", { type: "ready", version: "1.2.3", transport: "telegram" });
		fire(sidecar, "onStatus", { type: "status", transport: "awaiting_bind", time: LATER });
		fire(sidecar, "onReady", { type: "ready", version: "1.2.3", transport: "wechat" });

		expect(fake.trace).toEqual([
			["status", { transport: "error", lastError: "token revoked", lastErrorAt: LATER }],
			["status", { transport: "online", lastError: null }],
			["log", "info", "sidecar ready telegram v1.2.3"],
			["status", { transport: "awaiting_bind", lastErrorAt: null }],
			["log", "info", "sidecar ready wechat v1.2.3"],
		]);
	});

	it("日志原样转发；活跃会话数取整，其他指标不改状态", async () => {
		const { host, sidecar } = await launch(disk());
		const event: LogEvent = {
			type: "log",
			level: "warn",
			msg: "rate limited",
			fields: { retryAfter: 3 },
			time: LATER,
		};

		fire(sidecar, "onLog", event);
		fire(sidecar, "onMetric", { type: "metric", name: "active_sessions", value: 2.6 });
		fire(sidecar, "onMetric", { type: "metric", name: "queue_depth", value: 7 });

		expect(fake.trace).toEqual([
			["log", "warn", "rate limited"],
			["status", { activeSessions: 3 }],
		]);
		expect(host.getRecentLogs()[0]).toEqual(event);
	});

	it("进程启动、退出和放弃重启时更新状态，配对窗口关闭只记 warn", async () => {
		const { sidecar } = await launch(disk());

		fire(sidecar, "onSpawned", 4321);
		fire(sidecar, "onExit", 1, null);
		fire(sidecar, "onFatal", "sidecar crashed 5 times in a row");
		fire(sidecar, "onAccessPairingEnded", { type: "access_pairing_ended", reason: "expired" });

		expect(fake.trace).toEqual([
			["status", { sidecarPid: 4321, sidecarStartedAt: NOW }],
			["status", { sidecarPid: null }],
			["status", { transport: "error", lastError: "sidecar crashed 5 times in a row", lastErrorAt: NOW }],
			["log", "error", "sidecar crashed 5 times in a row"],
			["log", "warn", "im access: pairing ended (expired)"],
		]);
	});
});

describe("会话表", () => {
	it("每条 state_patch 写盘后通知订阅者；sessionPath 为空表示删掉这条", async () => {
		const { sidecar } = await launch(disk({}, { state: { version: 3, sessions: [SESSION] } }));

		fire(sidecar, "onStatePatch", { type: "state_patch", ...NEXT_SESSION });
		fire(sidecar, "onStatePatch", {
			type: "state_patch",
			userId: "u1",
			chatId: "c1",
			sessionPath: "",
			updatedAt: NOW,
		});

		expect(fake.trace).toEqual([
			["save state", { version: 3, sessions: [SESSION, NEXT_SESSION] }],
			["state changed"],
			["save state", { version: 3, sessions: [NEXT_SESSION] }],
			["state changed"],
		]);
	});

	it("写盘失败或订阅者抛错只记 warn，其余订阅者照常收到通知", async () => {
		const { host, sidecar } = await launch(disk());
		host.subscribeStateChange(() => {
			throw new Error("renderer gone");
		});
		host.subscribeStateChange(() => fake.trace.push(["late subscriber"]));
		fake.saveError.state = new Error("disk full");

		fire(sidecar, "onStatePatch", { type: "state_patch", ...NEXT_SESSION });

		expect(fake.trace).toEqual([
			["log", "warn", "state save failed: disk full"],
			["state changed"],
			["log", "warn", "state change handler threw: renderer gone"],
			["late subscriber"],
		]);
	});
});

describe("自动化结果的接收对话", () => {
	it("私聊只填空位，/notify 总是改到发命令的对话，重复提议不写盘", async () => {
		const { sidecar } = await launch(disk({}, { state: { version: 3, sessions: [SESSION] } }));

		fire(sidecar, "onDeliveryChat", { type: "delivery_chat", chatId: "chat-1", userId: "1001", explicit: false });
		fire(sidecar, "onDeliveryChat", { type: "delivery_chat", chatId: "chat-2", userId: "1002", explicit: false });
		vi.setSystemTime(LATER);
		fire(sidecar, "onDeliveryChat", { type: "delivery_chat", chatId: "chat-2", userId: "1002", explicit: true });
		fire(sidecar, "onDeliveryChat", { type: "delivery_chat", chatId: "chat-2", userId: "1002", explicit: true });

		const first = { chatId: "chat-1", userId: "1001", explicit: false, setAt: NOW };
		const chosen = { chatId: "chat-2", userId: "1002", explicit: true, setAt: LATER };
		expect(fake.trace).toEqual([
			["save state", { version: 3, sessions: [SESSION], deliveryChats: { telegram: first } }],
			["status", { automationDeliveryChat: { explicit: false, setAt: NOW } }],
			["log", "info", "automation results now go to the first private chat"],
			["save state", { version: 3, sessions: [SESSION], deliveryChats: { telegram: chosen } }],
			["status", { automationDeliveryChat: { explicit: true, setAt: LATER } }],
			["log", "info", "automation results now go to the chat chosen with /notify"],
		]);
	});
});

describe("配对码认领", () => {
	const PAIRED = { type: "access_paired", platform: "telegram", userId: "1002" } as const;
	const APPLY = ["apply", sidecarConfig({ telegram: { botToken: "tg-token", allowedUserIds: [1001, 1002] } })];

	it("把认领者加进当前渠道的白名单并重新下发配置；已在名单里时什么都不做", async () => {
		const { sidecar } = await launch(disk());

		fire(sidecar, "onAccessPaired", PAIRED);
		fire(sidecar, "onAccessPaired", PAIRED);

		expect(fake.trace).toEqual([
			["save config", { ...CONFIG, telegram: { allowedUserIds: [1001, 1002] } }],
			["log", "info", "im access: paired 1002 on telegram"],
			APPLY,
		]);
	});

	it("白名单写盘失败时记 warn，内存里的名单照样下发", async () => {
		const { sidecar } = await launch(disk());
		fake.saveError.config = new Error("disk full");

		fire(sidecar, "onAccessPaired", PAIRED);

		expect(fake.trace).toEqual([
			["log", "warn", "save paired allowlist failed: disk full"],
			["log", "info", "im access: paired 1002 on telegram"],
			APPLY,
		]);
	});
});

describe("绑定结果写盘", () => {
	const WECHAT_BOUND = { type: "wechat_bound", ilink_bot_id: "bot-2", ilink_user_id: "wx-new" } as const;
	const WECHAT_UNBOUND = { type: "wechat_unbound", reason: "logout" } as const;
	const WHATSAPP_BOUND = { type: "whatsapp_bound", jid: "8613900000000@s.whatsapp.net" } as const;
	const WHATSAPP_UNBOUND = { type: "whatsapp_unbound", reason: "logout" } as const;
	const FEISHU_BOUND = {
		type: "feishu_bound",
		appId: "cli_new",
		appSecret: "new-secret",
		tenantBrand: "lark",
		openId: "ou_new",
	} as const;
	const FEISHU_UNBOUND = { type: "feishu_unbound", reason: "logout" } as const;
	const SIGNAL_BOUND = { type: "signal_bound", account: "+15550009999" } as const;
	const SIGNAL_UNBOUND = { type: "signal_unbound", reason: "logout" } as const;
	const FEISHU_CREDENTIALS = { ...CREDENTIALS, feishu: { ...CREDENTIALS.feishu, appSecret: "new-secret" } };
	const { feishu: _dropped, ...WITHOUT_FEISHU } = CREDENTIALS;

	interface WriteCase {
		name: string;
		/** 启动时磁盘上与 CONFIG 不同的字段。 */
		config?: Partial<ImConfig>;
		run(sidecar: FakeSidecar): void;
		trace: TraceEntry[];
	}

	const UNBOUND_WECHAT = { wechat: { ...CONFIG.wechat, bound: false } };

	const WRITES: WriteCase[] = [
		{
			name: "wechat 绑定：记下 bot 与属主，属主进白名单",
			config: UNBOUND_WECHAT,
			run: (sidecar) => fire(sidecar, "onWechatBound", WECHAT_BOUND),
			trace: [
				[
					"save config",
					{
						...CONFIG,
						wechat: {
							bound: true,
							ilinkBotId: "bot-2",
							ilinkUserId: "wx-new",
							allowedUserIds: ["wx-owner", "wx-new"],
						},
					},
				],
				["bind", "wechat", { kind: "bound", ...WECHAT_BOUND }],
			],
		},
		{
			name: "wechat 绑定没报属主：清掉旧属主，白名单不变",
			config: UNBOUND_WECHAT,
			run: (sidecar) => fire(sidecar, "onWechatBound", { type: "wechat_bound", ilink_bot_id: "bot-2" }),
			trace: [
				["save config", { ...CONFIG, wechat: { bound: true, ilinkBotId: "bot-2", allowedUserIds: ["wx-owner"] } }],
				["bind", "wechat", { kind: "bound", type: "wechat_bound", ilink_bot_id: "bot-2" }],
			],
		},
		{
			name: "wechat 解绑：只清 bound，白名单保留",
			run: (sidecar) => fire(sidecar, "onWechatUnbound", WECHAT_UNBOUND),
			trace: [
				["save config", { ...CONFIG, wechat: { ...CONFIG.wechat, bound: false } }],
				["bind", "wechat", { kind: "unbound", ...WECHAT_UNBOUND }],
			],
		},
		{
			name: "whatsapp 绑定与解绑：只改 bound",
			config: { whatsapp: { ...CONFIG.whatsapp, bound: false } },
			run: (sidecar) => {
				fire(sidecar, "onWhatsappBound", WHATSAPP_BOUND);
				fire(sidecar, "onWhatsappUnbound", WHATSAPP_UNBOUND);
			},
			trace: [
				["save config", { ...CONFIG, whatsapp: { ...CONFIG.whatsapp, bound: true } }],
				["bind", "whatsapp", { kind: "bound", ...WHATSAPP_BOUND }],
				["save config", { ...CONFIG, whatsapp: { ...CONFIG.whatsapp, bound: false } }],
				["bind", "whatsapp", { kind: "unbound", ...WHATSAPP_UNBOUND }],
			],
		},
		{
			name: "feishu 注册失败带了原因：记 warn 并留在状态里",
			run: (sidecar) => {
				fire(sidecar, "onFeishuBindStatus", {
					type: "feishu_bind_status",
					status: "failed",
					error: "no event scope",
				});
				fire(sidecar, "onFeishuBindStatus", { type: "feishu_bind_status", status: "failed" });
			},
			trace: [
				["log", "warn", "feishu: no event scope"],
				["status", { lastError: "no event scope", lastErrorAt: NOW }],
				[
					"bind",
					"feishu",
					{ kind: "status", type: "feishu_bind_status", status: "failed", error: "no event scope" },
				],
				["bind", "feishu", { kind: "status", type: "feishu_bind_status", status: "failed" }],
			],
		},
		{
			name: "feishu 在 Lark 租户注册：换成 Lark 地址，扫码人进白名单，密钥写进密钥库",
			run: (sidecar) => fire(sidecar, "onFeishuBound", FEISHU_BOUND),
			trace: [
				[
					"save config",
					{
						...CONFIG,
						feishu: {
							appId: "cli_new",
							baseUrl: "https://open.larksuite.com",
							allowedUserIds: ["ou_owner", "ou_new"],
						},
					},
				],
				["save credentials", FEISHU_CREDENTIALS],
				["log", "info", "feishu app registered: cli_new"],
				["bind", "feishu", { kind: "bound", ...FEISHU_BOUND }],
			],
		},
		{
			name: "feishu 在飞书租户注册：保留原来的地址",
			run: (sidecar) =>
				fire(sidecar, "onFeishuBound", {
					type: "feishu_bound",
					appId: "cli_new",
					appSecret: "new-secret",
					tenantBrand: "feishu",
				}),
			trace: [
				["save config", { ...CONFIG, feishu: { ...CONFIG.feishu, appId: "cli_new" } }],
				["save credentials", FEISHU_CREDENTIALS],
				["log", "info", "feishu app registered: cli_new"],
				[
					"bind",
					"feishu",
					{
						kind: "bound",
						type: "feishu_bound",
						appId: "cli_new",
						appSecret: "new-secret",
						tenantBrand: "feishu",
					},
				],
			],
		},
		{
			name: "feishu 解绑：清掉 appId 和密钥，地址与白名单保留",
			run: (sidecar) => fire(sidecar, "onFeishuUnbound", FEISHU_UNBOUND),
			trace: [
				["save config", { ...CONFIG, feishu: { ...CONFIG.feishu, appId: "" } }],
				["save credentials", WITHOUT_FEISHU],
				["bind", "feishu", { kind: "unbound", ...FEISHU_UNBOUND }],
			],
		},
		{
			name: "signal 绑定记下账号，解绑清掉账号",
			run: (sidecar) => {
				fire(sidecar, "onSignalBound", SIGNAL_BOUND);
				fire(sidecar, "onSignalUnbound", SIGNAL_UNBOUND);
			},
			trace: [
				["save config", { ...CONFIG, signal: { ...CONFIG.signal, bound: true, account: "+15550009999" } }],
				["bind", "signal", { kind: "bound", ...SIGNAL_BOUND }],
				["save config", { ...CONFIG, signal: { ...CONFIG.signal, bound: false, account: undefined } }],
				["bind", "signal", { kind: "unbound", ...SIGNAL_UNBOUND }],
			],
		},
	];

	it.each(WRITES)("$name", async ({ config, run, trace }) => {
		const { sidecar } = await launch(disk(config));

		run(sidecar);

		expect(fake.trace).toEqual(trace);
	});

	const FAILURES: WriteCase[] = [
		{
			name: "wechat 绑定",
			run: (sidecar) => fire(sidecar, "onWechatBound", WECHAT_BOUND),
			trace: [
				["log", "warn", "save wechat bound state failed: disk full"],
				["bind", "wechat", { kind: "bound", ...WECHAT_BOUND }],
			],
		},
		{
			name: "wechat 解绑",
			run: (sidecar) => fire(sidecar, "onWechatUnbound", WECHAT_UNBOUND),
			trace: [
				["log", "warn", "save wechat unbound state failed: disk full"],
				["bind", "wechat", { kind: "unbound", ...WECHAT_UNBOUND }],
			],
		},
		{
			name: "whatsapp 绑定",
			run: (sidecar) => fire(sidecar, "onWhatsappBound", WHATSAPP_BOUND),
			trace: [
				["log", "warn", "save whatsapp bound state failed: disk full"],
				["bind", "whatsapp", { kind: "bound", ...WHATSAPP_BOUND }],
			],
		},
		{
			name: "whatsapp 解绑",
			run: (sidecar) => fire(sidecar, "onWhatsappUnbound", WHATSAPP_UNBOUND),
			trace: [
				["log", "warn", "save whatsapp unbound state failed: disk full"],
				["bind", "whatsapp", { kind: "unbound", ...WHATSAPP_UNBOUND }],
			],
		},
		{
			name: "feishu 注册",
			run: (sidecar) => fire(sidecar, "onFeishuBound", FEISHU_BOUND),
			trace: [
				["log", "error", "save feishu credentials failed: disk full"],
				["log", "info", "feishu app registered: cli_new"],
				["bind", "feishu", { kind: "bound", ...FEISHU_BOUND }],
			],
		},
		{
			name: "feishu 解绑",
			run: (sidecar) => fire(sidecar, "onFeishuUnbound", FEISHU_UNBOUND),
			trace: [
				["log", "warn", "clear feishu credentials failed: disk full"],
				["bind", "feishu", { kind: "unbound", ...FEISHU_UNBOUND }],
			],
		},
		{
			name: "signal 绑定",
			run: (sidecar) => fire(sidecar, "onSignalBound", SIGNAL_BOUND),
			trace: [
				["log", "warn", "save signal bound state failed: disk full"],
				["bind", "signal", { kind: "bound", ...SIGNAL_BOUND }],
			],
		},
		{
			name: "signal 解绑",
			run: (sidecar) => fire(sidecar, "onSignalUnbound", SIGNAL_UNBOUND),
			trace: [
				["log", "warn", "save signal unbound state failed: disk full"],
				["bind", "signal", { kind: "unbound", ...SIGNAL_UNBOUND }],
			],
		},
	];

	it.each(FAILURES)("$name：配置写盘失败时记一条日志，照常转发绑定事件", async ({ run, trace }) => {
		const { sidecar } = await launch(disk());
		fake.saveError.config = new Error("disk full");

		run(sidecar);

		expect(fake.trace).toEqual(trace);
	});

	it("feishu 注册时密钥写盘失败，配置已经写下，同样记 error", async () => {
		const { sidecar } = await launch(disk());
		fake.saveError.credentials = new Error("disk full");

		fire(sidecar, "onFeishuBound", FEISHU_BOUND);

		expect(fake.trace).toEqual([
			[
				"save config",
				{
					...CONFIG,
					feishu: {
						appId: "cli_new",
						baseUrl: "https://open.larksuite.com",
						allowedUserIds: ["ou_owner", "ou_new"],
					},
				},
			],
			["log", "error", "save feishu credentials failed: disk full"],
			["log", "info", "feishu app registered: cli_new"],
			["bind", "feishu", { kind: "bound", ...FEISHU_BOUND }],
		]);
	});
});
