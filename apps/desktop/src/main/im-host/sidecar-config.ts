import { DEFAULT_IM_CONVERSATION_CWD } from "../ipc/fs.js";
import { buildCodingAgentSpec } from "./coding-agent-spec.js";
import type { ImConfig, ImTransportSelector } from "./config-store.js";
import { defaultSignalConfigDir, defaultWechatStatePath, defaultWhatsappStatePath } from "./config-store.js";
import type { ImCredentials } from "./credential-store.js";
import type {
	DiscordConfig,
	FeishuConfig,
	IMessageConfig,
	SessionStateEntry,
	SignalConfig,
	SlackConfig,
	TelegramConfig,
	WechatConfig,
	WhatsappConfig,
} from "./host-protocol.js";
import type { SidecarConfig } from "./sidecar-manager.js";
import { detectSignalCli } from "./signal-cli-locator.js";
import type { ImStateFile } from "./state-store.js";

/** What a SidecarConfig is assembled from. ImHost reads these at call time and passes them in. */
export interface SidecarConfigInputs {
	config: ImConfig;
	credentials: ImCredentials;
	state: ImStateFile;
	proxyEnv: Record<string, string>;
	binaryPath: string;
}

function buildFeishuConfig(config: ImConfig, credentials: ImCredentials): FeishuConfig {
	return {
		appId: config.feishu.appId,
		appSecret: credentials.feishu?.appSecret ?? "",
		verificationToken: credentials.feishu?.verificationToken,
		encryptKey: credentials.feishu?.encryptKey,
		baseUrl: config.feishu.baseUrl,
		allowedUserIds: config.feishu.allowedUserIds,
	};
}

function buildWechatConfig(config: ImConfig): WechatConfig {
	return {
		enabled: true,
		statePath: defaultWechatStatePath(),
		allowedUserIds: config.wechat.allowedUserIds,
	};
}

function buildTelegramConfig(config: ImConfig, credentials: ImCredentials): TelegramConfig {
	return {
		botToken: credentials.telegram?.botToken ?? "",
		allowedUserIds: config.telegram.allowedUserIds,
	};
}

function buildSlackConfig(config: ImConfig, credentials: ImCredentials): SlackConfig {
	return {
		botToken: credentials.slack?.botToken ?? "",
		appToken: credentials.slack?.appToken ?? "",
		allowedUserIds: config.slack.allowedUserIds,
		allowedChannelIds: config.slack.allowedChannelIds,
	};
}

function buildDiscordConfig(config: ImConfig, credentials: ImCredentials): DiscordConfig {
	return {
		botToken: credentials.discord?.botToken ?? "",
		allowedUserIds: config.discord.allowedUserIds,
		allowedGuildIds: config.discord.allowedGuildIds,
	};
}

/**
 * Signal slot. With no endpoint configured the sidecar runs signal-cli
 * itself, so we hand it the executable we resolved (a launched .app has
 * a minimal PATH, and the sidecar inherits it) plus a Vetta-owned
 * config directory that an unbind may safely clear.
 */
function buildSignalConfig(config: ImConfig): SignalConfig {
	const managed = !config.signal.endpoint;
	const detected = detectSignalCli(config.signal.cliPath);
	return {
		endpoint: config.signal.endpoint,
		account: config.signal.account,
		cliPath: detected.path,
		configDir: managed ? defaultSignalConfigDir() : undefined,
		ownsConfigDir: managed,
		allowedNumbers: config.signal.allowedNumbers,
		attachmentsDir: config.signal.attachmentsDir,
	};
}

function buildWhatsappConfig(config: ImConfig): WhatsappConfig {
	return {
		enabled: true,
		statePath: defaultWhatsappStatePath(),
		allowedNumbers: config.whatsapp.allowedNumbers,
	};
}

function buildIMessageConfig(config: ImConfig): IMessageConfig {
	return {
		enabled: true,
		dbPath: config.imessage.dbPath,
		allowedHandles: config.imessage.allowedHandles,
	};
}

/**
 * Per-transport channel slot builders. Exactly one slot is sent per
 * init/config_update frame — the sidecar uses nil-discrimination to
 * pick which transport to start.
 */
const channelSlotBuilders: Record<
	ImTransportSelector,
	(config: ImConfig, credentials: ImCredentials) => Partial<SidecarConfig>
> = {
	feishu: (config, credentials) => ({ feishu: buildFeishuConfig(config, credentials) }),
	wechat: (config) => ({ wechat: buildWechatConfig(config) }),
	telegram: (config, credentials) => ({ telegram: buildTelegramConfig(config, credentials) }),
	slack: (config, credentials) => ({ slack: buildSlackConfig(config, credentials) }),
	discord: (config, credentials) => ({ discord: buildDiscordConfig(config, credentials) }),
	signal: (config) => ({ signal: buildSignalConfig(config) }),
	whatsapp: (config) => ({ whatsapp: buildWhatsappConfig(config) }),
	imessage: (config) => ({ imessage: buildIMessageConfig(config) }),
};

/** The init / config_update payload: shared fields plus the active transport's slot. */
export function composeSidecarConfig({
	config,
	credentials,
	state,
	proxyEnv,
	binaryPath,
}: SidecarConfigInputs): SidecarConfig {
	const codingAgent = buildCodingAgentSpec({
		agentModel: config.agentModel,
		executionMode: config.agentExecutionMode ?? "sandbox",
	});
	return {
		binaryPath,
		conversationCwd: DEFAULT_IM_CONVERSATION_CWD,
		state: stateAsEntries(state),
		codingAgent,
		proxyEnv,
		...channelSlotBuilders[config.transport](config, credentials),
	};
}

function stateAsEntries(state: ImStateFile): SessionStateEntry[] {
	return state.sessions.map((s) => ({ ...s }));
}
