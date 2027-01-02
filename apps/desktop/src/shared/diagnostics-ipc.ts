import type { DiagnosticsExportOptions, DiagnosticsExportResult } from "../preload/api-types/diagnostics.js";
import { invokeChannel } from "./ipc-contract.js";

/** 诊断包导出与日志目录模块的 IPC 合同（ADR-0198）。 */
export const DIAGNOSTICS_CHANNELS = {
	EXPORT: invokeChannel<[options?: DiagnosticsExportOptions], DiagnosticsExportResult>("vetta:diagnostics:export"),
	GET_LOG_DIR: invokeChannel<[], string>("vetta:diagnostics:get-log-dir"),
} as const;
