import { useNarrowScreen } from "@shared/hooks/useNarrowScreen";
import { useOpenFilePreview } from "@shared/hooks/useOpenFilePreview";
import { resolveLocalFilePath } from "@shared/lib/resolve-local-file-path";
import { isSubPath } from "@shared/lib/utils";
import {
	linkOpenTargetAtom,
	openUrlInActivityWorkspaceAtom,
	resolveLinkOpenTarget,
	showToast,
} from "@shared/store/atoms";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { revealPluginFileExplorerPath } from "../../plugins/runtime/plugin-file-explorer-host";
import type { TerminalLinkActivateHandler, TerminalLinkActivationEvent, TerminalLinkTarget } from "./terminal-links";

export interface UseTerminalLinkActionOptions {
	/** 终端自身的当前工作目录（解析相对路径时使用）。 */
	readonly cwd: string | null;
	/** 所属活动工作区的项目根目录（判断是否走右侧内嵌预览与文件树定位）。 */
	readonly workspaceCwd?: string | null;
	/** 活动面板工作空间 id（切换文件/浏览器 tab 时使用）。 */
	readonly workspaceId?: string | null;
}

/**
 * 终端链接点击动作（供外部智能体终端与内置终端共用）：
 * - 文件路径 / OSC 8 `file://`：解析相对路径，工作区内先确认存在后打开右侧活动面板文件预览并在文件树中定位；
 *   工作区外交给全局预览（由既有 `PreviewConsentGate` 守卫）。
 * - HTTP(S) / mailto URL：遵循用户 `linkOpenTargetAtom` 设置（内置浏览器或系统浏览器，`Alt+Click` 反向）。
 */
export function useTerminalLinkAction({
	cwd,
	workspaceCwd,
	workspaceId,
}: UseTerminalLinkActionOptions): TerminalLinkActivateHandler {
	const { t } = useTranslation("chat");
	const effectiveBaseCwd = cwd ?? workspaceCwd ?? null;
	const effectiveWorkspaceCwd = workspaceCwd ?? cwd ?? null;
	const effectiveWorkspaceId = workspaceId ?? effectiveWorkspaceCwd;
	const openFilePreview = useOpenFilePreview(effectiveWorkspaceCwd, effectiveWorkspaceId, true);
	const openUrlInWorkspace = useSetAtom(openUrlInActivityWorkspaceAtom);
	const linkOpenTarget = useAtomValue(linkOpenTargetAtom);
	const narrow = useNarrowScreen();

	return useCallback(
		(target: TerminalLinkTarget, event: TerminalLinkActivationEvent = {}) => {
			if (target.kind === "url") {
				const openTarget = resolveLinkOpenTarget(linkOpenTarget, event.alternate === true);
				if (openTarget === "builtin" && effectiveWorkspaceId && /^https?:/i.test(target.url)) {
					openUrlInWorkspace({ workspaceId: effectiveWorkspaceId, url: target.url });
					return;
				}
				void window.vetta?.shell?.openExternal(target.url).catch((error: unknown) => {
					console.warn("[terminal] open external link failed", error);
				});
				return;
			}

			const resolved = resolveLocalFilePath(target.path, effectiveBaseCwd);
			const insideWorkspace = Boolean(effectiveWorkspaceCwd && isSubPath(resolved, effectiveWorkspaceCwd));

			const openResolvedFile = (): void => {
				openFilePreview(resolved);
				if (!narrow && insideWorkspace) {
					void revealPluginFileExplorerPath(resolved, { select: true, focus: false }).catch(() => undefined);
				}
			};

			// 工作区内可安全 stat 校验，防止点击终端里已删除或拼写错误的路径时弹出空预览。
			// 工作区外不调 fs.stat（主进程会因项目边界抛错），直接交给全局预览与 PreviewConsentGate 处理。
			const statFn = window.vetta?.fs?.stat;
			if (insideWorkspace && typeof statFn === "function") {
				void statFn(resolved)
					.then((stat) => {
						if (stat === null) {
							showToast({ variant: "warning", message: t("markdown.fileMissing", { path: resolved }) });
							return;
						}
						openResolvedFile();
					})
					.catch(() => {
						openResolvedFile();
					});
				return;
			}

			openResolvedFile();
		},
		[
			effectiveBaseCwd,
			effectiveWorkspaceCwd,
			effectiveWorkspaceId,
			linkOpenTarget,
			narrow,
			openFilePreview,
			openUrlInWorkspace,
			t,
		],
	);
}
