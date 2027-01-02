import type {
	FileTransferAction,
	FileTransferConflictPolicy,
	FileTransferPlan,
	FileTransferResult,
} from "../preload/fs-types.js";
import { invokeChannel } from "./ipc-contract.js";

export const FILE_TRANSFER_CHANNELS = {
	PREPARE_DROP: invokeChannel<[sourcePaths: string[], destinationDirectory: string], FileTransferPlan>(
		"vetta:file-transfer:prepare-drop",
	),
	COMMIT_DROP: invokeChannel<
		[planId: string, action: FileTransferAction, conflictPolicy: FileTransferConflictPolicy],
		FileTransferResult
	>("vetta:file-transfer:commit-drop"),
	CANCEL_DROP: invokeChannel<[planId: string], void>("vetta:file-transfer:cancel-drop"),
	// renderer → main 单向 send（startDrag 必须在 dragstart 同一轮同步触发，不得 await）
	START_DRAG: "vetta:file-transfer:start-drag",
	CACHE_DRAG_ICON: "vetta:file-transfer:cache-drag-icon",
} as const;
