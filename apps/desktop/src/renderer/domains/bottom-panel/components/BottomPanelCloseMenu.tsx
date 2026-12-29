import { Button } from "@shared/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@shared/components/ui/dropdown-menu";
import { cn } from "@shared/lib/utils";
import type { ContextMenuNode } from "@vetta-org/theme-ui/shared";
import type { JSX } from "react";

export interface BottomPanelCloseMenuProps {
	readonly items: readonly ContextMenuNode[];
	readonly label: string;
}

/** 分屏头部的批量关闭菜单，让多标签或多分屏下可以一键清理。 */
export function BottomPanelCloseMenu({ items, label }: BottomPanelCloseMenuProps): JSX.Element | null {
	if (items.length === 0) return null;

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="icon-xs" aria-label={label} title={label}>
					<span aria-hidden className="icon-[solar--menu-dots-linear] h-3.5 w-3.5" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-max min-w-[168px]">
				{items.map((node) => {
					if (node.kind === "separator") {
						return <DropdownMenuSeparator key={node.id} />;
					}
					if (node.kind !== "item") return null;
					return (
						<DropdownMenuItem
							key={node.id}
							disabled={node.disabled}
							title={node.title}
							onSelect={node.onSelect}
							className={node.danger ? "text-destructive" : undefined}
						>
							{node.iconClassName ? (
								<span aria-hidden className={cn(node.iconClassName, "h-3.5 w-3.5 shrink-0")} />
							) : null}
							<span className="min-w-0 flex-1 truncate">{node.label}</span>
						</DropdownMenuItem>
					);
				})}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
