// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@vetta-org/ui", () => ({
	Button: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
		<button type="button" onClick={onClick}>
			{children}
		</button>
	),
	Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
	DialogContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
	DialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
	DialogFooter: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
	DialogHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
	DialogTitle: ({ children }: { children?: ReactNode }) => <h1>{children}</h1>,
}));

import { GrokSubscriptionDialog } from "./GrokSubscriptionDialog";

afterEach(() => {
	cleanup();
});

describe("GrokSubscriptionDialog", () => {
	it("shows the SuperGrok device code and copies it", async () => {
		const requested: string[] = [];
		render(
			<GrokSubscriptionDialog
				state={{ open: true, userCode: "ABCD-1234", url: "https://accounts.x.ai/oauth2/device", error: null }}
				onCancel={() => {}}
				onOpenPage={() => requested.push("open page")}
				onCopyCode={() => requested.push("copy code")}
			/>,
		);
		expect(screen.getByText("ABCD-1234")).toBeTruthy();
		await userEvent.click(screen.getByRole("button", { name: "grokSubscriptionCopyCode" }));
		expect(requested).toEqual(["copy code"]);
		await userEvent.click(screen.getByRole("button", { name: "grokSubscriptionOpenPage" }));
		expect(requested).toEqual(["copy code", "open page"]);
	});

	it("cancels while waiting for the device code", async () => {
		const requested: string[] = [];
		function Parent() {
			const [open, setOpen] = useState(true);
			return (
				<GrokSubscriptionDialog
					state={{ open, userCode: "", url: "", error: null }}
					onCancel={() => {
						requested.push("cancel");
						setOpen(false);
					}}
					onOpenPage={() => requested.push("open page")}
					onCopyCode={() => requested.push("copy code")}
				/>
			);
		}
		render(<Parent />);
		expect(screen.getByText("grokSubscriptionDialogTitle")).toBeTruthy();
		await userEvent.click(screen.getByRole("button", { name: "grokSubscriptionCancel" }));
		expect(requested).toEqual(["cancel"]);
		expect(screen.queryByText("grokSubscriptionDialogTitle")).toBeNull();
	});
});
