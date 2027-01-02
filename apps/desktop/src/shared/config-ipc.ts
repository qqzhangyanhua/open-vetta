import type { DesktopConfigData, DesktopConfigPatchData } from "../preload/api-types/config.js";
import { invokeChannel } from "./ipc-contract.js";
import type { SandboxDirectoryProblem } from "./sandbox-directories.js";

/** 桌面应用配置读写与沙箱目录检测模块的 IPC 合同（ADR-0198）。 */
export const CONFIG_CHANNELS = {
	GET: invokeChannel<[], DesktopConfigData>("vetta:config:get"),
	SET: invokeChannel<[config: DesktopConfigPatchData], void>("vetta:config:set"),
	CHECK_SANDBOX_DIRECTORY: invokeChannel<[path: string], SandboxDirectoryProblem | null>(
		"vetta:config:check-sandbox-directory",
	),
	RECHECK_SANDBOX: invokeChannel<[], void>("vetta:config:recheck-sandbox"),
} as const;
