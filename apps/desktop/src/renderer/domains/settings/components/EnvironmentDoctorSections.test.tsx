// @vitest-environment jsdom
/**
 * 设置 → 应用环境 → 外部智能体 CLI 与环境诊断用户流程测试。
 */
import type {
	EnvironmentDoctorReport,
	EnvironmentDoctorScanOptions,
	ExternalCliId,
	ExternalCliUpdateResult,
} from "@preload/api-types/environment-doctor";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, params?: Record<string, unknown>) => {
			if (!params) return key;
			return `${key}:${JSON.stringify(params)}`;
		},
	}),
}));
const platform = vi.hoisted(() => ({ isMac: true, isWindows: false }));
vi.mock("@shared/lib/platform", () => platform);
vi.mock("./recordSettingsUsage", () => ({ recordSettingsUsage: () => undefined }));

const { EnvironmentSettings } = await import("./EnvironmentSettings");

const GIB = 1024 ** 3;

function createReport(options: {
	readonly claudeVersion: string;
	readonly updatesChecked: boolean;
	readonly diskFreeBytes?: number;
	readonly diskStatus?: "pass" | "warn" | "fail";
}): EnvironmentDoctorReport {
	const claudeLatest = options.updatesChecked ? "1.0.30" : null;
	const codexLatest = options.updatesChecked ? "0.128.0" : null;
	return {
		checkedAt: 1_700_000_000_000,
		updatesChecked: options.updatesChecked,
		agents: [
			{
				id: "claude-code",
				label: "Claude Code",
				executable: "claude",
				installed: true,
				binaryPath: "/usr/local/bin/claude",
				installedVersion: options.claudeVersion,
				latestVersion: claudeLatest,
				updateAvailable:
					options.updatesChecked && options.claudeVersion !== "1.0.30",
				authStatus: "signed-in",
				signInCommand: "claude auth login",
				installGuide: {
					kind: "command",
					command: "curl -fsSL https://claude.ai/install.sh | bash",
				},
				updatePlan: {
					kind: "self-update",
					args: ["update"],
					commandDisplay: "claude update",
				},
			},
			{
				id: "codex",
				label: "codex",
				executable: "codex",
				installed: true,
				binaryPath: "/usr/local/bin/codex",
				installedVersion: "0.128.0",
				latestVersion: codexLatest,
				updateAvailable: false,
				authStatus: "signed-out",
				signInCommand: "codex login",
				installGuide: {
					kind: "command",
					command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
				},
				updatePlan: {
					kind: "self-update",
					args: ["update"],
					commandDisplay: "codex update",
				},
			},
			{
				id: "omp",
				label: "OMP",
				executable: "omp",
				installed: false,
				binaryPath: null,
				installedVersion: null,
				latestVersion: null,
				updateAvailable: false,
				authStatus: "unknown",
				signInCommand: "omp",
				installGuide: {
					kind: "command",
					command: "npm install -g @oh-my-pi/pi-coding-agent",
				},
				updatePlan: null,
			},
		],
		checks: [
			{
				id: "git-identity",
				status: "pass",
				facts: {
					kind: "git-identity",
					gitInstalled: true,
					userName: "Ada",
					userEmail: "ada@example.com",
				},
				remediationCommand: null,
				remediationUrl: null,
			},
			{
				id: "github-cli",
				status: "warn",
				facts: {
					kind: "github-cli",
					installed: true,
					version: "2.65.0",
					authenticated: false,
				},
				remediationCommand: "gh auth login",
				remediationUrl: null,
			},
			{
				id: "disk-space",
				status: options.diskStatus ?? "pass",
				facts: {
					kind: "disk-space",
					freeBytes: options.diskFreeBytes ?? 48 * GIB,
					targetPath: "/Users/ada",
				},
				remediationCommand: null,
				remediationUrl: null,
			},
		],
	};
}

function setupEnvironmentHost(handlers: {
	readonly scan: (options?: EnvironmentDoctorScanOptions) => Promise<EnvironmentDoctorReport>;
	readonly updateCli: (agentId: ExternalCliId) => Promise<ExternalCliUpdateResult>;
	readonly onOpenExternal?: (url: string) => void;
}) {
	const runtime = {
		ready: true,
		supported: true,
		recommendedVersion: "1",
		managedVersion: "1",
		activeSource: "managed",
	};
	const status = {
		node: { ...runtime, type: "node" },
		python: { ...runtime, type: "python" },
		git: { available: true, source: "system", version: "2.44.0", install: { kind: "manual" } },
		mirrors: { npmRegistry: "https://registry.npmjs.org", pipIndexUrl: "https://pypi.org/simple" },
	};
	(window as unknown as { vetta: unknown }).vetta = {
		runtimes: {
			getStatus: async () => status,
			reinstall: async () => undefined,
			redetect: async () => status,
			installGit: async () => status.git,
			listShellCandidates: async () => [{ path: "/bin/zsh", name: "zsh", kind: "posix" }],
			getShellPath: async () => null,
			probeShellVersions: async (paths: string[]) =>
				paths.map((path) => ({ path, name: "zsh", kind: "posix", version: "5.9" })),
			setShellPath: async () => undefined,
		},
		environmentDoctor: {
			scan: handlers.scan,
			updateCli: handlers.updateCli,
		},
		shell: {
			openExternal: async (url: string) => {
				handlers.onOpenExternal?.(url);
			},
		},
	};
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("EnvironmentSettings · 外部智能体 CLI 与环境诊断", () => {
	it("checks for CLI updates on demand, runs one-click self-update, and copies sign-in / install commands", async () => {
		const user = userEvent.setup();
		const copiedTexts: string[] = [];
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text: string) => {
			copiedTexts.push(text);
		});

		let claudeVersion = "1.0.20";
		const scanCalls: boolean[] = [];

		setupEnvironmentHost({
			scan: async (options) => {
				const checkUpdates = options?.checkUpdates === true;
				scanCalls.push(checkUpdates);
				return createReport({
					claudeVersion,
					updatesChecked: checkUpdates || scanCalls.includes(true),
				});
			},
			updateCli: async (agentId) => {
				claudeVersion = "1.0.30";
				return {
					agentId,
					ok: true,
					previousVersion: "1.0.20",
					currentVersion: "1.0.30",
					output: "Updated to 1.0.30",
				};
			},
		});

		render(<EnvironmentSettings />);

		// Initial mount scans locally without hitting remote release registries.
		expect(await screen.findByText("Claude Code")).toBeTruthy();
		expect(screen.getByText("v1.0.20")).toBeTruthy();
		expect(screen.getByText("environmentExternalClis.signedIn")).toBeTruthy();
		expect(screen.getByText("environmentExternalClis.signedOut")).toBeTruthy();
		expect(scanCalls).toEqual([false]);

		// User triggers remote update check and sees the new version badge.
		await user.click(
			screen.getByRole("button", { name: "environmentExternalClis.checkUpdates" }),
		);
		expect(
			await screen.findByText(
				'environmentExternalClis.updateAvailable:{"version":"1.0.30"}',
			),
		).toBeTruthy();
		expect(screen.getByText("environmentExternalClis.upToDate")).toBeTruthy();

		// User clicks one-click Update on Claude Code; version advances to v1.0.30.
		await user.click(screen.getByRole("button", { name: "environmentExternalClis.update" }));
		expect(await screen.findByText("v1.0.30")).toBeTruthy();
		expect(
			screen.getByRole("status").textContent,
		).toContain('environmentExternalClis.updatedSuccess:{"label":"Claude Code","version":"1.0.30"}');

		// User copies sign-in command for signed-out codex.
		await user.click(
			screen.getByRole("button", { name: "environmentExternalClis.copySignIn" }),
		);
		expect(copiedTexts).toEqual(["codex login"]);

		// User expands uninstalled CLIs and copies OMP install command.
		await user.click(
			screen.getByRole("button", {
				name: 'environmentExternalClis.showNotInstalled:{"count":1}',
			}),
		);
		expect(await screen.findByText("OMP")).toBeTruthy();
		await user.click(
			screen.getByRole("button", { name: "environmentExternalClis.copyInstall" }),
		);
		expect(copiedTexts).toEqual([
			"codex login",
			"npm install -g @oh-my-pi/pi-coding-agent",
		]);
	});

	it("surfaces busy-session protection and copies Environment Doctor remediation commands", async () => {
		const user = userEvent.setup();
		const copiedTexts: string[] = [];
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text: string) => {
			copiedTexts.push(text);
		});

		setupEnvironmentHost({
			scan: async () =>
				createReport({
					claudeVersion: "1.0.20",
					updatesChecked: true,
					diskFreeBytes: 0.5 * GIB,
					diskStatus: "fail",
				}),
			updateCli: async (agentId) => ({
				agentId,
				ok: false,
				previousVersion: "1.0.20",
				currentVersion: "1.0.20",
				output: "",
				errorCode: "agent-busy",
			}),
		});

		render(<EnvironmentSettings />);

		expect(
			await screen.findByText(
				'environmentExternalClis.updateAvailable:{"version":"1.0.30"}',
			),
		).toBeTruthy();

		// Critical disk check and gh auth remediation are displayed.
		expect(
			screen.getByText('environmentDoctor.diskSpaceFail:{"free":"0.5 GB"}'),
		).toBeTruthy();
		expect(screen.getByText("gh auth login")).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "environmentDoctor.copyFix" }));
		expect(copiedTexts).toEqual(["gh auth login"]);

		// Attempting to update an active CLI shows a recoverable busy alert instead of corrupting the binary.
		await user.click(screen.getByRole("button", { name: "environmentExternalClis.update" }));
		await waitFor(() => {
			expect(screen.getByRole("alert").textContent).toContain(
				'environmentExternalClis.errorBusy:{"label":"Claude Code"}',
			);
		});
		expect(screen.getByText("v1.0.20")).toBeTruthy();
	});
});
