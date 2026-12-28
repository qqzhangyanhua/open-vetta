import {
	activityPanelOpenAtom,
	type ChatConversationItem,
	closeInlineFilePreviewAtom,
	defaultImConversationCwdAtom,
	inlineFilePreviewContextReadonlyAtom,
	knowledgeProcessingCwdAtom,
} from "@shared/store/atoms";
import { useParams } from "@tanstack/react-router";
import type { HistoryEntry } from "@vetta/runtime-core";
import type { TFunction } from "i18next";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { EXTERNAL_ORIGIN_MARKER_TYPE, EXTERNAL_SESSION_HISTORY_UNAVAILABLE } from "../external-history-display";
import { useSessionHistoryViewer } from "./useSessionHistoryViewer";

/**
 * 判断 filePath 是否位于 dir 目录之下，分隔符无关（Windows 上 session path 用反斜杠、
 * 手动拼 `dir + "/"` 前缀会因 `\` vs `/` 匹配失败，导致 KB/IM 面板判定为 false）。
 */
function isPathUnderDir(filePath: string, dir: string): boolean {
	if (!filePath || !dir) return false;
	const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
	return `${norm(filePath)}/`.startsWith(`${norm(dir)}/`);
}

export interface SessionViewerPageModel {
	path: string;
	error: string | null;
	messages: ChatConversationItem[];
	exporting: boolean;
	exportTitle: string;
	isKnowledge: boolean;
	isIm: boolean;
	imCwd: string;
	kbCwd: string;
	panelOpen: boolean;
	emptyPathLabel: string;
	errorPrefix: string;
	sourceBannerLabel: string | null;
	canContinueFrom: boolean;
	onStartExport: () => void;
	onTogglePanel: () => void;
	onExportFinished: () => void;
}

export function useSessionViewerPageModel(): SessionViewerPageModel {
	const { t } = useTranslation("chat");
	const params = useParams({ strict: false }) as { path?: string };
	const encodedPath = params.path as string | undefined;
	const path = encodedPath ? decodeURIComponent(encodedPath) : "";

	const { messages, history, error: rawError } = useSessionHistoryViewer(path || undefined);
	const error = useMemo(() => (rawError ? mapViewerLoadError(rawError, t) : null), [rawError, t]);
	const sourceBannerLabel = useMemo(() => resolveSourceBannerLabel(history, t), [history, t]);
	const canContinueFrom = useMemo(() => isExternalToolHistory(history), [history]);
	const [exporting, setExporting] = useState(false);
	const imCwd = useAtomValue(defaultImConversationCwdAtom);
	const kbCwd = useAtomValue(knowledgeProcessingCwdAtom);
	const [panelOpen, setPanelOpen] = useAtom(activityPanelOpenAtom);
	const inlinePreviewCtx = useAtomValue(inlineFilePreviewContextReadonlyAtom);
	const inlinePreviewActive = inlinePreviewCtx !== null;
	const closeInlinePreview = useSetAtom(closeInlineFilePreviewAtom);
	const isIm = useMemo(() => isPathUnderDir(path, imCwd), [path, imCwd]);
	const exportTitle = useMemo(() => {
		const fileName = path.split(/[\\/]/).at(-1) ?? t("sessionViewer.export.defaultTitle");
		return fileName.replace(/\.jsonl$/i, "");
	}, [path, t]);
	const handleStartExport = useCallback(() => setExporting(true), []);
	const handleExportFinished = useCallback(() => setExporting(false), []);
	const isKnowledge = useMemo(() => isPathUnderDir(path, kbCwd), [path, kbCwd]);

	const handleTogglePanel = useCallback(() => {
		if (inlinePreviewActive) {
			closeInlinePreview();
			setPanelOpen(false);
			return;
		}
		setPanelOpen((o) => !o);
	}, [inlinePreviewActive, closeInlinePreview, setPanelOpen]);

	return {
		path,
		error,
		messages,
		exporting,
		exportTitle,
		isKnowledge,
		isIm,
		imCwd: imCwd || "",
		kbCwd: kbCwd || "",
		panelOpen,
		emptyPathLabel: t("sessionViewer.emptyState.noPath"),
		errorPrefix: t("sessionViewer.error.loadPrefix"),
		sourceBannerLabel,
		canContinueFrom,
		onStartExport: handleStartExport,
		onTogglePanel: handleTogglePanel,
		onExportFinished: handleExportFinished,
	};
}

function resolveSourceBannerLabel(history: readonly HistoryEntry[], t: TFunction<"chat">): string | null {
	const tool = readExternalOriginTool(history);
	if (tool === "grok") return t("sessionViewer.sourceBanner.grok");
	if (tool === "claude-code") return t("sessionViewer.sourceBanner.claudeCode");
	if (tool === "codex") return t("sessionViewer.sourceBanner.codex");
	if (tool === "cursor-agent") return t("sessionViewer.sourceBanner.cursorAgent");
	if (tool === "pi") return t("sessionViewer.sourceBanner.pi");
	if (tool === "omp") return t("sessionViewer.sourceBanner.omp");
	if (typeof tool === "string" && tool.trim()) return t("sessionViewer.sourceBanner.unknown");
	return null;
}

function isExternalToolHistory(history: readonly HistoryEntry[]): boolean {
	const tool = readExternalOriginTool(history);
	return typeof tool === "string" && tool.trim().length > 0;
}

function readExternalOriginTool(history: readonly HistoryEntry[]): unknown {
	const marker = history.find(
		(entry) => entry.type === "custom_marker" && entry.customType === EXTERNAL_ORIGIN_MARKER_TYPE,
	);
	if (!marker || marker.type !== "custom_marker") return undefined;
	const details = marker.details;
	return details && typeof details === "object" && !Array.isArray(details) && "tool" in details
		? details.tool
		: undefined;
}

function mapViewerLoadError(message: string, t: TFunction<"chat">): string {
	// Electron 会把主进程错误包成
	// "Error invoking remote method '…': Error: <code>"，不能只做全等比较。
	if (message.includes(EXTERNAL_SESSION_HISTORY_UNAVAILABLE.corrupted_header)) {
		return t("sessionViewer.error.corruptedHeader");
	}
	if (message.includes(EXTERNAL_SESSION_HISTORY_UNAVAILABLE.unsupported_version)) {
		return t("sessionViewer.error.unsupportedVersion");
	}
	return message;
}
