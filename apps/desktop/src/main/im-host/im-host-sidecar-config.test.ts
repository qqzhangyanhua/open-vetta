import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SystemProxyEnv } from "../proxy/system-proxy-env.js";
import type { ImConfig } from "./config-store.js";
import type { ImCredentials } from "./credential-store.js";
import {
	agentSpec,
	BINARY,
	CONFIG,
	CREDENTIALS,
	CWD,
	disk,
	fake,
	fire,
	launch,
	MODEL,
	NEXT_SESSION,
	NOW,
	resetWorld,
	restoreWorld,
	SESSION,
	sidecarConfig,
} from "./im-host.testing.js";
import type { SetConfigPayload } from "./index.js";

const SYSTEM_PROXY: SystemProxyEnv = {
	env: { HTTPS_PROXY: "http://127.0.0.1:7890", HTTP_PROXY: "http://127.0.0.1:7890" },
	source: "system",
	proxy: "http://127.0.0.1:7890",
};

const FEISHU_SLOT = {
	appId: "cli_app",
	appSecret: "feishu-secret",
	verificationToken: "feishu-verify",
	encryptKey: "feishu-encrypt",
	baseUrl: "https://open.feishu.cn",
	allowedUserIds: ["ou_owner"],
};

const SIGNAL_SLOT = {
	account: "+15550001111",
	cliPath: "/opt/homebrew/bin/signal-cli",
	allowedNumbers: ["+15550002222"],
	attachmentsDir: "/tmp/signal-attachments",
};

beforeEach(resetWorld);
afterEach(restoreWorld);

describe("组装 sidecar 配置", () => {
	interface SlotCase {
		name: string;
		config: Partial<ImConfig>;
		credentials?: ImCredentials;
		slot: Record<string, unknown>;
		executionMode?: "sandbox" | "full-access";
		signalCliQueries?: (string | undefined)[];
	}

	const SLOTS: SlotCase[] = [
		{ name: "feishu", config: { transport: "feishu" }, slot: { feishu: FEISHU_SLOT } },
		{
			name: "feishu 还没有密钥",
			config: { transport: "feishu" },
			credentials: {},
			slot: {
				feishu: {
					appId: "cli_app",
					appSecret: "",
					baseUrl: "https://open.feishu.cn",
					allowedUserIds: ["ou_owner"],
				},
			},
		},
		{
			name: "wechat",
			config: { transport: "wechat" },
			slot: { wechat: { enabled: true, statePath: "/vetta/im-wechat.json", allowedUserIds: ["wx-owner"] } },
		},
		{
			name: "telegram",
			config: { transport: "telegram" },
			slot: { telegram: { botToken: "tg-token", allowedUserIds: [1001] } },
		},
		{
			name: "slack",
			config: { transport: "slack" },
			slot: {
				slack: {
					botToken: "xoxb-slack",
					appToken: "xapp-slack",
					allowedUserIds: ["U1"],
					allowedChannelIds: ["C1"],
				},
			},
		},
		{
			name: "discord",
			config: { transport: "discord" },
			slot: { discord: { botToken: "discord-token", allowedUserIds: ["D1"], allowedGuildIds: ["G1"] } },
		},
		{
			name: "signal 托管模式",
			config: { transport: "signal" },
			slot: { signal: { ...SIGNAL_SLOT, configDir: "/vetta/im-signal-cli", ownsConfigDir: true } },
			signalCliQueries: ["/usr/local/bin/signal-cli"],
		},
		{
			name: "signal 自建 daemon",
			config: { transport: "signal", signal: { ...CONFIG.signal, endpoint: "http://127.0.0.1:8080" } },
			slot: { signal: { ...SIGNAL_SLOT, endpoint: "http://127.0.0.1:8080", ownsConfigDir: false } },
			signalCliQueries: ["/usr/local/bin/signal-cli"],
		},
		{
			name: "whatsapp",
			config: { transport: "whatsapp" },
			slot: { whatsapp: { enabled: true, statePath: "/vetta/im-whatsapp.db", allowedNumbers: ["8613800000000"] } },
		},
		{
			name: "imessage，完全访问模式",
			config: { transport: "imessage", agentExecutionMode: "full-access" },
			slot: { imessage: { enabled: true, dbPath: "/tmp/chat.db", allowedHandles: ["owner@example.com"] } },
			executionMode: "full-access",
		},
	];

	it.each(SLOTS)(
		"$name：启动时只带当前渠道的槽位，其余字段来自会话表、代理和 coding-agent 参数",
		async ({ config, credentials = CREDENTIALS, slot, executionMode = "sandbox", signalCliQueries = [] }) => {
			fake.proxy = SYSTEM_PROXY;
			const { boot } = await launch(disk(config, { credentials, state: { version: 3, sessions: [SESSION] } }));

			expect(boot).toEqual([
				["status", {}],
				["log", "info", "sidecar proxy: following system proxy http://127.0.0.1:7890"],
				["status", { binaryPath: BINARY }],
				["status", { transport: "connecting" }],
				[
					"start",
					{
						binaryPath: BINARY,
						conversationCwd: CWD,
						state: [SESSION],
						codingAgent: agentSpec(MODEL, executionMode),
						proxyEnv: SYSTEM_PROXY.env,
						...slot,
					},
				],
			]);
			expect(fake.signalCliQueries).toEqual(signalCliQueries);
		},
	);

	it("重新下发时按当时的配置、会话表和路径组装，二进制和代理沿用启动时解析的结果", async () => {
		fake.proxy = SYSTEM_PROXY;
		const { host, sidecar } = await launch(
			disk({ transport: "wechat" }, { state: { version: 3, sessions: [SESSION] } }),
		);
		fake.paths.wechat = "/vetta/moved/im-wechat.json";
		fake.binary = () => ({ path: "/tmp/other-gateway" });
		fake.proxy = { env: {}, source: "direct" };
		fire(sidecar, "onStatePatch", { type: "state_patch", ...NEXT_SESSION });
		const model = { provider: "openai", model: "gpt-5" };

		await expect(host.setConfig({ enabled: true, agentModel: model })).resolves.toEqual({
			ok: true,
			mode: "plaintext",
		});

		expect(fake.trace).toEqual([
			["save state", { version: 3, sessions: [SESSION, NEXT_SESSION] }],
			["state changed"],
			["save config", { ...CONFIG, transport: "wechat", agentModel: model }],
			["save credentials", CREDENTIALS],
			["status", {}],
			[
				"apply",
				sidecarConfig({
					state: [SESSION, NEXT_SESSION],
					codingAgent: agentSpec(model),
					proxyEnv: SYSTEM_PROXY.env,
					wechat: { enabled: true, statePath: "/vetta/moved/im-wechat.json", allowedUserIds: ["wx-owner"] },
				}),
			],
		]);
	});

	it("找不到 sidecar 二进制时报这个错误，不再往下组装", async () => {
		fake.binary = () => {
			throw new Error("im-gateway binary not found");
		};
		fake.codingAgent = () => {
			throw new Error("coding-agent entry missing");
		};

		const { boot } = await launch(disk());

		expect(boot).toEqual([
			["status", {}],
			["status", { transport: "error", lastError: "im-gateway binary not found", lastErrorAt: NOW }],
			["log", "error", "start sidecar failed: im-gateway binary not found"],
		]);
	});

	it("coding-agent 参数组装失败时，二进制路径已经先记进状态", async () => {
		fake.codingAgent = () => {
			throw new Error("coding-agent entry missing");
		};

		const { boot } = await launch(disk());

		expect(boot).toEqual([
			["status", {}],
			["status", { binaryPath: BINARY }],
			["status", { transport: "error", lastError: "coding-agent entry missing", lastErrorAt: NOW }],
			["log", "error", "start sidecar failed: coding-agent entry missing"],
		]);
	});
});

describe("对外配置", () => {
	it("回显已保存的配置和密钥，附上当场检测到的 signal-cli", async () => {
		const { host } = await launch(disk({ enabled: false, agentExecutionMode: "full-access" }));

		expect(host.getPublicConfig()).toEqual({
			enabled: false,
			transport: "telegram",
			feishu: {
				appId: "cli_app",
				appSecret: "feishu-secret",
				verificationToken: "feishu-verify",
				encryptKey: "feishu-encrypt",
				baseUrl: "https://open.feishu.cn",
				allowedUserIds: ["ou_owner"],
			},
			wechat: { bound: true, ilinkBotId: "bot-1", ilinkUserId: "wx-owner", allowedUserIds: ["wx-owner"] },
			telegram: { botToken: "tg-token", allowedUserIds: [1001] },
			slack: { botToken: "xoxb-slack", appToken: "xapp-slack", allowedUserIds: ["U1"], allowedChannelIds: ["C1"] },
			discord: { botToken: "discord-token", allowedUserIds: ["D1"], allowedGuildIds: ["G1"] },
			signal: {
				bound: true,
				account: "+15550001111",
				cliPath: "/usr/local/bin/signal-cli",
				allowedNumbers: ["+15550002222"],
				attachmentsDir: "/tmp/signal-attachments",
				cliDetectedPath: "/opt/homebrew/bin/signal-cli",
				cliInstallHint: "brew install signal-cli",
			},
			whatsapp: { bound: true, allowedNumbers: ["8613800000000"] },
			imessage: { dbPath: "/tmp/chat.db", allowedHandles: ["owner@example.com"] },
			transportMode: "long-connection",
			encryptionAvailable: false,
			agentModel: MODEL,
			agentExecutionMode: "full-access",
		});
		expect(fake.signalCliQueries).toEqual(["/usr/local/bin/signal-cli"]);
	});

	it("没保存过密钥时回显空串；每次读取都重新检测 signal-cli", async () => {
		const { host } = await launch(disk({ enabled: false, signal: { bound: false } }, { credentials: {} }));
		fake.signalCli = { path: undefined, installHint: "brew install signal-cli" };
		const before = host.getPublicConfig();
		fake.signalCli = { path: "/opt/homebrew/bin/signal-cli", installHint: "brew install signal-cli" };
		const after = host.getPublicConfig();

		expect([before.feishu, before.telegram, before.slack, before.discord]).toEqual([
			{
				appId: "cli_app",
				appSecret: "",
				verificationToken: "",
				encryptKey: "",
				baseUrl: "https://open.feishu.cn",
				allowedUserIds: ["ou_owner"],
			},
			{ botToken: "", allowedUserIds: [1001] },
			{ botToken: "", appToken: "", allowedUserIds: ["U1"], allowedChannelIds: ["C1"] },
			{ botToken: "", allowedUserIds: ["D1"], allowedGuildIds: ["G1"] },
		]);
		expect([before.signal, after.signal]).toEqual([
			{ bound: false, cliInstallHint: "brew install signal-cli" },
			{ bound: false, cliDetectedPath: "/opt/homebrew/bin/signal-cli", cliInstallHint: "brew install signal-cli" },
		]);
		expect(fake.signalCliQueries).toEqual([undefined, undefined]);
	});
});

describe("保存设置", () => {
	const NEW_MODEL = { provider: "openai", model: "gpt-5" };

	it("带齐各渠道时整块替换配置和密钥，并保留设置页不发送的字段", async () => {
		const { host } = await launch(disk({ agentExecutionMode: "full-access", accessNoticeShownFor: ["telegram"] }));
		const payload: SetConfigPayload = {
			enabled: true,
			transport: "slack",
			feishu: {
				appId: "cli_new",
				appSecret: "new-secret",
				verificationToken: "new-verify",
				baseUrl: "https://open.larksuite.com",
			},
			telegram: { botToken: "tg-new", allowedUserIds: [2002] },
			slack: { botToken: "xoxb-new", appToken: "xapp-new", allowedUserIds: ["U2"], allowedChannelIds: ["C2"] },
			discord: { botToken: "discord-new", allowedUserIds: ["D2"], allowedGuildIds: ["G2"] },
			signal: {
				endpoint: "",
				account: "",
				cliPath: "",
				allowedNumbers: ["+15550003333"],
				attachmentsDir: "/tmp/att",
			},
			whatsapp: { allowedNumbers: ["8613900000000"] },
			imessage: { dbPath: "/tmp/other.db", allowedHandles: ["friend@example.com"] },
			agentModel: NEW_MODEL,
		};

		await expect(host.setConfig(payload)).resolves.toEqual({ ok: true, mode: "plaintext" });

		const slack = { botToken: "xoxb-new", appToken: "xapp-new", allowedUserIds: ["U2"], allowedChannelIds: ["C2"] };
		expect(fake.trace).toEqual([
			[
				"save config",
				{
					enabled: true,
					transport: "slack",
					feishu: { appId: "cli_new", baseUrl: "https://open.larksuite.com", allowedUserIds: ["ou_owner"] },
					wechat: CONFIG.wechat,
					telegram: { allowedUserIds: [2002] },
					slack: { allowedUserIds: ["U2"], allowedChannelIds: ["C2"] },
					discord: { allowedUserIds: ["D2"], allowedGuildIds: ["G2"] },
					signal: { bound: true, allowedNumbers: ["+15550003333"], attachmentsDir: "/tmp/att" },
					whatsapp: { bound: true, allowedNumbers: ["8613900000000"] },
					imessage: { dbPath: "/tmp/other.db", allowedHandles: ["friend@example.com"] },
					transportMode: "long-connection",
					agentModel: NEW_MODEL,
					agentExecutionMode: "full-access",
					accessNoticeShownFor: ["telegram"],
				},
			],
			[
				"save credentials",
				{
					feishu: { appSecret: "new-secret", verificationToken: "new-verify" },
					telegram: { botToken: "tg-new" },
					slack: { botToken: "xoxb-new", appToken: "xapp-new" },
					discord: { botToken: "discord-new" },
				},
			],
			["status", {}],
			["apply", sidecarConfig({ codingAgent: agentSpec(NEW_MODEL, "full-access"), slack })],
		]);
	});

	it("渠道块里没给的密钥存成空串，没发的块、飞书白名单和模型原样保留", async () => {
		const { host } = await launch(disk());

		await host.setConfig({ enabled: true, feishu: { appId: "cli_new" }, telegram: {}, slack: {}, discord: {} });

		expect(fake.trace).toEqual([
			[
				"save config",
				{
					...CONFIG,
					feishu: { appId: "cli_new", allowedUserIds: ["ou_owner"] },
					telegram: {},
					slack: {},
					discord: {},
				},
			],
			[
				"save credentials",
				{
					feishu: { appSecret: "" },
					telegram: { botToken: "" },
					slack: { botToken: "", appToken: "" },
					discord: { botToken: "" },
				},
			],
			["status", {}],
			["stop"],
			["status", { transport: "offline" }],
		]);
	});

	it("保存 Signal 设置时未发送 cliPath 会保留已配置的 cliPath", async () => {
		const { host } = await launch(disk({ transport: "signal" }));
		fake.signalCliQueries.length = 0;

		await expect(
			host.setConfig({
				enabled: true,
				transport: "signal",
				signal: {
					allowedNumbers: ["+15550009999"],
					attachmentsDir: "/tmp/new-att",
				},
			}),
		).resolves.toEqual({ ok: true, mode: "plaintext" });

		expect(fake.trace).toEqual([
			[
				"save config",
				{
					...CONFIG,
					transport: "signal",
					signal: {
						bound: true,
						cliPath: "/usr/local/bin/signal-cli",
						allowedNumbers: ["+15550009999"],
						attachmentsDir: "/tmp/new-att",
					},
				},
			],
			["save credentials", CREDENTIALS],
			["status", {}],
			[
				"apply",
				sidecarConfig({
					signal: {
						cliPath: "/opt/homebrew/bin/signal-cli",
						configDir: "/vetta/im-signal-cli",
						ownsConfigDir: true,
						allowedNumbers: ["+15550009999"],
						attachmentsDir: "/tmp/new-att",
					},
				}),
			],
		]);
		expect(host.getPublicConfig().signal.cliPath).toBe("/usr/local/bin/signal-cli");
		expect(fake.signalCliQueries).toEqual(["/usr/local/bin/signal-cli", "/usr/local/bin/signal-cli"]);
	});

	it("用户流程：扫码绑定获得飞书与微信白名单后，在设置页修改并保存飞书配置，写盘、sidecar 与回显均保留白名单和执行模式", async () => {
		const { host, sidecar } = await launch(
			disk({
				transport: "feishu",
				feishu: { appId: "", baseUrl: "https://open.feishu.cn" },
				agentExecutionMode: "full-access",
				accessNoticeShownFor: ["feishu", "wechat"],
			}),
		);

		fire(sidecar, "onFeishuBound", {
			type: "feishu_bound",
			appId: "cli_scanned",
			appSecret: "scanned-secret",
			openId: "ou_scan_owner",
		});

		expect(host.getPublicConfig()).toMatchObject({
			feishu: { appId: "cli_scanned", appSecret: "scanned-secret", allowedUserIds: ["ou_scan_owner"] },
			wechat: { bound: true, ilinkBotId: "bot-1", ilinkUserId: "wx-owner", allowedUserIds: ["wx-owner"] },
			agentExecutionMode: "full-access",
		});

		fake.trace.length = 0;

		await expect(
			host.setConfig({
				enabled: true,
				feishu: {
					appId: "cli_updated",
					appSecret: "updated-secret",
					verificationToken: "updated-verify",
					encryptKey: "updated-encrypt",
					baseUrl: "https://open.feishu.cn",
				},
			}),
		).resolves.toEqual({ ok: true, mode: "plaintext" });

		expect(fake.trace).toEqual([
			[
				"save config",
				{
					...CONFIG,
					transport: "feishu",
					feishu: {
						appId: "cli_updated",
						baseUrl: "https://open.feishu.cn",
						allowedUserIds: ["ou_scan_owner"],
					},
					agentExecutionMode: "full-access",
					accessNoticeShownFor: ["feishu", "wechat"],
				},
			],
			[
				"save credentials",
				{
					...CREDENTIALS,
					feishu: {
						appSecret: "updated-secret",
						verificationToken: "updated-verify",
						encryptKey: "updated-encrypt",
					},
				},
			],
			["status", {}],
			[
				"apply",
				sidecarConfig({
					codingAgent: agentSpec(MODEL, "full-access"),
					feishu: {
						appId: "cli_updated",
						appSecret: "updated-secret",
						verificationToken: "updated-verify",
						encryptKey: "updated-encrypt",
						baseUrl: "https://open.feishu.cn",
						allowedUserIds: ["ou_scan_owner"],
					},
				}),
			],
		]);

		expect(host.getPublicConfig()).toMatchObject({
			feishu: {
				appId: "cli_updated",
				appSecret: "updated-secret",
				verificationToken: "updated-verify",
				encryptKey: "updated-encrypt",
				baseUrl: "https://open.feishu.cn",
				allowedUserIds: ["ou_scan_owner"],
			},
			wechat: {
				bound: true,
				ilinkBotId: "bot-1",
				ilinkUserId: "wx-owner",
				allowedUserIds: ["wx-owner"],
			},
			agentExecutionMode: "full-access",
		});
	});

	it("agentModel 传 null 时清掉模型；关掉开关后停掉 sidecar", async () => {
		const { host } = await launch(disk());

		await expect(host.setConfig({ enabled: false, agentModel: null })).resolves.toEqual({
			ok: true,
			mode: "plaintext",
		});

		expect(fake.trace).toEqual([
			["save config", { ...CONFIG, enabled: false, agentModel: undefined }],
			["save credentials", CREDENTIALS],
			["status", {}],
			["stop"],
			["status", { transport: "offline" }],
		]);
	});

	it("探测模型期间扫码注册了飞书：配置按探测前读到的写回，密钥按探测后的合并", async () => {
		const { host, sidecar } = await launch(disk({ enabled: false, transport: "feishu" }));
		let finishProbe: (result: { ok: boolean }) => void = () => {};
		fake.probe = () =>
			new Promise((resolve) => {
				finishProbe = resolve;
			});

		const pending = host.setConfig({ enabled: true, telegram: { botToken: "tg-new", allowedUserIds: [2002] } });
		const bound = { type: "feishu_bound", appId: "cli_bound", appSecret: "bound-secret" } as const;
		fire(sidecar, "onFeishuBound", bound);
		finishProbe({ ok: true });

		await expect(pending).resolves.toEqual({ ok: true, mode: "plaintext" });
		const boundCredentials = { ...CREDENTIALS, feishu: { ...CREDENTIALS.feishu, appSecret: "bound-secret" } };
		expect(fake.probeQueries).toEqual([MODEL]);
		expect(fake.trace).toEqual([
			[
				"save config",
				{ ...CONFIG, enabled: false, transport: "feishu", feishu: { ...CONFIG.feishu, appId: "cli_bound" } },
			],
			["save credentials", boundCredentials],
			["log", "info", "feishu app registered: cli_bound"],
			["bind", "feishu", { kind: "bound", ...bound }],
			["save config", { ...CONFIG, transport: "feishu", telegram: { allowedUserIds: [2002] } }],
			["save credentials", { ...boundCredentials, telegram: { botToken: "tg-new" } }],
			["status", {}],
			["status", { binaryPath: BINARY }],
			["status", { transport: "connecting" }],
			["start", sidecarConfig({ feishu: { ...FEISHU_SLOT, appSecret: "bound-secret" } })],
		]);
	});
});
