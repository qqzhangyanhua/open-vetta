import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ConfigStore from "./config-store.js";
import type { ImConfig } from "./config-store.js";
import type * as CredentialStore from "./credential-store.js";
import type { LogEvent, TransportStatus } from "./host-protocol.js";
import type { SidecarConfig, SidecarHooks, SidecarManagerOptions } from "./sidecar-manager.js";
import type * as StateStore from "./state-store.js";

const fake = vi.hoisted(() => {
	const CHANNELS = ["feishu", "wechat", "telegram", "slack", "discord", "signal", "whatsapp", "imessage"] as const;
	const channelOf = (cfg: SidecarConfig) => CHANNELS.find((channel) => cfg[channel] !== undefined) ?? "none";
	const managers: FakeSidecarManager[] = [];

	/** 按顺序记下 ImHost 发给 sidecar 的每条指令；start / applyConfig 之后视为在运行。 */
	class FakeSidecarManager {
		readonly sent: string[] = [];
		readonly hooks: SidecarHooks;
		private running = false;

		constructor(options: SidecarManagerOptions) {
			this.hooks = options.hooks ?? {};
			managers.push(this);
		}

		async start(cfg: SidecarConfig): Promise<void> {
			this.sent.push(`start:${channelOf(cfg)}`);
			this.running = true;
		}

		async applyConfig(cfg: SidecarConfig): Promise<void> {
			this.sent.push(`apply:${channelOf(cfg)}`);
			this.running = true;
		}

		async stop(): Promise<void> {
			this.sent.push("stop");
			this.running = false;
		}

		getCurrentChild(): { pid: number } | undefined {
			return this.running ? { pid: 4321 } : undefined;
		}

		startWechatBind = () => this.sent.push("wechat:bind-start");
		wechatLogout = () => this.sent.push("wechat:logout");
		startWhatsappBind = () => this.sent.push("whatsapp:bind-start");
		whatsappLogout = () => this.sent.push("whatsapp:logout");
		startFeishuBind = () => this.sent.push("feishu:bind-start");
		feishuLogout = () => this.sent.push("feishu:logout");
		startSignalBind = () => this.sent.push("signal:bind-start");
		signalLogout = () => this.sent.push("signal:logout");
	}

	return {
		FakeSidecarManager,
		managers,
		persisted: undefined as ImConfig | undefined,
		savedConfigs: [] as ImConfig[],
		saveConfigError: undefined as Error | undefined,
		signalCli: { path: undefined as string | undefined, installHint: "" },
		signalCliQueries: [] as (string | undefined)[],
	};
});

vi.mock("electron", () => ({
	app: { getSystemLocale: () => "en-US", getLocale: () => "en-US" },
	ipcMain: { handle: () => {}, removeHandler: () => {} },
}));
vi.mock("../config/desktop-config-store.js", () => ({ readConfigSync: () => ({ language: "en" }) }));
vi.mock("../logger.js", () => ({
	getAppLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}));
vi.mock("../ipc/fs.js", () => ({ DEFAULT_IM_CONVERSATION_CWD: "/tmp/im" }));
vi.mock("../models/probe.js", () => ({ probeModelProvider: async () => ({ ok: true }) }));
vi.mock("../proxy/system-proxy-env.js", () => ({
	electronProxyResolver: async () => "DIRECT",
	resolveSystemProxyEnv: async () => ({ env: {}, source: "direct" }),
}));
vi.mock("./binary-resolver.js", () => ({ resolveImGatewayBinary: () => ({ path: "/tmp/im-gateway" }) }));
vi.mock("./coding-agent-spec.js", () => ({ buildCodingAgentSpec: () => undefined }));
vi.mock("./signal-cli-locator.js", () => ({
	detectSignalCli: (cliPath?: string) => {
		fake.signalCliQueries.push(cliPath);
		return fake.signalCli;
	},
}));
vi.mock("./sidecar-manager.js", () => ({ SidecarManager: fake.FakeSidecarManager }));
vi.mock("./config-store.js", async (importOriginal) => ({
	...(await importOriginal<typeof ConfigStore>()),
	loadImConfig: () => fake.persisted,
	saveImConfig: (config: ImConfig) => {
		if (fake.saveConfigError) throw fake.saveConfigError;
		fake.savedConfigs.push(config);
	},
}));
vi.mock("./credential-store.js", async (importOriginal) => ({
	...(await importOriginal<typeof CredentialStore>()),
	loadCredentials: () => ({}),
	saveCredentials: () => ({ mode: "plaintext" }),
}));
vi.mock("./state-store.js", async (importOriginal) => ({
	...(await importOriginal<typeof StateStore>()),
	loadImState: () => ({ version: 3, sessions: [] }),
	saveImState: () => {},
}));

import { applyLanguagePreference, initAppLanguage } from "../i18n/index.js";
import { defaultImConfig } from "./config-store.js";
import { ImHost } from "./index.js";

type FakeSidecar = InstanceType<typeof fake.FakeSidecarManager>;
type BindResult = { ok: boolean; error?: string };

const PLATFORMS = ["wechat", "whatsapp", "feishu", "signal"] as const;
type Platform = (typeof PLATFORMS)[number];

/** 触发一个 sidecar 绑定钩子，返回订阅者应收到的同一事件（带上 kind 标签）。 */
function emit<E extends object>(
	hook: ((event: E) => void) | undefined,
	kind: "qr" | "status" | "bound" | "unbound",
	event: E,
): unknown {
	hook?.(event);
	return { kind, ...event };
}

interface BindCase {
	start(host: ImHost): Promise<BindResult>;
	subscribe(host: ImHost, handler: (event: unknown) => void): () => void;
	/** 依次触发该渠道的 qr / status / bound / unbound 钩子，返回订阅者应收到的事件。 */
	relay(hooks: SidecarHooks): unknown[];
}

const CASES: Record<Platform, BindCase> = {
	wechat: {
		start: (host) => host.startWechatBind(),
		subscribe: (host, handler) => host.subscribeWechatBind(handler),
		relay: (hooks) => [
			emit(hooks.onWechatQR, "qr", { type: "wechat_qr", url: "https://qr.example/wechat", attempt: 1 }),
			emit(hooks.onWechatBindStatus, "status", { type: "wechat_bind_status", status: "scanned" }),
			emit(hooks.onWechatBound, "bound", { type: "wechat_bound", ilink_bot_id: "bot-1", ilink_user_id: "user-1" }),
			emit(hooks.onWechatUnbound, "unbound", { type: "wechat_unbound", reason: "logout" }),
		],
	},
	whatsapp: {
		start: (host) => host.startWhatsappBind(),
		subscribe: (host, handler) => host.subscribeWhatsappBind(handler),
		relay: (hooks) => [
			emit(hooks.onWhatsappQR, "qr", { type: "whatsapp_qr", code: "2@whatsapp-code", attempt: 1 }),
			emit(hooks.onWhatsappBindStatus, "status", { type: "whatsapp_bind_status", status: "scanned" }),
			emit(hooks.onWhatsappBound, "bound", { type: "whatsapp_bound", jid: "8613800000000@s.whatsapp.net" }),
			emit(hooks.onWhatsappUnbound, "unbound", { type: "whatsapp_unbound", reason: "logout" }),
		],
	},
	feishu: {
		start: (host) => host.startFeishuBind(),
		subscribe: (host, handler) => host.subscribeFeishuBind(handler),
		relay: (hooks) => [
			emit(hooks.onFeishuQR, "qr", {
				type: "feishu_qr",
				url: "https://qr.example/feishu",
				expireIn: 600,
				attempt: 1,
			}),
			emit(hooks.onFeishuBindStatus, "status", { type: "feishu_bind_status", status: "scanned" }),
			emit(hooks.onFeishuBound, "bound", { type: "feishu_bound", appId: "cli_test", appSecret: "test-secret" }),
			emit(hooks.onFeishuUnbound, "unbound", { type: "feishu_unbound", reason: "logout" }),
		],
	},
	signal: {
		start: (host) => host.startSignalBind(),
		subscribe: (host, handler) => host.subscribeSignalBind(handler),
		relay: (hooks) => [
			emit(hooks.onSignalQR, "qr", { type: "signal_qr", uri: "sgnl://linkdevice?uuid=test", attempt: 1 }),
			emit(hooks.onSignalBindStatus, "status", { type: "signal_bind_status", status: "scanned" }),
			emit(hooks.onSignalBound, "bound", { type: "signal_bound", account: "+15550001111" }),
			emit(hooks.onSignalUnbound, "unbound", { type: "signal_unbound", reason: "logout" }),
		],
	},
};

/** 按磁盘上的配置启动 ImHost，返回它创建的 sidecar；启动期间的指令和写盘记录会被清空。 */
async function launch(config: Partial<ImConfig>): Promise<{ host: ImHost; sidecar: FakeSidecar }> {
	fake.persisted = { ...defaultImConfig(), agentModel: { provider: "proxy", model: "claude" }, ...config };
	const host = new ImHost();
	await host.bootstrap();
	const sidecar = fake.managers.at(-1);
	if (!sidecar) throw new Error("ImHost did not create a SidecarManager");
	sidecar.sent.length = 0;
	fake.savedConfigs.length = 0;
	fake.signalCliQueries.length = 0;
	return { host, sidecar };
}

/** sidecar 上报传输状态，与真实 sidecar 的 status 事件同一路径。 */
function report(sidecar: FakeSidecar, transport: TransportStatus): void {
	sidecar.hooks.onStatus?.({ type: "status", transport, time: "2026-01-01T00:00:00.000Z" });
}

beforeEach(() => {
	vi.useFakeTimers();
	initAppLanguage();
	applyLanguagePreference("en");
	fake.managers.length = 0;
	fake.persisted = undefined;
	fake.savedConfigs.length = 0;
	fake.saveConfigError = undefined;
	fake.signalCli = { path: "/opt/homebrew/bin/signal-cli", installHint: "brew install signal-cli" };
	fake.signalCliQueries.length = 0;
});

afterEach(() => {
	vi.useRealTimers();
});

describe("开始绑定", () => {
	interface ReadinessCase {
		platform: Platform;
		state: string;
		status: TransportStatus;
		config: Partial<ImConfig>;
	}

	const row = (
		platform: Platform,
		state: string,
		status: TransportStatus,
		config: Partial<ImConfig> = {},
	): ReadinessCase => ({
		platform,
		state,
		status,
		config,
	});

	const READY: ReadinessCase[] = [
		...PLATFORMS.map((platform) => row(platform, "sidecar 已进入待绑定", "awaiting_bind")),
		row("wechat", "已绑定、sidecar 仍在连接", "connecting", { wechat: { bound: true } }),
		row("whatsapp", "已绑定、sidecar 仍在连接", "connecting", { whatsapp: { bound: true } }),
		row("signal", "已绑定、sidecar 仍在连接", "connecting", { signal: { bound: true } }),
		row("feishu", "sidecar 已上线", "online"),
	];

	it.each(READY)("$platform：已是当前渠道且$state时不切换配置，立即发起绑定", async ({ platform, config, status }) => {
		const { host, sidecar } = await launch({ enabled: true, transport: platform, ...config });
		report(sidecar, status);

		const pending = CASES[platform].start(host);
		await vi.advanceTimersByTimeAsync(0);

		expect(sidecar.sent).toEqual([`${platform}:bind-start`]);
		expect(fake.savedConfigs).toEqual([]);
		await expect(pending).resolves.toEqual({ ok: true });
	});

	const SWITCHES = PLATFORMS.flatMap((platform) => [
		{ platform, from: "网桥未启用", config: { enabled: false, transport: platform }, restart: `start:${platform}` },
		{ platform, from: "sidecar 正在其他渠道运行", config: { enabled: true }, restart: `apply:${platform}` },
	]);

	it.each(SWITCHES)("$platform：$from时先切到该渠道并启用，再发起绑定", async ({ platform, config, restart }) => {
		const { host, sidecar } = await launch({ transport: "imessage", ...config });

		const pending = CASES[platform].start(host);
		await vi.advanceTimersByTimeAsync(0);
		expect(sidecar.sent).toEqual([restart]);
		expect(fake.savedConfigs).toMatchObject([{ enabled: true, transport: platform }]);

		report(sidecar, "awaiting_bind");
		await vi.advanceTimersByTimeAsync(100);
		expect(sidecar.sent).toEqual([restart, `${platform}:bind-start`]);
		await expect(pending).resolves.toEqual({ ok: true });
	});

	// 切换没给原因时各渠道自己的兜底文案（"Failed to switch to WeChat" 等）由 im-host-messages.test.ts 覆盖。
	it.each(PLATFORMS)("%s：切换失败时原样返回失败原因，不发起绑定", async (platform) => {
		const { host, sidecar } = await launch({ enabled: false, transport: platform });
		fake.saveConfigError = new Error("disk full");

		await expect(CASES[platform].start(host)).resolves.toEqual({ ok: false, error: "save config failed: disk full" });
		expect(sidecar.sent).toEqual([]);
	});

	const WAITING: ReadinessCase[] = [
		...PLATFORMS.map((platform) => row(platform, "sidecar 仍在连接", "connecting")),
		row("wechat", "sidecar 已上线但未绑定", "online"),
		row("whatsapp", "sidecar 已上线但未绑定", "online"),
		row("signal", "sidecar 已上线但未绑定", "online"),
	];

	it.each(WAITING)("$platform：$state时每 100ms 复查一次，进入待绑定后再发起绑定", async ({ platform, status }) => {
		const { host, sidecar } = await launch({ enabled: true, transport: platform });
		report(sidecar, status);

		const pending = CASES[platform].start(host);
		await vi.advanceTimersByTimeAsync(1250);
		expect(sidecar.sent).toEqual([]);

		report(sidecar, "awaiting_bind");
		await vi.advanceTimersByTimeAsync(49);
		expect(sidecar.sent).toEqual([]);

		await vi.advanceTimersByTimeAsync(1);
		expect(sidecar.sent).toEqual([`${platform}:bind-start`]);
		await expect(pending).resolves.toEqual({ ok: true });
	});

	it.each(PLATFORMS)("%s：等满 5 秒仍未就绪也照常发起绑定", async (platform) => {
		const { host, sidecar } = await launch({ enabled: true, transport: platform });

		const pending = CASES[platform].start(host);
		await vi.advanceTimersByTimeAsync(4999);
		expect(sidecar.sent).toEqual([]);

		await vi.advanceTimersByTimeAsync(1);
		expect(sidecar.sent).toEqual([`${platform}:bind-start`]);
		await expect(pending).resolves.toEqual({ ok: true });
	});

	it("signal：找不到 signal-cli 时直接返回安装提示，不切换配置也不发起绑定", async () => {
		fake.signalCli = { path: undefined, installHint: "brew install signal-cli" };
		const { host, sidecar } = await launch({
			enabled: false,
			transport: "feishu",
			signal: { bound: false, cliPath: "/opt/signal-cli/bin/signal-cli" },
		});

		await expect(host.startSignalBind()).resolves.toEqual({
			ok: false,
			error: "signal-cli was not found. Install it first: brew install signal-cli",
		});
		expect(fake.signalCliQueries).toEqual(["/opt/signal-cli/bin/signal-cli"]);
		expect(sidecar.sent).toEqual([]);
		expect(fake.savedConfigs).toEqual([]);
	});

	it.each(["wechat", "whatsapp", "feishu"] as const)("%s：绑定前不检查 signal-cli", async (platform) => {
		fake.signalCli = { path: undefined, installHint: "brew install signal-cli" };
		const { host, sidecar } = await launch({ enabled: true, transport: platform });
		report(sidecar, "awaiting_bind");

		await expect(CASES[platform].start(host)).resolves.toEqual({ ok: true });
		expect(sidecar.sent).toEqual([`${platform}:bind-start`]);
		expect(fake.signalCliQueries).toEqual([]);
	});
});

describe("退出登录", () => {
	interface LogoutCase {
		platform: "wechat" | "whatsapp" | "signal";
		logout(host: ImHost): Promise<BindResult>;
		linked: Partial<ImConfig>;
		reset: ImConfig["wechat"] | ImConfig["whatsapp"] | ImConfig["signal"];
	}

	const LOGOUTS: LogoutCase[] = [
		{
			platform: "wechat",
			logout: (host) => host.wechatLogout(),
			linked: { wechat: { bound: true, ilinkBotId: "bot-1", ilinkUserId: "user-1", allowedUserIds: ["user-1"] } },
			reset: { bound: false, ilinkBotId: "bot-1", ilinkUserId: "user-1", allowedUserIds: ["user-1"] },
		},
		{
			platform: "whatsapp",
			logout: (host) => host.whatsappLogout(),
			linked: { whatsapp: { bound: true, allowedNumbers: ["+8613800000000"] } },
			reset: { bound: false, allowedNumbers: ["+8613800000000"] },
		},
		{
			platform: "signal",
			logout: (host) => host.signalLogout(),
			linked: { signal: { bound: true, account: "+15550001111", allowedNumbers: ["+15550002222"] } },
			// Signal 的本地复位连同已链接的号码一起清掉。
			reset: { bound: false, account: undefined, allowedNumbers: ["+15550002222"] },
		},
	];

	it.each(LOGOUTS)(
		"$platform：sidecar 在该渠道运行时交给它退出，本地不改配置",
		async ({ platform, logout, linked }) => {
			const { host, sidecar } = await launch({ enabled: true, transport: platform, ...linked });

			await expect(logout(host)).resolves.toEqual({ ok: true });

			expect(sidecar.sent).toEqual([`${platform}:logout`]);
			expect(fake.savedConfigs).toEqual([]);
			expect(host.getPublicConfig()[platform].bound).toBe(true);
		},
	);

	const LOCAL_LOGOUTS = LOGOUTS.flatMap((base) => [
		{ ...base, where: "网桥未启用", config: { enabled: false, transport: base.platform } },
		{ ...base, where: "sidecar 正在其他渠道运行", config: { enabled: true } },
	]);

	it.each(LOCAL_LOGOUTS)(
		"$platform：$where时只在本地清掉绑定状态",
		async ({ platform, logout, linked, config, reset }) => {
			const { host, sidecar } = await launch({ transport: "imessage", ...linked, ...config });

			await expect(logout(host)).resolves.toEqual({ ok: true });

			expect(sidecar.sent).toEqual([]);
			expect(fake.savedConfigs.map((saved) => saved[platform])).toEqual([reset]);
			expect(host.getPublicConfig()[platform].bound).toBe(false);
		},
	);

	it.each(LOGOUTS)(
		"$platform：本地写配置失败时返回错误，内存里的绑定状态已清掉",
		async ({ platform, logout, linked }) => {
			const { host } = await launch({ enabled: false, transport: platform, ...linked });
			fake.saveConfigError = new Error("disk full");

			await expect(logout(host)).resolves.toEqual({ ok: false, error: "disk full" });
			expect(host.getPublicConfig()[platform].bound).toBe(false);
		},
	);
});

describe("绑定事件订阅", () => {
	it.each(PLATFORMS)("%s：每个订阅者按到达顺序收到事件，退订后不再收到", async (platform) => {
		const { host, sidecar } = await launch({ enabled: true, transport: platform });
		const first: unknown[] = [];
		const second: unknown[] = [];
		const unsubscribeFirst = CASES[platform].subscribe(host, (event) => first.push(event));
		CASES[platform].subscribe(host, (event) => second.push(event));

		const before = CASES[platform].relay(sidecar.hooks);
		unsubscribeFirst();
		const after = CASES[platform].relay(sidecar.hooks);

		expect(first).toEqual(before);
		expect(second).toEqual([...before, ...after]);
	});

	it.each(PLATFORMS)("%s：某个订阅者抛错不影响其他订阅者，每次只记一条 warn 日志", async (platform) => {
		const { host, sidecar } = await launch({ enabled: true, transport: platform });
		const logs: LogEvent[] = [];
		host.subscribeLog((event) => logs.push(event));
		const received: unknown[] = [];
		CASES[platform].subscribe(host, () => {
			throw new Error("renderer gone");
		});
		CASES[platform].subscribe(host, (event) => received.push(event));

		const relayed = CASES[platform].relay(sidecar.hooks);

		expect(received).toEqual(relayed);
		expect(logs.filter((log) => log.level !== "info").map(({ level, msg }) => ({ level, msg }))).toEqual(
			relayed.map(() => ({ level: "warn", msg: `${platform} bind handler threw: renderer gone` })),
		);
	});

	it("各渠道的订阅者只收到本渠道的事件", async () => {
		const { host, sidecar } = await launch({ enabled: true, transport: "wechat" });
		const received: Record<Platform, unknown[]> = { wechat: [], whatsapp: [], feishu: [], signal: [] };
		for (const platform of PLATFORMS) {
			CASES[platform].subscribe(host, (event) => received[platform].push(event));
		}

		const relayed: Record<Platform, unknown[]> = { wechat: [], whatsapp: [], feishu: [], signal: [] };
		for (const platform of PLATFORMS) {
			relayed[platform] = CASES[platform].relay(sidecar.hooks);
		}

		expect(received).toEqual(relayed);
	});
});
