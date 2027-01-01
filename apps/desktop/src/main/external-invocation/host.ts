import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@vetta/coding-agent/config";
import { CODING_AGENT_SESSION_TITLE_GENERATE } from "@vetta/coding-agent/session-extensions";
import { EXTERNAL_INVOCATION_CUSTOM_TYPE } from "@vetta/runtime-core/conversation";
import { getDesktopAgentAccountsService } from "../agent-accounts/host.js";
import { emitConversationListChanged } from "../conversations/conversation-list-events.js";
import { readSessionCwdFromHeader, resolveSessionListCwd } from "../conversations/session-paths.js";
import { locateExternalSessionTitleAsync } from "../external-sessions/external-agent-session-title.js";
import { detectExternalSessionDirectory, externalSessionToolOf } from "../external-sessions/grok-session-locator.js";
import { resolveLoginShellPathAsync } from "../fix-path.js";
import { getLocalPortsService } from "../local-ports/host.js";
import { getAppLogger } from "../logger.js";
import { notify } from "../notifications/notification-service.js";
import { getSharedRuntime } from "../runtime.js";
import { createLocalPtyBackendFactory } from "../terminal/local-pty-backend.js";
import { getDesktopWorkingCopies } from "../working-copies/desktop-working-copies.js";
import type { ExternalDelegationPorts } from "./delegate-tool.js";
import {
	type CachedExternalAgentDetector,
	createCachedExternalAgentDetector,
	detectExternalAgentsOnPathAsync,
} from "./detect-agents.js";
import { createExternalInvocationEntryLedger } from "./entry-ledger.js";
import {
	createExternalInvocationProgramStatusNotifier,
	type ExternalInvocationProgramStatusNotifier,
} from "./program-status-notifications.js";
import { createExternalInvocationService, type ExternalInvocationService } from "./service.js";
import { createExternalInvocationSessionNaming, type ExternalInvocationSessionNaming } from "./session-naming.js";

const log = getAppLogger("external-invocation");

let service: ExternalInvocationService | undefined;
let ledger: ReturnType<typeof createExternalInvocationEntryLedger> | undefined;
let sessionNaming: ExternalInvocationSessionNaming | undefined;
let programStatusNotifier: ExternalInvocationProgramStatusNotifier | undefined;
let agentDetector: CachedExternalAgentDetector | undefined;

export function isExternalAgentRunning(agentId: string): boolean {
	return service?.isAgentRunning(agentId) ?? false;
}

export function invalidateExternalAgentDetectorCache(): void {
	agentDetector?.invalidate();
}

export function externalAgentDetector(): CachedExternalAgentDetector {
	agentDetector ??= createCachedExternalAgentDetector({
		detect: async () => {
			// 复用启动早期 fixPathAsync() 的单飞登录 shell PATH，不再重复拉起第二个 `$SHELL -ilc`。
			const pathValue = await resolveLoginShellPathAsync();
			return detectExternalAgentsOnPathAsync(pathValue, async (candidate) => {
				try {
					await access(candidate, constants.X_OK);
					return true;
				} catch {
					return false;
				}
			});
		},
	});
	return agentDetector;
}

export function resolveExternalSessionsDirectory(agentId: string): string | null {
	const tool = externalSessionToolOf(agentId);
	if (!tool) return null;
	return detectExternalSessionDirectory(tool) ?? null;
}

/** 优先解析工作区托管账号覆盖的外部会话根目录，无覆盖时回落本机默认目录。 */
export async function resolveExternalSessionsRootForWorkspace(agentId: string, cwd: string): Promise<string | null> {
	const managedRoot = await getDesktopAgentAccountsService()
		.resolveExternalSessionsRoot(agentId, cwd)
		.catch(() => null);
	return managedRoot ?? resolveExternalSessionsDirectory(agentId);
}

/** penguin 的委派工具（ADR-0199）与「发给」菜单共用同一套外部调用服务和 CLI 探测缓存。 */
export function externalDelegationPorts(): ExternalDelegationPorts {
	return {
		service: externalInvocationService(),
		listAgents: () => externalAgentDetector().list(),
		sessionsDirectory: (agentId, cwd) => resolveExternalSessionsRootForWorkspace(agentId, cwd),
		now: () => Date.now(),
	};
}

export function retryExternalInvocationLedger(sessionId: string): Promise<void> {
	return ledger?.retry(sessionId) ?? Promise.resolve();
}

export function disposeExternalInvocationHost(): void {
	agentDetector = undefined;
	sessionNaming?.dispose();
	programStatusNotifier?.dispose();
}

export function externalInvocationService(): ExternalInvocationService {
	if (!service) {
		const processes = createLocalPtyBackendFactory();
		const naming = createExternalInvocationSessionNaming({
			getSessionPath: (sessionId) => getSharedRuntime().getSessionPath(sessionId),
			getSessionName: (sessionId) => getSharedRuntime().getSessionName(sessionId),
			hasMessages: (sessionId) => {
				try {
					return getSharedRuntime().getMessages(sessionId).length > 0;
				} catch {
					return false;
				}
			},
			readSessionCwd: readSessionCwdFromHeader,
			resolveListCwd: resolveSessionListCwd,
			generateTitle: (sessionId, userText) =>
				getSharedRuntime().invokeSessionExtension(sessionId, CODING_AGENT_SESSION_TITLE_GENERATE, {
					userText,
					assistantText: "",
				}),
			renameSessionById: (sessionId, name) => getSharedRuntime().renameSessionById(sessionId, name),
			emitListChanged: emitConversationListChanged,
			locateExternalTitle: async (input) => {
				const sessionsRoot = await resolveExternalSessionsRootForWorkspace(input.agentId, input.cwd);
				if (!sessionsRoot) return null;
				return locateExternalSessionTitleAsync({ ...input, sessionsRoot });
			},
			onWarn: (message, error) => log.warn(message, error),
		});
		sessionNaming = naming;
		const notifier = createExternalInvocationProgramStatusNotifier({
			getSessionPath: (sessionId) => getSharedRuntime().getSessionPath(sessionId),
			notifyBlocked: (input) => {
				void notify({ type: "external-invocation-blocked", ...input }).catch((error) => {
					log.warn("external invocation blocked notification failed", error);
				});
			},
			notifyTurnComplete: (input) => {
				void notify({ type: "external-invocation-turn-complete", ...input }).catch((error) => {
					log.warn("external invocation turn notification failed", error);
				});
			},
		});
		programStatusNotifier = notifier;
		ledger = createExternalInvocationEntryLedger(
			join(getAgentDir(), "external-invocations", "ledger.jsonl"),
			async (entry) => {
				// 委派是 penguin 工具调用的一部分，对话里已有工具卡片；再写进会话会多出一张「发给」卡片。
				if (entry.data.delegation) return;
				await getSharedRuntime().appendSessionMetadataEntry(
					entry.sessionId,
					EXTERNAL_INVOCATION_CUSTOM_TYPE,
					entry.data,
				);
				naming.onPersisted(entry.sessionId, entry.data.cwd);
			},
		);
		const localPorts = getLocalPortsService();
		const sessionPortSources = new Map<string, Set<string>>();
		const trackPortSource = (sessionId: string, invocationId: string, cwd: string, agentLabel: string): void => {
			const sourceId = `external:${invocationId}`;
			let set = sessionPortSources.get(sessionId);
			if (!set) {
				set = new Set();
				sessionPortSources.set(sessionId, set);
			}
			set.add(sourceId);
			localPorts.registerOutputSource({
				sourceId,
				cwd,
				sourceKind: "external-invocation",
				sourceLabel: agentLabel,
			});
		};
		const releasePortSource = (sessionId: string, invocationId: string): void => {
			const sourceId = `external:${invocationId}`;
			localPorts.unregisterOutputSource(sourceId);
			const set = sessionPortSources.get(sessionId);
			if (set) {
				set.delete(sourceId);
				if (set.size === 0) sessionPortSources.delete(sessionId);
			}
		};
		service = createExternalInvocationService({
			processes: {
				async start(options) {
					const backend = await processes.openCommand({
						file: options.file,
						args: options.args,
						cwd: options.cwd,
						cols: options.cols ?? 80,
						rows: options.rows ?? 24,
						env: options.env,
						unsetEnvKeys: options.unsetEnvKeys,
					});
					return {
						onData: (listener) => backend.onData(listener),
						onExit: (listener) => backend.onExit((event) => listener({ exitCode: event.exitCode })),
						write: (data) => backend.write(data),
						resize: (cols, rows) => backend.resize(cols, rows),
						kill: () => backend.kill(),
					};
				},
			},
			entries: ledger,
			artifactDirectory: (sessionId) => join(getAgentDir(), "external-invocations", sessionId),
			clock: { now: () => Date.now() },
			ids: { next: () => crypto.randomUUID() },
			sessionsDirectory: resolveExternalSessionsDirectory,
			workingCopies: getDesktopWorkingCopies(),
			resolveLaunchEnvironment: async ({ agentId, cwd }) => {
				const accounts = getDesktopAgentAccountsService();
				const overlay = await accounts.resolveLaunchOverlay(cwd);
				const sessionsRoot = await accounts.resolveExternalSessionsRoot(agentId, cwd);
				return {
					env: overlay.env,
					unsetEnvKeys: overlay.unsetKeys,
					...(sessionsRoot ? { sessionsRoot } : {}),
				};
			},
			onStarted: (notice) => {
				// 委派跑在 penguin 会话里，不应借外部调用改写 penguin 自己的会话标题。
				if (!notice.delegation) naming.onStarted(notice);
				trackPortSource(notice.sessionId, notice.invocationId, notice.cwd, notice.agentLabel);
			},
			onInput: (notice) => {
				if (!notice.delegation) naming.onInput(notice);
			},
			onOutput: (notice) => {
				localPorts.ingestOutput(`external:${notice.invocationId}`, notice.chunk);
			},
			onExited: (notice) => {
				if (!notice.delegation) naming.onExited(notice);
				releasePortSource(notice.sessionId, notice.invocationId);
			},
			onProgramStatus: (notice) => notifier.handle(notice),
			onEntryWriteFailed: (error) => log.warn("external invocation entry write failed", error),
			onSessionDeleted: (sessionId) => {
				naming.forgetSession(sessionId);
				notifier.forgetSession(sessionId);
				const set = sessionPortSources.get(sessionId);
				if (set) {
					for (const sourceId of set) localPorts.unregisterOutputSource(sourceId);
					sessionPortSources.delete(sessionId);
				}
			},
		});
	}
	return service;
}
