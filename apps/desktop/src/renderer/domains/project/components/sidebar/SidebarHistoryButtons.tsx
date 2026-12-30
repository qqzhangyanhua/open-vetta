import {
	canGoBackNavigationAtom,
	canGoForwardNavigationAtom,
	stepNavigationHistoryAtom,
} from "@shared/store/navigation-history-atoms";
import { useRouter } from "@tanstack/react-router";
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, type JSX } from "react";
import { useTranslation } from "react-i18next";
import type { SidebarProps } from "./types";

export interface SidebarHistoryButtonsProps {
	readonly onOpenSession: SidebarProps["onOpenSession"];
}

/**
 * 侧栏顶部的后退 / 前进导航按钮：
 * 统一在近期打开的会话与页面视图之间来回切换，弥补桌面端所有聊天会话共用 `/` 路由导致原生历史栈无法按会话回退的缺口。
 */
export function SidebarHistoryButtons({ onOpenSession }: SidebarHistoryButtonsProps): JSX.Element {
	const { t } = useTranslation("project");
	const router = useRouter();
	const canGoBack = useAtomValue(canGoBackNavigationAtom);
	const canGoForward = useAtomValue(canGoForwardNavigationAtom);
	const stepHistory = useSetAtom(stepNavigationHistoryAtom);

	const step = useCallback(
		(delta: -1 | 1) => {
			const target = stepHistory(delta);
			if (!target) return;
			if (target.kind === "session") {
				void onOpenSession(target.cwd, target.sessionPath);
				return;
			}
			router.history.push(target.href);
		},
		[onOpenSession, router, stepHistory],
	);

	return (
		<div className="no-drag flex shrink-0 items-center gap-0.5">
			<button
				type="button"
				disabled={!canGoBack}
				title={t("sidebar.history.back")}
				aria-label={t("sidebar.history.back")}
				onClick={() => step(-1)}
				className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
			>
				<span aria-hidden className="icon-[solar--arrow-left-linear] size-3.5" />
			</button>
			<button
				type="button"
				disabled={!canGoForward}
				title={t("sidebar.history.forward")}
				aria-label={t("sidebar.history.forward")}
				onClick={() => step(1)}
				className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
			>
				<span aria-hidden className="icon-[solar--arrow-right-linear] size-3.5" />
			</button>
		</div>
	);
}
