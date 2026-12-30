import {
	formatTriggerIndicatorCount,
	resolveCommandMenuTriggerIndicator,
} from "@domains/command-menu/lib/trigger-indicator";
import { formatShortcut } from "@shared/lib/platform";
import { getEffectiveShortcut, loadShortcutBindings } from "@shared/lib/shortcuts";
import { commandMenuOpenAtom } from "@shared/store/atoms";
import { sessionActivityAtom } from "@shared/store/session-activity-atoms";
import { Button } from "@vetta-org/ui/button";
import { cn } from "@vetta-org/ui/utils";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect, useMemo, useState, type JSX } from "react";
import { useTranslation } from "react-i18next";

/**
 * 侧栏顶部的 Command Menu（快速搜索/启动器）入口。
 *
 * 默认以紧凑常驻搜索条（`variant="bar"`）放在侧栏顶栏正下方，点击直达 ⌘T 启动器，
 * 右侧显示活跃会话角标或当前快捷键；也支持 `variant="icon"` 供紧凑工具栏复用。
 *
 * 面板里「进行中」组有会话时，挂一个数字角标（会话数）：等回答为琥珀色、
 * 跑完未看为主色、只是在跑为低调的中性色——数字已经说明「有事」，颜色只区分要不要动手。
 */
/** Tailwind 只认字面量类名，所以按状态写成常量表。 */
const TRIGGER_INDICATOR_TONE = {
	waiting: "bg-amber-500 text-white",
	unread: "bg-primary text-primary-foreground",
	running: "bg-foreground/15 text-foreground",
} as const;

export interface SidebarCommandMenuTriggerProps {
	readonly variant?: "bar" | "icon";
}

export function SidebarCommandMenuTrigger({ variant = "bar" }: SidebarCommandMenuTriggerProps = {}): JSX.Element {
	const { t } = useTranslation("common");
	const setOpen = useSetAtom(commandMenuOpenAtom);
	const [shortcut, setShortcut] = useState("");
	const activity = useAtomValue(sessionActivityAtom);
	const indicator = useMemo(() => resolveCommandMenuTriggerIndicator(activity), [activity]);

	useEffect(() => {
		let active = true;
		const apply = (bindings: Parameters<typeof getEffectiveShortcut>[1]) => {
			if (active) setShortcut(getEffectiveShortcut("open-command-menu", bindings));
		};
		void loadShortcutBindings().then(apply);
		return window.vetta.config.onShortcutsChanged((event) => apply(event.bindings ?? {}));
	}, []);

	const label = t("commandMenu.trigger");
	const formattedShortcut = shortcut ? formatShortcut(shortcut) : "";
	const base = formattedShortcut ? `${label} (${formattedShortcut})` : label;
	const hint = indicator ? `${base} · ${t(`commandMenu.sessionStatus.${indicator.status}`)}` : base;

	if (variant === "icon") {
		return (
			<Button
				className="no-drag"
				aria-label={hint}
				size="icon-sm"
				title={hint}
				type="button"
				variant="ghost"
				onClick={() => setOpen(true)}
			>
				<span aria-hidden="true" className="relative flex size-3.5 items-center justify-center">
					<span className="icon-[solar--command-linear] size-3.5" />
					{indicator ? (
						<span
							data-trigger-indicator={indicator.status}
							className={cn(
								"absolute -right-2 -top-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-[3px] text-[9px] font-semibold leading-none tabular-nums",
								TRIGGER_INDICATOR_TONE[indicator.status],
							)}
						>
							{formatTriggerIndicatorCount(indicator.count)}
						</span>
					) : null}
				</span>
			</Button>
		);
	}

	return (
		<button
			type="button"
			aria-label={hint}
			title={hint}
			data-sidebar-search-trigger=""
			onClick={() => setOpen(true)}
			className="no-drag flex h-7 w-full items-center gap-1.5 rounded-md border border-border/60 bg-background/60 px-2 text-[12px] text-muted-foreground transition-colors hover:border-border hover:bg-background/90 hover:text-foreground"
		>
			<span aria-hidden="true" className="icon-[solar--magnifer-linear] size-3.5 shrink-0 opacity-75" />
			<span className="min-w-0 flex-1 truncate text-left">{t("commandMenu.searchTrigger")}</span>
			{indicator ? (
				<span
					data-trigger-indicator={indicator.status}
					className={cn(
						"flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums",
						TRIGGER_INDICATOR_TONE[indicator.status],
					)}
				>
					{formatTriggerIndicatorCount(indicator.count)}
				</span>
			) : formattedShortcut ? (
				<kbd className="shrink-0 font-sans text-[10px] leading-none text-muted-foreground/70">
					{formattedShortcut}
				</kbd>
			) : null}
		</button>
	);
}
