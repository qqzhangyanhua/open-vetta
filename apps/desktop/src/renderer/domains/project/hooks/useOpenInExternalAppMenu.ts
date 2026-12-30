import { externalAppIconClass, useExternalApps } from "@shared/hooks/useExternalApps";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import type { ContextMenuNode } from "@vetta-org/theme-ui/shared";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export function useOpenInExternalAppMenu(
	targetPath: string | undefined,
	onClose: () => void,
): ContextMenuNode | undefined {
	const { t } = useTranslation("project");
	const { apps, openInApp } = useExternalApps();

	return useMemo(() => {
		if (!targetPath || isSshProjectUri(targetPath) || apps.length === 0) {
			return undefined;
		}
		const errorTitle = t("contextMenu.openInExternalFailed");
		const editors = apps.filter((app) => app.kind === "editor");
		const terminals = apps.filter((app) => app.kind === "terminal");

		const items: ContextMenuNode[] = [
			...editors.map(
				(app): ContextMenuNode => ({
					kind: "item",
					id: `open-ext-${app.id}`,
					label: app.label,
					iconClassName: externalAppIconClass(app.kind),
					onSelect: () => {
						onClose();
						void openInApp(app.id, targetPath, errorTitle);
					},
				}),
			),
			...(editors.length > 0 && terminals.length > 0
				? [{ kind: "separator", id: "open-ext-divider" } as const]
				: []),
			...terminals.map(
				(app): ContextMenuNode => ({
					kind: "item",
					id: `open-ext-${app.id}`,
					label: app.label,
					iconClassName: externalAppIconClass(app.kind),
					onSelect: () => {
						onClose();
						void openInApp(app.id, targetPath, errorTitle);
					},
				}),
			),
		];

		return {
			kind: "submenu",
			id: "open-in-external",
			label: t("contextMenu.openInExternal"),
			iconClassName: "icon-[solar--code-square-linear]",
			items,
		};
	}, [apps, onClose, openInApp, t, targetPath]);
}
