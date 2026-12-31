import type { ImConfig, ImTransportSelector } from "./config-store.js";
import type { ImCredentials } from "./credential-store.js";
import type { SignalCliDetection } from "./signal-cli-locator.js";
import type { ImHostPublicConfig, SetConfigPayload } from "./types.js";

export function toPublicConfig(
	config: ImConfig,
	credentials: ImCredentials,
	signalCli: SignalCliDetection,
): ImHostPublicConfig {
	return {
		enabled: config.enabled,
		transport: config.transport,
		feishu: {
			appId: config.feishu.appId,
			appSecret: credentials.feishu?.appSecret ?? "",
			verificationToken: credentials.feishu?.verificationToken ?? "",
			encryptKey: credentials.feishu?.encryptKey ?? "",
			baseUrl: config.feishu.baseUrl,
			allowedUserIds: config.feishu.allowedUserIds,
		},
		wechat: {
			bound: config.wechat.bound,
			ilinkBotId: config.wechat.ilinkBotId,
			ilinkUserId: config.wechat.ilinkUserId,
			allowedUserIds: config.wechat.allowedUserIds,
		},
		telegram: {
			botToken: credentials.telegram?.botToken ?? "",
			allowedUserIds: config.telegram.allowedUserIds,
		},
		slack: {
			botToken: credentials.slack?.botToken ?? "",
			appToken: credentials.slack?.appToken ?? "",
			allowedUserIds: config.slack.allowedUserIds,
			allowedChannelIds: config.slack.allowedChannelIds,
		},
		discord: {
			botToken: credentials.discord?.botToken ?? "",
			allowedUserIds: config.discord.allowedUserIds,
			allowedGuildIds: config.discord.allowedGuildIds,
		},
		signal: {
			bound: config.signal.bound,
			account: config.signal.account,
			endpoint: config.signal.endpoint,
			cliPath: config.signal.cliPath,
			allowedNumbers: config.signal.allowedNumbers,
			attachmentsDir: config.signal.attachmentsDir,
			cliDetectedPath: signalCli.path,
			cliInstallHint: signalCli.installHint,
		},
		whatsapp: {
			bound: config.whatsapp.bound,
			allowedNumbers: config.whatsapp.allowedNumbers,
		},
		imessage: {
			dbPath: config.imessage.dbPath,
			allowedHandles: config.imessage.allowedHandles,
		},
		transportMode: config.transportMode,
		encryptionAvailable: false,
		agentModel: config.agentModel,
		agentExecutionMode: config.agentExecutionMode,
	};
}

export function applyConfigPayload(config: ImConfig, payload: SetConfigPayload): ImConfig {
	// Build the next config, preserving fields the payload didn't
	// touch. The transport selector defaults to whatever was in the
	// previous config so callers can update enabled / feishu without
	// resetting the user's choice.
	const nextTransport: ImTransportSelector = payload.transport ?? config.transport;

	// agentModel handling: `undefined` in the payload means "no change",
	// explicit `null` means "clear the override".
	let nextAgentModel = config.agentModel;
	if (payload.agentModel === null) {
		nextAgentModel = undefined;
	} else if (payload.agentModel !== undefined) {
		nextAgentModel = payload.agentModel;
	}

	return {
		...config,
		enabled: payload.enabled,
		transport: nextTransport,
		feishu: payload.feishu
			? {
					...config.feishu,
					appId: payload.feishu.appId,
					baseUrl: payload.feishu.baseUrl,
				}
			: config.feishu,
		wechat: config.wechat,
		telegram: payload.telegram ? { allowedUserIds: payload.telegram.allowedUserIds } : config.telegram,
		slack: payload.slack
			? {
					allowedUserIds: payload.slack.allowedUserIds,
					allowedChannelIds: payload.slack.allowedChannelIds,
				}
			: config.slack,
		discord: payload.discord
			? {
					allowedUserIds: payload.discord.allowedUserIds,
					allowedGuildIds: payload.discord.allowedGuildIds,
				}
			: config.discord,
		signal: payload.signal
			? {
					// `bound` is sidecar-owned state; `cliPath` is not edited in
					// the settings form, so omitting it preserves the stored path
					// while an explicit empty string clears it.
					bound: config.signal.bound,
					endpoint: payload.signal.endpoint || undefined,
					account: payload.signal.account || undefined,
					cliPath:
						payload.signal.cliPath === undefined ? config.signal.cliPath : payload.signal.cliPath || undefined,
					allowedNumbers: payload.signal.allowedNumbers,
					attachmentsDir: payload.signal.attachmentsDir,
				}
			: config.signal,
		whatsapp: payload.whatsapp
			? {
					bound: config.whatsapp.bound,
					allowedNumbers: payload.whatsapp.allowedNumbers,
				}
			: config.whatsapp,
		imessage: payload.imessage
			? {
					dbPath: payload.imessage.dbPath,
					allowedHandles: payload.imessage.allowedHandles,
				}
			: config.imessage,
		transportMode: "long-connection",
		agentModel: nextAgentModel,
	};
}

export function applyCredentialsPayload(credentials: ImCredentials, payload: SetConfigPayload): ImCredentials {
	// Update credentials only for the channels whose block the payload
	// sent — same convention as the config merge above. Secrets never
	// enter config-store; non-secret allow-lists never enter here.
	const nextCreds: ImCredentials = { ...credentials };
	if (payload.feishu) {
		nextCreds.feishu = {
			appSecret: payload.feishu.appSecret ?? "",
			verificationToken: payload.feishu.verificationToken,
			encryptKey: payload.feishu.encryptKey,
		};
	}
	if (payload.telegram) {
		nextCreds.telegram = { botToken: payload.telegram.botToken ?? "" };
	}
	if (payload.slack) {
		nextCreds.slack = {
			botToken: payload.slack.botToken ?? "",
			appToken: payload.slack.appToken ?? "",
		};
	}
	if (payload.discord) {
		nextCreds.discord = { botToken: payload.discord.botToken ?? "" };
	}
	return nextCreds;
}
