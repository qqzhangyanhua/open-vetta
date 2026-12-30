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
		let daemonRunning = true;
		let daemonShutdownCalls = 0;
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
					daemonStatus: async () => ({
						enabled: true,
						running: daemonRunning,
						pid: daemonRunning ? 9876 : null,
						liveSessions: daemonRunning ? 2 : 0,
						totalSessions: daemonRunning ? 2 : 0,
					}),
					shutdownDaemon: async () => {
						daemonShutdownCalls += 1;
						daemonRunning = false;
						return true;
					},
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

		// Daemon status row allows stopping persistent background terminals
		const stopDaemonBtn = screen.getByRole("button", { name: "terminalAppearance.daemonStopAction" });
		await user.click(stopDaemonBtn);
		await waitFor(() => {
			expect(screen.queryByRole("button", { name: "terminalAppearance.daemonStopAction" })).toBeNull();
		});
		expect(daemonShutdownCalls).toBe(1);
	});
});
