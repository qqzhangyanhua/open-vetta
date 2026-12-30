import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createExternalInvocationService,
	type ExternalInvocationEntry,
	type ExternalInvocationProcess,
} from "../external-invocation/service.js";
import { compareCliSemver, findExternalCliCatalogEntry, parseCliSemver } from "./cli-catalog.js";
import { type CommandProbeResult, createEnvironmentDoctorService } from "./environment-doctor-service.js";

const GIB = 1024 ** 3;

function okProbe(stdout: string, stderr = ""): CommandProbeResult {
	return { exitCode: 0, stdout, stderr, timedOut: false };
}

function failedProbe(stderr = "", exitCode: number | null = 1): CommandProbeResult {
	return { exitCode, stdout: "", stderr, timedOut: false };
}

describe("cli-catalog version parsing and update plan routing", () => {
	it("parses SemVer from noisy ANSI CLI banners and normalizes calendar Cursor builds", () => {
		expect(parseCliSemver("\u001B[32mClaude Code\u001B[0m v1.0.24 (darwin-arm64)\n")).toBe("1.0.24");
		expect(parseCliSemver("codex-cli 0.128.0-beta.2")).toBe("0.128.0-beta.2");

		const cursor = findExternalCliCatalogEntry("cursor-agent");
		expect(cursor?.parseVersion?.("cursor-agent 2026.03.18-9f8e7d6")).toBe("2026.03.18");
		expect(cursor?.parseVersion?.("cursor-agent 1.4.2-rc.1")).toBe("1.4.2-rc.1");
	});

	it("orders stable and prerelease CLI versions according to SemVer", () => {
		expect(compareCliSemver("1.0.25", "1.0.24")).toBe(1);
		expect(compareCliSemver("1.0.24", "1.0.24")).toBe(0);
		expect(compareCliSemver("1.2.0-beta.2", "1.2.0-beta.10")).toBe(-1);
		expect(compareCliSemver("1.2.0", "1.2.0-rc.1")).toBe(1);
	});

	it("routes update plans across Homebrew, WinGet, npm, app bundles, and native self-updaters", () => {
		const claude = findExternalCliCatalogEntry("claude-code");
		expect(claude?.updatePlan("1.0.20", "/opt/homebrew/Caskroom/claude-code/1.0.20/claude", "darwin")).toEqual({
			kind: "manual-command",
			command: "brew upgrade --cask claude-code",
		});
		expect(
			claude?.updatePlan(
				"1.0.20",
				"C:\\Users\\dev\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_1.0.20\\claude.exe",
				"win32",
			),
		).toEqual({
			kind: "manual-command",
			command: "winget upgrade Anthropic.ClaudeCode",
		});
		expect(claude?.updatePlan("1.0.20", "/Users/dev/.local/bin/claude", "darwin")).toEqual({
			kind: "self-update",
			args: ["update"],
			commandDisplay: "claude update",
		});

		const codex = findExternalCliCatalogEntry("codex");
		expect(codex?.updatePlan("0.120.0", "/usr/local/lib/node_modules/@openai/codex/bin/codex.js", "darwin")).toEqual({
			kind: "manual-command",
			command: "npm install -g @openai/codex@latest",
		});
		expect(codex?.updatePlan("0.128.0", "/Users/dev/.cargo/bin/codex", "darwin")).toEqual({
			kind: "self-update",
			args: ["update"],
			commandDisplay: "codex update",
		});
		expect(codex?.updatePlan("0.128.0", "/Applications/Codex.app/Contents/Resources/codex", "darwin")).toEqual({
			kind: "url",
			url: "https://chatgpt.com/codex",
		});

		const pi = findExternalCliCatalogEntry("pi");
		expect(pi?.updatePlan("0.5.0", "/usr/local/bin/pi", "darwin")).toEqual({
			kind: "manual-command",
			command: "npm install -g @mariozechner/pi-coding-agent@latest",
		});
	});
});

describe("createEnvironmentDoctorService", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) rmSync(dir, { recursive: true, force: true });
		}
	});

	it("scans local CLIs and doctor checks without network traffic until checkUpdates is requested", async () => {
		const binaries = new Set([
			"/usr/local/bin/claude",
			"/usr/local/bin/codex",
			"/usr/local/bin/pi",
			"/usr/local/bin/git",
			"/usr/local/bin/gh",
		]);
		const fetchedUrls: string[] = [];
		let detectorInvalidations = 0;

		const service = createEnvironmentDoctorService({
			platform: "darwin",
			arch: "arm64",
			homedir: () => "/Users/dev",
			now: () => 1_700_000_000_000,
			resolvePathEnv: async () => "/usr/local/bin:/usr/bin",
			canExecute: async (candidate) => binaries.has(candidate),
			resolveRealPath: async (candidate) => candidate,
			readFreeDiskBytes: async () => 3.2 * GIB,
			onCliChanged: () => {
				detectorInvalidations += 1;
			},
			fetchJson: async (url) => {
				fetchedUrls.push(url);
				if (url.includes("@anthropic-ai%2fclaude-code")) return { version: "1.0.30" };
				if (url.includes("api.github.com/repos/openai/codex")) {
					return { tag_name: "rust-v0.128.0" };
				}
				if (url.includes("@mariozechner%2fpi-coding-agent")) return { version: "0.9.0" };
				throw new Error(`unexpected url: ${url}`);
			},
			runCommand: async (file, args) => {
				const cmd = `${file} ${args.join(" ")}`;
				switch (cmd) {
					case "/usr/local/bin/claude --version":
						return okProbe("1.0.20 (Claude Code)");
					case "/usr/local/bin/claude auth status":
						return okProbe("Logged in");
					case "/usr/local/bin/codex --version":
						return okProbe("codex 0.128.0");
					case "/usr/local/bin/codex login status":
						return failedProbe("Not logged in", 1);
					case "/usr/local/bin/pi --version":
						return okProbe("0.8.1");
					case "/usr/local/bin/git config --get user.name":
						return okProbe("Ada Lovelace\n");
					case "/usr/local/bin/git config --get user.email":
						return failedProbe("", 1);
					case "/usr/local/bin/gh --version":
						return okProbe("gh version 2.65.0 (2026-01-10)\n");
					case "/usr/local/bin/gh auth status":
						return failedProbe("You are not logged into any GitHub hosts.", 1);
					default:
						return failedProbe(`unhandled command: ${cmd}`, 1);
				}
			},
			readRecentHangs: () => ({
				count: 1,
				worstDurationMs: 4_200,
				latestAt: 1_700_000_000_000,
				latestKind: "main-event-loop-stall",
			}),
		});

		const localReport = await service.scan({ checkUpdates: false });
		expect(fetchedUrls).toEqual([]);
		expect(localReport.updatesChecked).toBe(false);
		expect(detectorInvalidations).toBe(1);

		const claudeLocal = localReport.agents.find((item) => item.id === "claude-code");
		expect(claudeLocal).toMatchObject({
			installed: true,
			installedVersion: "1.0.20",
			latestVersion: null,
			updateAvailable: false,
			authStatus: "signed-in",
		});

		const codexLocal = localReport.agents.find((item) => item.id === "codex");
		expect(codexLocal).toMatchObject({
			installed: true,
			installedVersion: "0.128.0",
			authStatus: "signed-out",
			signInCommand: "codex login",
		});

		const ompLocal = localReport.agents.find((item) => item.id === "omp");
		expect(ompLocal).toMatchObject({
			installed: false,
			installGuide: {
				kind: "command",
				command: "npm install -g @oh-my-pi/pi-coding-agent",
			},
		});

		expect(localReport.checks).toEqual([
			{
				id: "git-identity",
				status: "warn",
				facts: {
					kind: "git-identity",
					gitInstalled: true,
					userName: "Ada Lovelace",
					userEmail: null,
				},
				remediationCommand: 'git config --global user.email "you@example.com"',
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
				status: "warn",
				facts: {
					kind: "disk-space",
					freeBytes: 3.2 * GIB,
					targetPath: "/Users/dev",
				},
				remediationCommand: null,
				remediationUrl: null,
			},
			{
				id: "recent-hangs",
				status: "warn",
				facts: {
					kind: "recent-hangs",
					count: 1,
					worstDurationMs: 4_200,
				},
				remediationCommand: null,
				remediationUrl: null,
			},
		]);

		const updateReport = await service.scan({ checkUpdates: true });
		expect(updateReport.updatesChecked).toBe(true);
		expect(fetchedUrls.length).toBe(3);

		expect(updateReport.agents.find((item) => item.id === "claude-code")).toMatchObject({
			installedVersion: "1.0.20",
			latestVersion: "1.0.30",
			updateAvailable: true,
		});
		expect(updateReport.agents.find((item) => item.id === "codex")).toMatchObject({
			installedVersion: "0.128.0",
			latestVersion: "0.128.0",
			updateAvailable: false,
		});
		expect(updateReport.agents.find((item) => item.id === "pi")).toMatchObject({
			installedVersion: "0.8.1",
			latestVersion: "0.9.0",
			updateAvailable: true,
			updatePlan: {
				kind: "manual-command",
				command: "npm install -g @mariozechner/pi-coding-agent@latest",
			},
		});
	});

	it("blocks CLI self-update while an external invocation of that CLI is active, then updates once idle", async () => {
		const workspaceDir = mkdtempSync(join(tmpdir(), "vetta-env-doctor-"));
		tempDirs.push(workspaceDir);

		const procState: {
			onExit: ((event: { exitCode: number | null }) => void) | null;
		} = { onExit: null };
		const entries: ExternalInvocationEntry[] = [];
		let idSeq = 0;

		const invocationService = createExternalInvocationService({
			processes: {
				async start(): Promise<ExternalInvocationProcess> {
					return {
						onData: () => () => undefined,
						onExit: (listener) => {
							procState.onExit = listener;
							return () => {
								procState.onExit = null;
							};
						},
						write: () => undefined,
						resize: () => undefined,
						kill: () => {
							procState.onExit?.({ exitCode: 130 });
						},
					};
				},
			},
			entries: {
				append: (entry) => {
					entries.push(entry);
				},
				list: () => entries,
				forget: () => undefined,
			},
			artifactDirectory: (sessionId) => join(workspaceDir, sessionId),
			clock: { now: () => 1_700_000_000_000 },
			ids: { next: () => `inv-${++idSeq}` },
		});

		let claudeVersion = "1.0.20";
		const executedCommands: string[] = [];
		let detectorInvalidations = 0;

		const doctorService = createEnvironmentDoctorService({
			platform: "darwin",
			resolvePathEnv: async () => "/usr/local/bin",
			canExecute: async (candidate) => candidate === "/usr/local/bin/claude",
			resolveRealPath: async (candidate) => candidate,
			isAgentRunning: (agentId) => invocationService.isAgentRunning(agentId),
			onCliChanged: () => {
				detectorInvalidations += 1;
			},
			runCommand: async (file, args) => {
				const cmd = `${file} ${args.join(" ")}`;
				executedCommands.push(cmd);
				if (cmd === "/usr/local/bin/claude --version") {
					return okProbe(`${claudeVersion} (Claude Code)`);
				}
				if (cmd === "/usr/local/bin/claude update") {
					claudeVersion = "1.0.30";
					return okProbe("Successfully updated Claude Code to 1.0.30");
				}
				return failedProbe(`unexpected: ${cmd}`);
			},
		});

		await invocationService.start({
			sessionId: "sess-1",
			cwd: workspaceDir,
			prompt: "review the diff",
			agentId: "claude-code",
		});
		expect(invocationService.isAgentRunning("claude-code")).toBe(true);
		expect(invocationService.isAgentRunning("codex")).toBe(false);

		const blocked = await doctorService.updateCli("claude-code");
		expect(blocked).toEqual({
			agentId: "claude-code",
			ok: false,
			previousVersion: null,
			currentVersion: null,
			output: "",
			errorCode: "agent-busy",
		});
		expect(executedCommands).toEqual([]);

		procState.onExit?.({ exitCode: 0 });
		expect(invocationService.isAgentRunning("claude-code")).toBe(false);

		const updated = await doctorService.updateCli("claude-code");
		expect(updated).toEqual({
			agentId: "claude-code",
			ok: true,
			previousVersion: "1.0.20",
			currentVersion: "1.0.30",
			output: "Successfully updated Claude Code to 1.0.30",
		});
		expect(executedCommands).toEqual([
			"/usr/local/bin/claude --version",
			"/usr/local/bin/claude update",
			"/usr/local/bin/claude --version",
		]);
		expect(detectorInvalidations).toBe(1);
	});

	it("marks disk space below 1 GiB as fail and >= 5 GiB as pass", async () => {
		let freeBytes = 0.6 * GIB;
		const service = createEnvironmentDoctorService({
			platform: "linux",
			homedir: () => "/home/dev",
			resolvePathEnv: async () => "",
			canExecute: async () => false,
			readFreeDiskBytes: async () => freeBytes,
		});

		const criticalReport = await service.scan();
		expect(criticalReport.checks.find((item) => item.id === "disk-space")).toMatchObject({
			status: "fail",
			facts: { kind: "disk-space", freeBytes: 0.6 * GIB, targetPath: "/home/dev" },
		});

		freeBytes = 42 * GIB;
		const healthyReport = await service.scan();
		expect(healthyReport.checks.find((item) => item.id === "disk-space")).toMatchObject({
			status: "pass",
			facts: { kind: "disk-space", freeBytes: 42 * GIB, targetPath: "/home/dev" },
		});
	});
});
