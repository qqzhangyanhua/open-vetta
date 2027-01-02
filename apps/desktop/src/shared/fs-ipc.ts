import {
	type FileExplorerEntryKind,
	FS_NEEDS_PREVIEW_CONSENT_CHANNEL,
	FS_READ_TEXT_PREVIEW_CHANNEL,
	FS_REQUEST_PREVIEW_CONSENT_CHANNEL,
	type FsEditableTextSnapshot,
	type FsEntry,
	type FsFileRef,
	type FsSaveEditableTextOptions,
	type FsSaveEditableTextResult,
	type FsStatResult,
	type FsTextPreviewResult,
	type ListFilesRecursiveRequest,
} from "../preload/fs-types.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

/** 文件系统读写、预览授权、文本编辑保存与目录监听模块的 IPC 合同（ADR-0198）。 */
export const FS_CHANNELS = {
	READ_DIR: invokeChannel<[dirPath: string], FsEntry[]>("vetta:fs:read-dir"),
	READ_FILE: invokeChannel<[filePath: string], { content: string; encoding: "utf8" | "base64" }>("vetta:fs:read-file"),
	READ_TEXT_PREVIEW: invokeChannel<[filePath: string], FsTextPreviewResult>(FS_READ_TEXT_PREVIEW_CHANNEL),
	NEEDS_PREVIEW_CONSENT: invokeChannel<[filePath: string], boolean>(FS_NEEDS_PREVIEW_CONSENT_CHANNEL),
	REQUEST_PREVIEW_CONSENT: invokeChannel<[filePath: string], boolean>(FS_REQUEST_PREVIEW_CONSENT_CHANNEL),
	READ_EDITABLE_TEXT: invokeChannel<[filePath: string], FsEditableTextSnapshot>("vetta:fs:read-editable-text"),
	SAVE_EDITABLE_TEXT: invokeChannel<
		[filePath: string, content: string, options: FsSaveEditableTextOptions],
		FsSaveEditableTextResult
	>("vetta:fs:save-editable-text"),
	WRITE_FILE: invokeChannel<[filePath: string, content: string, encoding?: "utf8" | "base64"], void>(
		"vetta:fs:write-file",
	),
	STAT: invokeChannel<[filePath: string], FsStatResult | null>("vetta:fs:stat"),
	RENAME: invokeChannel<[oldPath: string, newPath: string], void>("vetta:fs:rename"),
	DELETE: invokeChannel<[targetPath: string], void>("vetta:fs:delete"),
	MOVE: invokeChannel<[sourcePath: string, destDir: string], void>("vetta:fs:move"),
	CREATE_ENTRY: invokeChannel<[parentDirectory: string, name: string, kind: FileExplorerEntryKind], FsEntry>(
		"vetta:fs:create-entry",
	),
	CREATE_DIRECTORY: invokeChannel<[dirPath: string], void>("vetta:fs:create-directory"),
	LIST_SUB_DIRS: invokeChannel<[dirPath: string], FsEntry[]>("vetta:fs:list-sub-dirs"),
	LIST_FILES_RECURSIVE: invokeChannel<[rootPath: string, options?: ListFilesRecursiveRequest], FsFileRef[]>(
		"vetta:fs:list-files-recursive",
	),
	WATCH_DIR: invokeChannel<[dirPath: string], void>("vetta:fs:watch-dir"),
	UNWATCH_DIR: invokeChannel<[dirPath: string], void>("vetta:fs:unwatch-dir"),
	DIR_CHANGED: eventChannel<[dirPath: string]>("vetta:fs:dir-changed"),
} as const;
