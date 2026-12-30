import { describe, expect, it } from "vitest";
import { createExternalAppsService, type ExternalAppLaunchPlan } from "./external-apps-service.js";

describe("createExternalAppsService", () => {
	it("macOS: prefers bundled editor CLIs when present and launches .app bundles via /usr/bin/open -a", async () => {
		const existingPaths = new Set([
			"/Applications/Cursor.app",
			"/Applications/Ghostty.app",
			"/System/Applications/Utilities/Terminal.app",
		]);
		const executablePaths = new Set(["/Applications/Cursor.app/Contents/Resources/app/bin/cursor"]);
		const launched: ExternalAppLaunchPlan[] = [];

		const service = createExternalAppsService({
			platform: "darwin",
			homedir: () => "/Users/dev",
			resolvePathEnv: async () => "/usr/local/bin:/usr/bin",
			pathExists: async (candidate) => existingPaths.has(candidate),
			canExecute: async (candidate) => executablePaths.has(candidate),
			isDirectory: async (candidate) => candidate === "/Users/dev/project",
			launchPlan: async (plan) => {
				launched.push(plan);
			},
		});

		const apps = await service.list();
		expect(apps).toEqual([
			{ id: "cursor", label: "Cursor", kind: "editor" },
			{ id: "ghostty", label: "Ghostty", kind: "terminal" },
			{ id: "macos-terminal", label: "Terminal", kind: "terminal" },
		]);

		expect(await service.open({ appId: "cursor", targetPath: "/Users/dev/project" })).toEqual({ ok: true });
		expect(await service.open({ appId: "ghostty", targetPath: "/Users/dev/project" })).toEqual({ ok: true });

		expect(launched).toEqual([
			{
				command: "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
				args: ["--new-window", "/Users/dev/project"],
			},
			{
				command: "/usr/bin/open",
				args: ["-a", "/Applications/Ghostty.app", "/Users/dev/project"],
			},
		]);
	});

	it("Windows: resolves GUI installers and Windows Terminal working-directory flags, and enables shell for .cmd shims", async () => {
		const executables = new Set([
			"C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
			"C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
			"C:\\Tools\\bin\\zed.cmd",
		]);
		const launched: ExternalAppLaunchPlan[] = [];

		const service = createExternalAppsService({
			platform: "win32",
			env: {
				LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local",
				ProgramFiles: "C:\\Program Files",
			},
			homedir: () => "C:\\Users\\dev",
			resolvePathEnv: async () => "C:\\Tools\\bin",
			canExecute: async (candidate) => executables.has(candidate),
			pathExists: async () => false,
			isDirectory: async (candidate) => candidate === "C:\\work\\repo",
			launchPlan: async (plan) => {
				launched.push(plan);
			},
		});

		const apps = await service.list();
		expect(apps.map((item) => item.id)).toEqual(["vscode", "zed", "windows-terminal"]);

		await service.open({ appId: "vscode", targetPath: "C:\\work\\repo" });
		await service.open({ appId: "windows-terminal", targetPath: "C:\\work\\repo" });
		await service.open({ appId: "zed", targetPath: "C:\\work\\repo" });

		expect(launched).toEqual([
			{
				command: "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe",
				args: ["C:\\work\\repo"],
			},
			{
				command: "C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe",
				args: ["-d", "C:\\work\\repo"],
			},
			{
				command: "C:\\Tools\\bin\\zed.cmd",
				args: ["C:\\work\\repo"],
				useWindowsShell: true,
			},
		]);
	});

	it("Linux: detects CLI editors and terminals on PATH and rejects SSH or nonexistent directories", async () => {
		const executables = new Set(["/usr/bin/zeditor", "/usr/bin/wezterm"]);
		const launched: ExternalAppLaunchPlan[] = [];

		const service = createExternalAppsService({
			platform: "linux",
			homedir: () => "/home/dev",
			resolvePathEnv: async () => "/usr/bin",
			canExecute: async (candidate) => executables.has(candidate),
			pathExists: async () => false,
			isDirectory: async (candidate) => candidate === "/home/dev/repo",
			launchPlan: async (plan) => {
				launched.push(plan);
			},
		});

		const apps = await service.list();
		expect(apps).toEqual([
			{ id: "zed", label: "Zed", kind: "editor" },
			{ id: "wezterm", label: "WezTerm", kind: "terminal" },
		]);

		const sshAttempt = await service.open({
			appId: "zed",
			targetPath: "ssh://prod-host/srv/app",
		});
		expect(sshAttempt.ok).toBe(false);

		const missingAttempt = await service.open({
			appId: "zed",
			targetPath: "/home/dev/missing",
		});
		expect(missingAttempt.ok).toBe(false);
		expect(launched).toEqual([]);

		expect(await service.open({ appId: "wezterm", targetPath: "/home/dev/repo" })).toEqual({
			ok: true,
		});
		expect(launched).toEqual([
			{
				command: "/usr/bin/wezterm",
				args: ["start", "--cwd", "/home/dev/repo"],
			},
		]);
	});
});
