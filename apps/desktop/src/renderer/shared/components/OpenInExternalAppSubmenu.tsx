import { externalAppIconClass, useExternalApps } from "@shared/hooks/useExternalApps";
import { isSshProjectUri } from "@vetta/ssh-transport/project-uri";
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from "@vetta-org/ui";
import type { JSX } from "react";

export function OpenInExternalAppSubmenu({
	targetPath,
	label,
	openFailedTitle,
}: {
	readonly targetPath: string;
	readonly label: string;
	readonly openFailedTitle: string;
}): JSX.Element | null {
	const { apps, openInApp } = useExternalApps();
	if (!targetPath || isSshProjectUri(targetPath) || apps.length === 0) return null;

	const editors = apps.filter((app) => app.kind === "editor");
	const terminals = apps.filter((app) => app.kind === "terminal");

	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger className="gap-2.5">
				<span className="icon-[solar--code-square-linear] h-4 w-4 shrink-0" aria-hidden />
				<span className="text-[13px]">{label}</span>
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent className="max-h-[60vh] min-w-[180px] overflow-y-auto">
				{editors.map((app) => (
					<DropdownMenuItem
						key={app.id}
						className="gap-2.5"
						onSelect={() => void openInApp(app.id, targetPath, openFailedTitle)}
					>
						<span className={`${externalAppIconClass(app.kind)} h-4 w-4 shrink-0`} aria-hidden />
						<span className="text-[13px]">{app.label}</span>
					</DropdownMenuItem>
				))}
				{editors.length > 0 && terminals.length > 0 ? <DropdownMenuSeparator /> : null}
				{terminals.map((app) => (
					<DropdownMenuItem
						key={app.id}
						className="gap-2.5"
						onSelect={() => void openInApp(app.id, targetPath, openFailedTitle)}
					>
						<span className={`${externalAppIconClass(app.kind)} h-4 w-4 shrink-0`} aria-hidden />
						<span className="text-[13px]">{app.label}</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
