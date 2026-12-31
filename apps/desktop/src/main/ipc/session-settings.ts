import { DEFAULT_PERSONA_ID, PERSONAS } from "@vetta/coding-agent/profile";
import type { RuntimeHost, SessionExecutionMode, SettingsPatch } from "@vetta/runtime-core";
import { assertProjectSupportsExecutionMode } from "@vetta/runtime-desktop";
import { ipcMain } from "electron";
import { DEFAULT_AGENT_MODE, isAgentMode, MODE_PROMPTS } from "../agent-modes/index.js";
import { withUserExecutionMode } from "../config/desktop-config-store.js";
import { readSessionCwdFromHeader } from "../conversations/session-paths.js";
import { peekSharedRuntime } from "../runtime.js";
import { assertSandboxAvailableForMode } from "../sandbox/capability.js";
import { readDesktopConfig, updateDesktopConfig } from "./fs.js";
import { broadcastToAllWindows } from "./session-broadcast.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import { assertExecutionMode, assertNonEmptyString } from "./session-guards.js";
import { readSettings, updateSettings } from "./settings.js";

export interface SessionSettingsIpcContext {
	readonly getRuntime: () => RuntimeHost;
}

/** session 设置与新会话默认值（执行模式、工作模式、思考强度、个性化）的 handler；不持有要清理的状态。 */
export function registerSessionSettingsIpc({ getRuntime }: SessionSettingsIpcContext): void {
	const resolveDefaultExecutionMode = async (): Promise<SessionExecutionMode> => {
		const config = await readDesktopConfig();
		return config.defaultExecutionMode;
	};

	ipcMain.handle(CHANNELS.UPDATE_SETTINGS, async (_event, sessionId: unknown, partialSettings: SettingsPatch) => {
		assertNonEmptyString(sessionId, "sessionId");
		await getRuntime().updateSettings(sessionId, partialSettings);
	});
	ipcMain.handle(CHANNELS.SET_EXECUTION_MODE, async (_event, sessionId: unknown, mode: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertExecutionMode(mode);
		const runtime = getRuntime();
		const sessionPath = runtime.getSessionPath(sessionId);
		const sessionCwd = sessionPath ? await readSessionCwdFromHeader(sessionPath) : undefined;
		assertProjectSupportsExecutionMode(sessionCwd, mode as SessionExecutionMode);
		await assertSandboxAvailableForMode(mode as SessionExecutionMode, resolveDefaultExecutionMode);
		await runtime.setExecutionMode(sessionId, mode as SessionExecutionMode);
	});

	ipcMain.handle(CHANNELS.SET_GLOBAL_EXECUTION_MODE, async (_event, mode: unknown) => {
		assertExecutionMode(mode);
		await assertSandboxAvailableForMode(mode as SessionExecutionMode, resolveDefaultExecutionMode);
		await updateDesktopConfig((settings) => withUserExecutionMode(settings, mode as SessionExecutionMode));
	});

	// 只更新「新会话默认工作模式」。工作模式在会话创建时固化、会话内不可变，
	// 因此这里不重建任何活跃 session 的插件配置，也不重载 renderer 插件清单
	// （模式已不再排除任何插件，重建出来的是同一份配置）。
	// 广播仅用于各窗口新会话页 toggle 的显示同步。
	ipcMain.handle(CHANNELS.SET_GLOBAL_AGENT_MODE, async (_event, mode: unknown) => {
		const next = isAgentMode(mode) ? mode : DEFAULT_AGENT_MODE;
		await updateDesktopConfig((settings) => ({ ...settings, defaultAgentMode: next }));
		broadcastToAllWindows(CHANNELS.AGENT_MODE_CHANGED, next);
	});

	ipcMain.handle(CHANNELS.SET_GLOBAL_THINKING, (_event, level: unknown) => {
		assertNonEmptyString(level, "level");
		// Broadcast to all open sessions (no-op if runtime has not been initialized yet)
		peekSharedRuntime()?.updateGlobalThinkingLevel(level as Parameters<RuntimeHost["updateGlobalThinkingLevel"]>[0]);
		// Persist to settings.json
		updateSettings((settings) => {
			settings.defaultThinkingLevel = level;
		});
	});

	ipcMain.handle(CHANNELS.GET_GLOBAL_THINKING, () => {
		const settings = readSettings();
		return (settings.defaultThinkingLevel as string) ?? "off";
	});

	// 个性化人设清单：唯一来源是 coding-agent 注册表，只下发 id/label/description，不含提示词正文。
	ipcMain.handle(CHANNELS.GET_PERSONAS, () => {
		return PERSONAS.map((p) => ({ id: p.id, label: p.label, description: p.description }));
	});

	// 工作模式注册表：唯一来源是 main/agent-modes 的 modes/*.md（ADR-0071），只下发
	// id/label/description/icon，不含提示词正文。renderer 的模式 toggle 据此遍历渲染，
	// 新增模式无需改任何 UI 代码。
	ipcMain.handle(CHANNELS.GET_AGENT_MODES, () => {
		return MODE_PROMPTS.map((m) => ({
			id: m.id,
			label: m.label,
			description: m.description,
			icon: m.icon,
		}));
	});

	// 个性化配置（人设 + 自定义指令）。仅写盘；运行中的 session 在下一轮 prompt 经
	// settingsManager.reloadPersonalizationSettings() 懒重建生效，无需重启或广播。
	ipcMain.handle(CHANNELS.GET_PERSONALIZATION, () => {
		const settings = readSettings();
		const p = settings.personalization as { personaId?: string; customPrompt?: string } | undefined;
		return {
			personaId: p?.personaId ?? DEFAULT_PERSONA_ID,
			customPrompt: p?.customPrompt ?? "",
		};
	});

	ipcMain.handle(CHANNELS.SET_PERSONALIZATION, (_event, input: unknown) => {
		if (typeof input !== "object" || input === null) {
			throw new Error("Invalid personalization payload");
		}
		const { personaId, customPrompt } = input as { personaId?: unknown; customPrompt?: unknown };
		if (typeof personaId !== "string" || !PERSONAS.some((p) => p.id === personaId)) {
			throw new Error("Invalid personaId");
		}
		if (typeof customPrompt !== "string") {
			throw new Error("Invalid customPrompt");
		}
		updateSettings((settings) => {
			settings.personalization = { personaId, customPrompt };
		});
	});
}
