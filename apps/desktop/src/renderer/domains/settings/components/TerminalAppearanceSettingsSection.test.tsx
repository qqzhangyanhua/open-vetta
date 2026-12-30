// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	DetectedExternalTerminalConfig,
	ExternalTerminalConfigKind,
	TerminalAppearanceSettings,
} from "@/shared/terminal-appearance";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

import { TerminalAppearanceSettingsSection } from "./TerminalAppearanceSettingsSection";

afterEach(() => {
	cleanup();
});

describe("TerminalAppearanceSettingsSection", () => {
	it("imports detected Ghostty appearance, renders color swatches, and resets back to default", async () => {
		const user = userEvent.setup();
		let persisted: TerminalAppearanceSettings = {};
		const detected: DetectedExternalTerminalConfig[] = [
			{ kind: "ghostty", label: "Ghostty", configPath: "/home/u/.config/ghostty/config" },
		];

		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				terminal: {
					getAppearance: async () => persisted,
					setAppearance: async (next: TerminalAppearanceSettings) => {
						persisted = next;
						return persisted;
					},
					detectExternalConfigs: async () => detected,
					importExternalConfig: async (kind: ExternalTerminalConfigKind, configPath: string) => {
						persisted = {
							fontFamily: "JetBrains Mono",
							fontSize: 14,
							palette: { background: "#1a1b26", foreground: "#c0caf5", red: "#f7768e" },
							importedFrom: { kind, label: "Ghostty", configPath, importedAt: 1 },
						};
						return {
							ok: true as const,
							settings: persisted,
							appliedFields: ["fontFamily", "fontSize", "palette"],
							configPath,
						};
					},
					chooseAndImportExternalConfig: async () => ({ ok: false as const, canceled: true }),
				},
			},
		});

		render(<TerminalAppearanceSettingsSection />);

		const importBtn = await screen.findByRole("button", { name: "terminalAppearance.importAction" });
		await user.click(importBtn);

		await waitFor(() => {
			expect(screen.getByTestId("terminal-palette-swatches").children).toHaveLength(3);
		});
		expect((screen.getByLabelText("terminalAppearance.fontFamily") as HTMLInputElement).value).toBe("JetBrains Mono");
		expect((screen.getByLabelText("terminalAppearance.fontSize") as HTMLInputElement).value).toBe("14");

		await user.click(screen.getByRole("button", { name: "terminalAppearance.reset" }));
		await waitFor(() => {
			expect(screen.queryByTestId("terminal-palette-swatches")).toBeNull();
		});
		expect(persisted).toEqual({});
	});
});
