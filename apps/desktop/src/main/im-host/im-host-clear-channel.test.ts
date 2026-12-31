import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ImConfig } from "./config-store.js";
import type { ImCredentials } from "./credential-store.js";
import {
	CONFIG,
	CREDENTIALS,
	disk,
	fake,
	launch,
	resetWorld,
	restoreWorld,
	SESSION,
	sidecarConfig,
} from "./im-host.testing.js";

const DELIVERY = { chatId: "chat-1", userId: "1001", explicit: true, setAt: "2026-12-30T00:00:00.000Z" };
const { feishu: _feishu, ...WITHOUT_FEISHU } = CREDENTIALS;
const { telegram: _telegram, ...WITHOUT_TELEGRAM } = CREDENTIALS;

beforeEach(resetWorld);
afterEach(restoreWorld);

describe("断开渠道", () => {
	it("当前的静态密钥渠道：清掉配置和密钥，关掉开关，停掉 sidecar，接收对话一起清掉", async () => {
		const { host } = await launch(
			disk(
				{},
				{ state: { version: 3, sessions: [SESSION], deliveryChats: { telegram: DELIVERY, slack: DELIVERY } } },
			),
		);

		await expect(host.clearChannel("telegram")).resolves.toEqual({ ok: true });

		expect(fake.trace).toEqual([
			["save config", { ...CONFIG, enabled: false, telegram: {} }],
			["save credentials", WITHOUT_TELEGRAM],
			["log", "info", "channel telegram disconnected by user"],
			["save state", { version: 3, sessions: [SESSION], deliveryChats: { slack: DELIVERY } }],
			["status", { automationDeliveryChat: null }],
			["stop"],
			["status", { transport: "offline" }],
		]);
	});

	interface PairingCase {
		transport: "wechat" | "whatsapp" | "signal" | "feishu";
		cleared: Partial<ImConfig>;
		credentials: ImCredentials;
		slot: Record<string, unknown>;
	}

	const PAIRING: PairingCase[] = [
		{
			transport: "wechat",
			cleared: { wechat: { bound: false } },
			credentials: CREDENTIALS,
			slot: { wechat: { enabled: true, statePath: "/vetta/im-wechat.json" } },
		},
		{
			transport: "whatsapp",
			cleared: { whatsapp: { bound: false } },
			credentials: CREDENTIALS,
			slot: { whatsapp: { enabled: true, statePath: "/vetta/im-whatsapp.db" } },
		},
		{
			transport: "signal",
			cleared: { signal: { bound: false } },
			credentials: CREDENTIALS,
			slot: {
				signal: { cliPath: "/opt/homebrew/bin/signal-cli", configDir: "/vetta/im-signal-cli", ownsConfigDir: true },
			},
		},
		{
			transport: "feishu",
			cleared: { feishu: { appId: "" } },
			credentials: WITHOUT_FEISHU,
			slot: { feishu: { appId: "", appSecret: "" } },
		},
	];

	it.each(PAIRING)(
		"当前的 $transport 正在运行：先让 sidecar 退出登录，清掉后保持启用并重新下发配置",
		async ({ transport, cleared, credentials, slot }) => {
			const { host } = await launch(disk({ transport }));

			await expect(host.clearChannel(transport)).resolves.toEqual({ ok: true });

			expect(fake.trace).toEqual([
				[`${transport} logout`],
				["save config", { ...CONFIG, transport, ...cleared }],
				["save credentials", credentials],
				["log", "info", `channel ${transport} disconnected by user`],
				["save state", { version: 3, sessions: [] }],
				["status", {}],
				["apply", sidecarConfig(slot)],
			]);
		},
	);

	it("不是当前渠道：只清它自己的配置、密钥和接收对话，不让 sidecar 退出登录也不重新下发", async () => {
		const { host } = await launch(
			disk({}, { state: { version: 3, sessions: [], deliveryChats: { telegram: DELIVERY, feishu: DELIVERY } } }),
		);

		await expect(host.clearChannel("feishu")).resolves.toEqual({ ok: true });

		expect(fake.trace).toEqual([
			["save config", { ...CONFIG, feishu: { appId: "" } }],
			["save credentials", WITHOUT_FEISHU],
			["log", "info", "channel feishu disconnected by user"],
			["save state", { version: 3, sessions: [], deliveryChats: { telegram: DELIVERY } }],
			["status", {}],
		]);
	});

	it("当前渠道的 sidecar 已经退出：不发退出登录，也不重新下发", async () => {
		const { host, sidecar } = await launch(disk({ transport: "wechat" }));
		sidecar.exit();

		await expect(host.clearChannel("wechat")).resolves.toEqual({ ok: true });

		expect(fake.trace).toEqual([
			["save config", { ...CONFIG, transport: "wechat", wechat: { bound: false } }],
			["save credentials", CREDENTIALS],
			["log", "info", "channel wechat disconnected by user"],
			["save state", { version: 3, sessions: [] }],
			["status", {}],
		]);
	});

	it("桥接没开时断开当前渠道：照样停掉 sidecar 并标记离线", async () => {
		const { host } = await launch(disk({ enabled: false, transport: "wechat" }));

		await expect(host.clearChannel("wechat")).resolves.toEqual({ ok: true });

		expect(fake.trace).toEqual([
			["save config", { ...CONFIG, enabled: false, transport: "wechat", wechat: { bound: false } }],
			["save credentials", CREDENTIALS],
			["log", "info", "channel wechat disconnected by user"],
			["save state", { version: 3, sessions: [] }],
			["status", {}],
			["stop"],
			["status", {}],
		]);
	});

	it("配置写盘失败时直接返回错误，内存里已经清掉，密钥、会话表和 sidecar 都不动", async () => {
		const { host } = await launch(disk());
		fake.saveError.config = new Error("disk full");

		await expect(host.clearChannel("telegram")).resolves.toEqual({
			ok: false,
			error: "save config failed: disk full",
		});

		expect(fake.trace).toEqual([]);
		expect(host.getPublicConfig()).toMatchObject({ enabled: false, telegram: { botToken: "" } });
	});

	it("密钥写盘失败时返回错误，配置已经写下", async () => {
		const { host } = await launch(disk());
		fake.saveError.credentials = new Error("disk full");

		await expect(host.clearChannel("telegram")).resolves.toEqual({
			ok: false,
			error: "save credentials failed: disk full",
		});

		expect(fake.trace).toEqual([["save config", { ...CONFIG, enabled: false, telegram: {} }]]);
	});
});
