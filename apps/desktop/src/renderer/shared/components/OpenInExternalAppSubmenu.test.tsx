// @vitest-environment jsdom
import type {
	DetectedExternalApp,
	OpenExternalAppRequest,
	OpenExternalAppResult,
} from "@preload/api-types/external-apps";
import { resetExternalAppsClientCacheForTests } from "@shared/hooks/useExternalApps";
import { toastsAtom } from "@shared/store/toast-atoms";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface MockMenuItemProps extends Omit<ComponentProps<"button">, "onSelect"> {
	onSelect?: (event: Event) => void;
}

const mockDropdown = vi.hoisted(() => () => ({
	cn: (...classes: unknown[]) => classes.filter(Boolean).join(" "),
	DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	DropdownMenuContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
	DropdownMenuItem: ({ children, onSelect, disabled, ...props }: MockMenuItemProps) => (
		<button
			type="button"
			role="menuitem"
			disabled={disabled}
			onClick={() => onSelect?.({} as Event)}
			{...props}
		>
			{children}
		</button>
	),
	DropdownMenuSeparator: () => <hr />,
	DropdownMenuSub: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	DropdownMenuSubTrigger: ({ children }: { children: ReactNode }) => (
		<button type="button" role="menuitem">
			{children}
		</button>
	),
	DropdownMenuSubContent: ({ children }: { children: ReactNode }) => (
		<div role="menu">{children}</div>
	),
}));
vi.mock("@vetta-org/ui", mockDropdown);
vi.mock("@vetta-org/ui/dropdown-menu", mockDropdown);

const { OpenInExternalAppSubmenu } = await import("./OpenInExternalAppSubmenu");

beforeEach(() => {
	resetExternalAppsClientCacheForTests();
	getDefaultStore().set(toastsAtom, []);
});

afterEach(() => {
	cleanup();
	resetExternalAppsClientCacheForTests();
	getDefaultStore().set(toastsAtom, []);
});

function setupHost(options: {
	readonly apps: readonly DetectedExternalApp[];
	readonly onOpen: (request: OpenExternalAppRequest) => Promise<OpenExternalAppResult>;
}) {
	(window as unknown as { vetta: unknown }).vetta = {
		externalApps: {
			list: async () => options.apps,
			open: options.onOpen,
		},
	};
}

describe("OpenInExternalAppSubmenu", () => {
	it("lists detected editors and terminals for a local worktree/project and launches the chosen app", async () => {
		const opened: OpenExternalAppRequest[] = [];
		setupHost({
			apps: [
				{ id: "cursor", label: "Cursor", kind: "editor" },
				{ id: "zed", label: "Zed", kind: "editor" },
				{ id: "ghostty", label: "Ghostty", kind: "terminal" },
			],
			onOpen: async (request) => {
				opened.push(request);
				return { ok: true };
			},
		});

		render(
			<OpenInExternalAppSubmenu
				targetPath="/Users/dev/repo/.vetta/worktrees/feat-ui"
				label="在外部应用中打开"
				openFailedTitle="无法打开外部应用"
			/>,
		);

		expect(await screen.findByRole("menuitem", { name: "在外部应用中打开" })).toBeTruthy();
		expect(screen.getByRole("menuitem", { name: "Zed" })).toBeTruthy();
		expect(screen.getByRole("menuitem", { name: "Ghostty" })).toBeTruthy();

		fireEvent.click(screen.getByRole("menuitem", { name: "Cursor" }));
		await waitFor(() => {
			expect(opened).toEqual([
				{
					appId: "cursor",
					targetPath: "/Users/dev/repo/.vetta/worktrees/feat-ui",
				},
			]);
		});
	});

	it("omits the external-app submenu for SSH remote projects and surfaces a toast when launch fails", async () => {
		setupHost({
			apps: [{ id: "vscode", label: "VS Code", kind: "editor" }],
			onOpen: async () => ({ ok: false, error: "Code binary missing" }),
		});

		const { rerender } = render(
			<OpenInExternalAppSubmenu
				targetPath="ssh://prod/srv/repo"
				label="在外部应用中打开"
				openFailedTitle="无法打开外部应用"
			/>,
		);
		await waitFor(() => {
			expect(screen.queryByRole("menuitem", { name: "在外部应用中打开" })).toBeNull();
		});

		rerender(
			<OpenInExternalAppSubmenu
				targetPath="/Users/dev/repo"
				label="在外部应用中打开"
				openFailedTitle="无法打开外部应用"
			/>,
		);
		fireEvent.click(await screen.findByRole("menuitem", { name: "VS Code" }));

		await waitFor(() => {
			expect(getDefaultStore().get(toastsAtom)).toContainEqual(
				expect.objectContaining({
					variant: "error",
					title: "无法打开外部应用",
					message: "Code binary missing",
				}),
			);
		});
	});
});
