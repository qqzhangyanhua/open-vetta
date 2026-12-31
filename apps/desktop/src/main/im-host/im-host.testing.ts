/**
 * ImHost 的测试宿主，导入即生效。
 *
 * 在模块边界截断 ImHost 的外部依赖：Electron、日志、模型探测、系统代理、sidecar 二进制、coding-agent 启动参数、
 * signal-cli 检测、配置 / 密钥 / 会话表三份存储的读写，以及 wechat、whatsapp、signal 的默认路径。
 * SidecarManager 换成记下完整 SidecarConfig 的假实现；coding-agent 启动参数原样回显入参，好让断言钉住传进去的
 * 模型和执行模式。channels.ts、access-pairing.ts、state-store 的纯函数、StatusStore、LogBuffer 与 BindFlows 保持真实。
 *
 * 可观察的副作用按发生顺序记进同一条 trace：写盘、发给 sidecar 的指令、日志、状态变化、会话表变化通知和绑定事件。
 * 测试只从这里取运行时的东西，不直接导入被 mock 的模块，免得导入顺序让 mock 失效。
 */
import { isDeepStrictEqual } from "node:util";
import { vi } from "vitest";
import type { SystemProxyEnv } from "../proxy/system-proxy-env.js";
import type { BuildCodingAgentSpecOptions } from "./coding-agent-spec.js";
import type * as ConfigStore from "./config-store.js";
import type { ImConfig } from "./config-store.js";
import type * as CredentialStore from "./credential-store.js";
import type { ImCredentials } from "./credential-store.js";
import type { SessionStateEntry } from "./host-protocol.js";
import type { SidecarConfig, SidecarHooks, SidecarManagerOptions } from "./sidecar-manager.js";
import type * as StateStore from "./state-store.js";
import type { ImStateFile } from "./state-store.js";
import type { ImBridgeStatus } from "./status-store.js";

/** 一条 trace 记录：第一个元素是动作，其余是它带的数据。 */
export type TraceEntry = readonly unknown[];

const fake = vi.hoisted(() => {
	const trace: TraceEntry[] = [];
	const managers: FakeSidecarManager[] = [];

	/** 按顺序把 ImHost 发给 sidecar 的指令记进 trace；start / applyConfig 之后视为在运行。 */
	class FakeSidecarManager {
		readonly hooks: SidecarHooks;
		private running = false;

		constructor(options: SidecarManagerOptions) {
			this.hooks = options.hooks ?? {};
			managers.push(this);
		}

		async start(cfg: SidecarConfig): Promise<void> {
			trace.push(["start", structuredClone(cfg)]);
			this.running = true;
		}

		async applyConfig(cfg: SidecarConfig): Promise<void> {
			trace.push(["apply", structuredClone(cfg)]);
			this.running = true;
		}

		async stop(): Promise<void> {
			trace.push(["stop"]);
			this.running = false;
		}

		/** 子进程自己退出了：之后 getCurrentChild() 不再返回进程。 */
		exit(): void {
			this.running = false;
		}

		getCurrentChild(): { pid: number } | undefined {
			return this.running ? { pid: 4321 } : undefined;
		}

		wechatLogout = () => trace.push(["wechat logout"]);
		whatsappLogout = () => trace.push(["whatsapp logout"]);
		feishuLogout = () => trace.push(["feishu logout"]);
		signalLogout = () => trace.push(["signal logout"]);
	}

	return {
		FakeSidecarManager,
		managers,
		trace,
		disk: {
			config: undefined as ImConfig | undefined,
			credentials: {} as ImCredentials,
			state: { version: 3, sessions: [] } as ImStateFile,
		},
		saveError: {
			config: undefined as Error | undefined,
			credentials: undefined as Error | undefined,
			state: undefined as Error | undefined,
		},
		paths: { wechat: "", whatsapp: "", signal: "" },
		signalCli: { path: undefined as string | undefined, installHint: "" },
		signalCliQueries: [] as (string | undefined)[],
		proxy: { env: {}, source: "direct" } as SystemProxyEnv,
		binary: (): { path: string } => ({ path: "" }),
		codingAgent: (options: BuildCodingAgentSpecOptions): unknown => ({ builtFrom: options }),
		probe: async (_ref: { provider: string; model: string }): Promise<{ ok: boolean; error?: string }> => ({
			ok: true,
		}),
		probeQueries: [] as { provider: string; model: string }[],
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
vi.mock("../models/probe.js", () => ({
	probeModelProvider: (ref: { provider: string; model: string }) => {
		fake.probeQueries.push(ref);
		return fake.probe(ref);
	},
}));
vi.mock("../proxy/system-proxy-env.js", () => ({
	electronProxyResolver: async () => "DIRECT",
	resolveSystemProxyEnv: async () => structuredClone(fake.proxy),
}));
vi.mock("./binary-resolver.js", () => ({ resolveImGatewayBinary: () => fake.binary() }));
vi.mock("./coding-agent-spec.js", () => ({
	buildCodingAgentSpec: (options: BuildCodingAgentSpecOptions) => fake.codingAgent(options),
}));
vi.mock("./signal-cli-locator.js", () => ({
	detectSignalCli: (cliPath?: string) => {
		fake.signalCliQueries.push(cliPath);
		return { ...fake.signalCli };
	},
}));
vi.mock("./sidecar-manager.js", () => ({ SidecarManager: fake.FakeSidecarManager }));
vi.mock("./config-store.js", async (importOriginal) => ({
	...(await importOriginal<typeof ConfigStore>()),
	defaultWechatStatePath: () => fake.paths.wechat,
	defaultWhatsappStatePath: () => fake.paths.whatsapp,
	defaultSignalConfigDir: () => fake.paths.signal,
	loadImConfig: () => structuredClone(fake.disk.config),
	saveImConfig: (config: ImConfig) => {
		if (fake.saveError.config) throw fake.saveError.config;
		fake.trace.push(["save config", structuredClone(config)]);
	},
}));
vi.mock("./credential-store.js", async (importOriginal) => ({
	...(await importOriginal<typeof CredentialStore>()),
	loadCredentials: () => structuredClone(fake.disk.credentials),
	saveCredentials: (credentials: ImCredentials) => {
		if (fake.saveError.credentials) throw fake.saveError.credentials;
		fake.trace.push(["save credentials", structuredClone(credentials)]);
		return { mode: "plaintext" };
	},
}));
vi.mock("./state-store.js", async (importOriginal) => ({
	...(await importOriginal<typeof StateStore>()),
	loadImState: () => structuredClone(fake.disk.state),
	saveImState: (state: ImStateFile) => {
		if (fake.saveError.state) throw fake.saveError.state;
		fake.trace.push(["save state", structuredClone(state)]);
	},
}));

import { applyLanguagePreference, initAppLanguage } from "../i18n/index.js";
import { ImHost } from "./index.js";

export { fake };
export type FakeSidecar = InstanceType<typeof fake.FakeSidecarManager>;

export const NOW = "2026-12-31T08:00:00.000Z";
export const BINARY = "/tmp/im-gateway";
export const CWD = "/tmp/im";
export const MODEL = { provider: "proxy", model: "claude", reasoningLevel: "high" };

/** 每个字段都有值的磁盘配置，好让断言看出每个字段有没有被带到。已启用，当前渠道 telegram。 */
export const CONFIG: ImConfig = {
	enabled: true,
	transport: "telegram",
	feishu: { appId: "cli_app", baseUrl: "https://open.feishu.cn", allowedUserIds: ["ou_owner"] },
	wechat: { bound: true, ilinkBotId: "bot-1", ilinkUserId: "wx-owner", allowedUserIds: ["wx-owner"] },
	telegram: { allowedUserIds: [1001] },
	slack: { allowedUserIds: ["U1"], allowedChannelIds: ["C1"] },
	discord: { allowedUserIds: ["D1"], allowedGuildIds: ["G1"] },
	signal: {
		bound: true,
		account: "+15550001111",
		cliPath: "/usr/local/bin/signal-cli",
		allowedNumbers: ["+15550002222"],
		attachmentsDir: "/tmp/signal-attachments",
	},
	whatsapp: { bound: true, allowedNumbers: ["8613800000000"] },
	imessage: { dbPath: "/tmp/chat.db", allowedHandles: ["owner@example.com"] },
	transportMode: "long-connection",
	agentModel: MODEL,
};

export const CREDENTIALS: ImCredentials = {
	feishu: { appSecret: "feishu-secret", verificationToken: "feishu-verify", encryptKey: "feishu-encrypt" },
	telegram: { botToken: "tg-token" },
	slack: { botToken: "xoxb-slack", appToken: "xapp-slack" },
	discord: { botToken: "discord-token" },
};

export const SESSION: Required<SessionStateEntry> = {
	userId: "u1",
	chatId: "c1",
	sessionPath: "/sessions/a.jsonl",
	updatedAt: "2026-12-30T00:00:00.000Z",
};

export const NEXT_SESSION: Required<SessionStateEntry> = {
	userId: "u2",
	chatId: "c2",
	sessionPath: "/sessions/b.jsonl",
	updatedAt: "2026-12-31T07:30:00.000Z",
};

export interface Disk {
	config: ImConfig;
	credentials: ImCredentials;
	state: ImStateFile;
}

/** 磁盘内容：CONFIG 覆盖上给出的字段，密钥默认 CREDENTIALS，会话表默认为空。 */
export function disk(config: Partial<ImConfig> = {}, rest: Partial<Omit<Disk, "config">> = {}): Disk {
	return { config: { ...CONFIG, ...config }, credentials: CREDENTIALS, state: { version: 3, sessions: [] }, ...rest };
}

/** 假 coding-agent 参数回显的入参。 */
export function agentSpec(agentModel: unknown, executionMode = "sandbox"): unknown {
	return { builtFrom: { agentModel, executionMode } };
}

/** 期望的 SidecarConfig：默认公共字段（二进制、会话目录、空会话表、MODEL 的 coding-agent 参数、空代理）加上给出的字段。 */
export function sidecarConfig(fields: Record<string, unknown>): Record<string, unknown> {
	return {
		binaryPath: BINARY,
		conversationCwd: CWD,
		state: [],
		codingAgent: agentSpec(MODEL),
		proxyEnv: {},
		...fields,
	};
}

/** 每个用例开始前把假依赖恢复成默认值，并把时钟钉在 NOW。 */
export function resetWorld(): void {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	initAppLanguage();
	applyLanguagePreference("en");
	fake.trace.length = 0;
	fake.managers.length = 0;
	fake.disk = { config: undefined, credentials: {}, state: { version: 3, sessions: [] } };
	fake.saveError = { config: undefined, credentials: undefined, state: undefined };
	fake.paths = { wechat: "/vetta/im-wechat.json", whatsapp: "/vetta/im-whatsapp.db", signal: "/vetta/im-signal-cli" };
	fake.signalCli = { path: "/opt/homebrew/bin/signal-cli", installHint: "brew install signal-cli" };
	fake.signalCliQueries.length = 0;
	fake.proxy = { env: {}, source: "direct" };
	fake.binary = () => ({ path: BINARY });
	fake.codingAgent = (options) => ({ builtFrom: options });
	fake.probe = async () => ({ ok: true });
	fake.probeQueries.length = 0;
}

export function restoreWorld(): void {
	vi.useRealTimers();
}

export interface Launched {
	host: ImHost;
	sidecar: FakeSidecar;
	/** bootstrap 期间的 trace，已经从 fake.trace 里取走。 */
	boot: TraceEntry[];
}

/** 按给定的磁盘内容创建 ImHost，接上 trace 记录后 bootstrap。 */
export async function launch(contents: Disk): Promise<Launched> {
	fake.disk = structuredClone(contents);
	const host = new ImHost();
	const sidecar = fake.managers.at(-1);
	if (!sidecar) throw new Error("ImHost did not create a SidecarManager");
	record(host);
	await host.bootstrap();
	return { host, sidecar, boot: fake.trace.splice(0) };
}

type HookArgs<K extends keyof SidecarHooks> = Parameters<NonNullable<SidecarHooks[K]>>;

/** 像真实 sidecar 那样触发 ImHost 交给 SidecarManager 的钩子；没注册就直接报错。 */
export function fire<K extends keyof SidecarHooks>(sidecar: FakeSidecar, name: K, ...args: HookArgs<K>): void {
	const hook = sidecar.hooks[name] as ((...hookArgs: HookArgs<K>) => void) | undefined;
	if (!hook) throw new Error(`ImHost did not register ${name}`);
	hook(...args);
}

function record(host: ImHost): void {
	let last = host.getStatus();
	host.subscribeStatus((snapshot) => {
		fake.trace.push(["status", changedFields(last, snapshot)]);
		last = snapshot;
	});
	host.subscribeLog((event) => fake.trace.push(["log", event.level, event.msg]));
	host.subscribeStateChange(() => fake.trace.push(["state changed"]));
	host.subscribeWechatBind((event) => fake.trace.push(["bind", "wechat", event]));
	host.subscribeWhatsappBind((event) => fake.trace.push(["bind", "whatsapp", event]));
	host.subscribeFeishuBind((event) => fake.trace.push(["bind", "feishu", event]));
	host.subscribeSignalBind((event) => fake.trace.push(["bind", "signal", event]));
}

/** 只留下变了的字段；被清掉的字段记成 null，好让 toEqual 看得出清空。 */
function changedFields(before: ImBridgeStatus, after: ImBridgeStatus): Record<string, unknown> {
	const changed: Record<string, unknown> = {};
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof ImBridgeStatus>;
	for (const key of keys) {
		if (!isDeepStrictEqual(before[key], after[key])) changed[key] = after[key] ?? null;
	}
	return changed;
}
