import type {
	DialogOpenFileContentsOptions,
	DialogOpenFileOptions,
	DialogSaveCopyOptions,
	DialogSaveDataOptions,
	OpenedFileContents,
	SelectedImageFile,
} from "../preload/api-types/dialog.js";
import {
	PERSIST_IMAGE_FILES_CHANNEL,
	PERSIST_PASTED_TEXT_CHANNEL,
	type PersistedImageResult,
	type PersistedTextResult,
	type PersistImageFileInput,
	type PersistImageInput,
	STAGE_LOCAL_ATTACHMENTS_CHANNEL,
	type StagedAttachmentResult,
} from "./image-cache.js";
import { invokeChannel } from "./ipc-contract.js";

/** 原生文件对话框与图片/文本/附件持久化模块的 IPC 合同（ADR-0198）。 */
export const DIALOG_CHANNELS = {
	PERSIST_IMAGES: invokeChannel<[sessionId: string, images: PersistImageInput[]], PersistedImageResult[]>(
		"vetta:dialog:persist-images",
	),
	PERSIST_IMAGE_FILES: invokeChannel<[sessionId: string, images: PersistImageFileInput[]], PersistedImageResult[]>(
		PERSIST_IMAGE_FILES_CHANNEL,
	),
	PERSIST_PASTED_TEXT: invokeChannel<[sessionId: string, id: string, text: string], PersistedTextResult | null>(
		PERSIST_PASTED_TEXT_CHANNEL,
	),
	STAGE_LOCAL_ATTACHMENTS: invokeChannel<[sessionId: string, paths: string[]], StagedAttachmentResult[]>(
		STAGE_LOCAL_ATTACHMENTS_CHANNEL,
	),
	SELECT_IMAGES: invokeChannel<[], SelectedImageFile[]>("vetta:dialog:select-images"),
	SELECT_FOLDER: invokeChannel<[], string | null>("vetta:dialog:select-folder"),
	SELECT_FOLDERS: invokeChannel<[], string[]>("vetta:dialog:select-folders"),
	SELECT_FILES: invokeChannel<[defaultPath?: string], string[]>("vetta:dialog:select-files"),
	SELECT_FILE: invokeChannel<[options?: DialogOpenFileOptions], string | null>("vetta:dialog:select-file"),
	OPEN_FILE_CONTENTS: invokeChannel<[options?: DialogOpenFileContentsOptions], OpenedFileContents[]>(
		"vetta:dialog:open-file-contents",
	),
	SAVE_HTML: invokeChannel<[defaultFileName: string, content: string], string | null>("vetta:dialog:save-html"),
	SAVE_DATA: invokeChannel<
		[defaultFileName: string, content: string, encoding?: "utf8" | "base64", options?: DialogSaveDataOptions],
		string | null
	>("vetta:dialog:save-data"),
	SAVE_COPY: invokeChannel<[sourcePath: string, options?: DialogSaveCopyOptions], string | null>(
		"vetta:dialog:save-copy",
	),
} as const;
