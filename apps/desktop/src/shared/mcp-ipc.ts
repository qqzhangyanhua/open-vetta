import type {
	McpAvailableTool,
	McpConfigData,
	McpReferenceableServer,
	McpSetupLoginStartResult,
	McpSetupLoginStatus,
} from "../preload/api-types/mcp.js";
import { invokeChannel } from "./ipc-contract.js";

/** MCP 配置、工具发现、OAuth 授权与二维码登录模块的 IPC 合同（ADR-0198）。 */
export const MCP_CHANNELS = {
	LIST_TOOLS: invokeChannel<[serverName: string, cwd?: string], McpAvailableTool[]>("vetta:mcp:list-tools"),
	LIST_REFERENCEABLE: invokeChannel<[cwd?: string], McpReferenceableServer[]>("vetta:mcp:list-referenceable"),
	GET: invokeChannel<[], McpConfigData>("vetta:mcp:get"),
	SET: invokeChannel<[config: McpConfigData], void>("vetta:mcp:set"),
	LOGIN: invokeChannel<
		[
			serverName: string,
			options?: { url?: string; oauthClientId?: string; oauthDeviceFlow?: boolean; oauthScopes?: string },
		],
		void
	>("vetta:mcp:login"),
	LOGOUT: invokeChannel<[serverName: string], void>("vetta:mcp:logout"),
	HAS_AUTH: invokeChannel<[serverName: string], boolean>("vetta:mcp:has-auth"),
	AUTH_STATUS: invokeChannel<[serverNames: string[]], Record<string, boolean>>("vetta:mcp:auth-status"),
	GET_SETUP_LOGIN_STATUS: invokeChannel<[serverName: string], McpSetupLoginStatus>("vetta:mcp:get-setup-login-status"),
	START_SETUP_LOGIN: invokeChannel<[serverName: string, requestId: string], McpSetupLoginStartResult>(
		"vetta:mcp:start-setup-login",
	),
	CANCEL_SETUP_LOGIN: invokeChannel<[requestId: string], void>("vetta:mcp:cancel-setup-login"),
	CLEAR_SETUP_LOGIN: invokeChannel<[serverName: string], McpSetupLoginStatus>("vetta:mcp:clear-setup-login"),
} as const;
