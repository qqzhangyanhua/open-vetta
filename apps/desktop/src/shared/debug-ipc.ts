import type { RequestFileInfo, ToolCallRecord } from "../preload/api-types/debug.js";
import { invokeChannel } from "./ipc-contract.js";

/** 调试数据解析与请求快照目录模块的 IPC 合同（ADR-0198）。 */
export const DEBUG_CHANNELS = {
	PARSE_TOOL_CALLS: invokeChannel<[sessionPath: string], ToolCallRecord[]>("vetta:debug:parse-tool-calls"),
	LIST_REQUEST_FILES: invokeChannel<[projectName: string, sessionId: string], RequestFileInfo[]>(
		"vetta:debug:list-request-files",
	),
	CLEAR_DEBUG_DIR: invokeChannel<[], void>("vetta:debug:clear-debug-dir"),
} as const;
