import {
	CODING_AGENT_BACKGROUND_TASK_KILL,
	CODING_AGENT_BACKGROUND_TASK_OUTPUT_READ,
	CODING_AGENT_BACKGROUND_TASKS_CLEAR_FINISHED,
	CODING_AGENT_PERMISSION_MODE_SET,
	CODING_AGENT_PLAN_MODE_STATE_READ,
	CODING_AGENT_SUBAGENT_INTERRUPT,
	isCodingAgentPermissionMode,
} from "@vetta/coding-agent/session-extensions";
import type { RuntimeHost } from "@vetta/runtime-core";
import { ipcMain, type WebContents } from "electron";
import type { DesktopGoalController } from "../conversations/desktop-goal-controller.js";
import { sendToRenderer } from "../conversations/renderer-interaction-requests.js";
import { getDesktopMcpAppRegistry } from "../mcp/mcp-app-runtime.js";
import { getDesktopMcpTaskCoordinator, getDesktopMcpTaskRegistry } from "../mcp/mcp-task-runtime.js";
import { SESSION_CHANNELS as CHANNELS } from "./session-channels.js";
import {
	assertMcpAppSender,
	assertNonEmptyString,
	normalizeMcpAppResourceRead,
	normalizeMcpAppToolCall,
} from "./session-guards.js";

export interface SessionExtensionsIpcContext {
	readonly webContents: WebContents;
	readonly getRuntime: () => RuntimeHost;
	readonly getGoalController: () => DesktopGoalController;
}

/**
 * session 扩展能力的 handler：计划模式、目标、MCP 任务与 MCP App、沙箱授权记录、后台任务、子代理中断。
 * 返回摘掉 MCP 任务变更推送的 disposer。
 */
export function registerSessionExtensionsIpc({
	webContents,
	getRuntime,
	getGoalController,
}: SessionExtensionsIpcContext): () => void {
	const mcpTaskRegistry = getDesktopMcpTaskRegistry();
	const mcpTaskCoordinator = getDesktopMcpTaskCoordinator();
	const mcpAppRegistry = getDesktopMcpAppRegistry();
	const unregisterMcpTasksChanged = mcpTaskRegistry.onChanged((event) => {
		sendToRenderer(webContents, CHANNELS.MCP_TASKS_CHANGED, event);
	});

	ipcMain.handle(CHANNELS.PLAN_MODE_GET_STATE, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().invokeSessionExtensionSync(sessionId, CODING_AGENT_PLAN_MODE_STATE_READ, undefined);
	});
	ipcMain.handle(CHANNELS.PLAN_MODE_SET_PERMISSION_MODE, (_event, sessionId: unknown, permissionMode: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		if (!isCodingAgentPermissionMode(permissionMode)) throw new Error("Invalid permission mode");
		return getRuntime().invokeSessionExtensionSync(sessionId, CODING_AGENT_PERMISSION_MODE_SET, { permissionMode });
	});
	ipcMain.handle(CHANNELS.GOAL_GET_STATE, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getGoalController().read(sessionId);
	});
	ipcMain.handle(CHANNELS.GOAL_START, (_event, sessionId: unknown, objective: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(objective, "objective");
		return getGoalController().start(sessionId, objective);
	});
	ipcMain.handle(CHANNELS.GOAL_PAUSE, (_event, sessionId: unknown, goalId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(goalId, "goalId");
		return getGoalController().pause(sessionId, goalId);
	});
	ipcMain.handle(CHANNELS.GOAL_RESUME, (_event, sessionId: unknown, goalId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(goalId, "goalId");
		return getGoalController().resume(sessionId, goalId);
	});
	ipcMain.handle(CHANNELS.GOAL_CLEAR, (_event, sessionId: unknown, goalId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(goalId, "goalId");
		return getGoalController().clear(sessionId, goalId);
	});

	ipcMain.handle(CHANNELS.MCP_TASKS_LIST, (_event, sessionId: unknown) => {
		if (sessionId === undefined) return mcpTaskRegistry.listPublic();
		assertNonEmptyString(sessionId, "sessionId");
		return mcpTaskRegistry.listPublic(sessionId);
	});
	ipcMain.handle(CHANNELS.MCP_TASKS_CANCEL, (_event, id: unknown) => {
		assertNonEmptyString(id, "MCP task id");
		return mcpTaskCoordinator.cancel(id);
	});
	ipcMain.handle(CHANNELS.MCP_TASKS_CLEAR_FINISHED, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return mcpTaskRegistry.clearTerminal(sessionId);
	});
	ipcMain.handle(CHANNELS.MCP_APP_SURFACE_GET, (event, id: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		assertNonEmptyString(id, "MCP App surface id");
		return mcpAppRegistry.getSurface(id);
	});
	ipcMain.handle(CHANNELS.MCP_APP_CALL_TOOL, async (event, input: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		const request = normalizeMcpAppToolCall(input);
		return await mcpAppRegistry.callTool(request.surfaceId, request.name, request.arguments);
	});
	ipcMain.handle(CHANNELS.MCP_APP_READ_RESOURCE, async (event, input: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		const request = normalizeMcpAppResourceRead(input);
		return await mcpAppRegistry.readResource(request.surfaceId, request.uri);
	});
	ipcMain.handle(CHANNELS.MCP_APP_RELEASE, (event, id: unknown) => {
		assertMcpAppSender(event.sender, webContents);
		assertNonEmptyString(id, "MCP App surface id");
		return mcpAppRegistry.release(id);
	});

	ipcMain.handle(CHANNELS.SANDBOX_GRANTS_LIST, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().listSandboxGrants(sessionId);
	});

	ipcMain.handle(CHANNELS.SANDBOX_GRANTS_REVOKE, (_event, sessionId: unknown, grantId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(grantId, "grantId");
		return getRuntime().revokeSandboxGrant(sessionId, grantId);
	});

	ipcMain.handle(CHANNELS.SANDBOX_GRANTS_REVOKE_ALL, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().revokeAllSandboxGrants(sessionId);
	});

	ipcMain.handle(CHANNELS.BACKGROUND_TASKS_CLEAR_FINISHED, (_event, sessionId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		return getRuntime().invokeSessionExtension(sessionId, CODING_AGENT_BACKGROUND_TASKS_CLEAR_FINISHED, undefined);
	});

	ipcMain.handle(CHANNELS.BACKGROUND_TASKS_KILL, (_event, sessionId: unknown, taskId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(taskId, "taskId");
		return getRuntime().invokeSessionExtension(sessionId, CODING_AGENT_BACKGROUND_TASK_KILL, { taskId });
	});

	ipcMain.handle(CHANNELS.BACKGROUND_TASKS_READ_OUTPUT, (_event, sessionId: unknown, taskId: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(taskId, "taskId");
		return getRuntime().invokeSessionExtension(sessionId, CODING_AGENT_BACKGROUND_TASK_OUTPUT_READ, { taskId });
	});

	ipcMain.handle(CHANNELS.SUBAGENT_INTERRUPT, async (_event, sessionId: unknown, target: unknown) => {
		assertNonEmptyString(sessionId, "sessionId");
		assertNonEmptyString(target, "target");
		const snap = await getRuntime().invokeSessionExtension(sessionId, CODING_AGENT_SUBAGENT_INTERRUPT, { target });
		return snap != null;
	});

	return unregisterMcpTasksChanged;
}
