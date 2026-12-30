import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ProgramStatusFacet } from "@/shared/program-status";

export interface ProgramStatusLabels {
	readonly working: string;
	readonly workingProgress: (progress: number) => string;
	readonly blocked: string;
	readonly blockedPermission: string;
	readonly blockedQuestion: string;
	readonly blockedAuth: string;
	readonly idle: string;
	readonly done: string;
	readonly error: string;
	readonly lineWithMessage: (label: string, message: string) => string;
}

/** 将 OSC 7501 状态映射为精准短标签（如「需要批准」「运行中 · 65%」）。 */
export function formatProgramStatusLabel(facet: ProgramStatusFacet, labels: ProgramStatusLabels): string {
	switch (facet.state) {
		case "blocked":
			switch (facet.kind) {
				case "permission":
					return labels.blockedPermission;
				case "question":
					return labels.blockedQuestion;
				case "auth":
					return labels.blockedAuth;
				default:
					return labels.blocked;
			}
		case "working":
			return facet.progress !== undefined ? labels.workingProgress(facet.progress) : labels.working;
		case "done":
			return labels.done;
		case "error":
			return labels.error;
		case "idle":
			return labels.idle;
	}
}

/** 单行完整描述：有实时短语时拼接为「需要批准：approve Write: src/app.ts」，否则返回短标签。 */
export function formatProgramStatusLine(facet: ProgramStatusFacet, labels: ProgramStatusLabels): string {
	const label = formatProgramStatusLabel(facet, labels);
	return facet.message ? labels.lineWithMessage(label, facet.message) : label;
}

/** 供 React 组件与连接层 Hook 统一取已本地化的 OSC 7501 文案表。 */
export function useProgramStatusLabels(): ProgramStatusLabels {
	const { t } = useTranslation("common");
	return useMemo<ProgramStatusLabels>(
		() => ({
			working: t("programStatus.working"),
			workingProgress: (progress) => t("programStatus.workingProgress", { progress }),
			blocked: t("programStatus.blocked"),
			blockedPermission: t("programStatus.blockedPermission"),
			blockedQuestion: t("programStatus.blockedQuestion"),
			blockedAuth: t("programStatus.blockedAuth"),
			idle: t("programStatus.idle"),
			done: t("programStatus.done"),
			error: t("programStatus.error"),
			lineWithMessage: (label, message) => t("programStatus.lineWithMessage", { label, message }),
		}),
		[t],
	);
}
