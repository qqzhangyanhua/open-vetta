// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	DiscoveredProjectScript,
	TerminalQuickCommand,
	TerminalQuickCommandInput,
} from "@/shared/terminal-quick-commands";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@shared/components/ui/popover", () => ({
	Popover: ({ open, onOpenChange, children }: { open: boolean; onOpenChange: (next: boolean) => void; children: ReactNode }) => (
		<div data-popover-open={String(open)} onClick={(e) => {
			if ((e.target as HTMLElement).closest("[data-popover-trigger]")) onOpenChange(!open);
		}}>
			{children}
		</div>
	),
	PopoverTrigger: ({ children }: { children: ReactNode }) => <span data-popover-trigger>{children}</span>,
	PopoverContent: ({ children }: { children: ReactNode }) => <div data-popover-content>{children}</div>,
}));

import { TerminalQuickCommandsPopover } from "./TerminalQuickCommandsPopover";

afterEach(() => {
	cleanup();
});

describe("TerminalQuickCommandsPopover", () => {
	it("lets the user run discovered scripts, create a prefill-only quick command, send it, and delete it", async () => {
		const user = userEvent.setup();
		let stored: TerminalQuickCommand[] = [];
		let nextId = 1;
		const discovered: DiscoveredProjectScript[] = [
			{ id: "pkg:test", label: "test", command: "bun run test", source: "package.json" },
		];

		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				terminal: {
					listQuickCommands: async () => ({ commands: [...stored], discovered }),
					saveQuickCommand: async (input: TerminalQuickCommandInput) => {
						const record: TerminalQuickCommand = {
							id: input.id ?? `qc-${nextId++}`,
							label: input.label,
							command: input.command,
							scope: input.scope,
							projectCwd: input.projectCwd,
							appendEnter: input.appendEnter !== false,
							createdAt: 1,
							updatedAt: 2,
						};
						stored = [...stored.filter((item) => item.id !== record.id), record];
						return record;
					},
					deleteQuickCommand: async (id: string) => {
						stored = stored.filter((item) => item.id !== id);
						return true;
					},
				},
			},
		});

		const sentPayloads: string[] = [];
		let focusCount = 0;

		render(
			<TerminalQuickCommandsPopover
				cwd="/work/repo"
				onSend={(payload) => sentPayloads.push(payload)}
				onAfterSend={() => {
					focusCount += 1;
				}}
			/>,
		);

		// Open popover and run auto-discovered project script
		await user.click(screen.getByRole("button", { name: "bottomPanel.terminal.quickCommands.trigger" }));
		const scriptButton = await screen.findByText("bun run test");
		await user.click(scriptButton);

		expect(sentPayloads).toEqual(["bun run test\r"]);
		expect(focusCount).toBe(1);

		// Re-open, create a prefill-only quick command (appendEnter = false), and execute it
		await user.click(screen.getByRole("button", { name: "bottomPanel.terminal.quickCommands.trigger" }));
		await user.click(screen.getByRole("button", { name: "bottomPanel.terminal.quickCommands.add" }));

		await user.type(screen.getByPlaceholderText("bottomPanel.terminal.quickCommands.labelPlaceholder"), "Review prompt");
		await user.type(screen.getByPlaceholderText("bottomPanel.terminal.quickCommands.commandPlaceholder"), "/review ");
		const enterToggle = screen.getByRole("checkbox");
		await user.click(enterToggle);
		await user.click(screen.getByRole("button", { name: "bottomPanel.terminal.quickCommands.save" }));

		const savedButton = await screen.findByText("Review prompt");
		await user.click(savedButton);

		expect(sentPayloads).toEqual(["bun run test\r", "/review"]);
		expect(focusCount).toBe(2);

		// Re-open and delete the saved quick command
		await user.click(screen.getByRole("button", { name: "bottomPanel.terminal.quickCommands.trigger" }));
		const deleteBtn = await screen.findByRole("button", { name: "bottomPanel.terminal.quickCommands.deleteAction" });
		await user.click(deleteBtn);

		await waitFor(() => {
			expect(screen.queryByText("Review prompt")).toBeNull();
		});
		expect(stored).toEqual([]);
	});
});
