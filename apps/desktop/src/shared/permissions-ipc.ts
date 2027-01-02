import type { PermissionKind, PermissionsSnapshot } from "../preload/api-types/system.js";
import { invokeChannel } from "./ipc-contract.js";

/** 系统权限探测与跳转设置面板模块的 IPC 合同（ADR-0198）。 */
export const PERMISSIONS_CHANNELS = {
	CHECK_ALL: invokeChannel<[], PermissionsSnapshot>("vetta:permissions:check-all"),
	OPEN_PANE: invokeChannel<[kind: PermissionKind], void>("vetta:permissions:open-pane"),
} as const;
