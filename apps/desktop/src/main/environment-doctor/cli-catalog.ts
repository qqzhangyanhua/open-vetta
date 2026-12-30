import type { ExternalCliId, ExternalCliInstallGuide, ExternalCliUpdatePlan } from "../../shared/environment-doctor.js";

export type CliReleaseSource =
	| { readonly kind: "npm"; readonly packageName: string; readonly fallbackPackageName?: string }
	| {
			readonly kind: "github-release";
			readonly repo: string;
			readonly tagPrefix: string;
			readonly fallbackNpmPackage?: string;
	  }
	| { readonly kind: "homebrew-cask"; readonly cask: string }
	| { readonly kind: "homebrew-formula"; readonly formula: string }
	| { readonly kind: "acp-registry"; readonly agentId: string }
	| { readonly kind: "agy-manifest" }
	| { readonly kind: "cli-json-check"; readonly args: readonly string[] }
	| { readonly kind: "none" };

export interface ExternalCliCatalogEntry {
	readonly id: ExternalCliId;
	readonly label: string;
	readonly executable: string;
	readonly detectAliases?: readonly string[];
	readonly versionArgs: readonly string[];
	readonly authProbeArgs?: readonly string[];
	readonly signInCommand: string | null;
	parseVersion?(rawOutput: string): string | null;
	installGuide(platform: NodeJS.Platform): ExternalCliInstallGuide;
	releaseSource(installedVersion: string | null, realPath: string): CliReleaseSource;
	updatePlan(installedVersion: string | null, realPath: string, platform: NodeJS.Platform): ExternalCliUpdatePlan;
}

const ANSI_ESCAPE_REGEX = /\u001B\[[0-?]*[ -/]*[@-~]/g;
const SEMVER_TOKEN_REGEX = /(?:^|[^0-9A-Za-z.])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=$|[^0-9A-Za-z.-])/;
const CODEX_SELF_UPDATE_SINCE = "0.126.0";

export function stripAnsiCodes(input: string): string {
	return input.replace(ANSI_ESCAPE_REGEX, "");
}

export function parseCliSemver(rawOutput: string): string | null {
	const cleaned = stripAnsiCodes(rawOutput);
	for (const line of cleaned.split(/\r?\n/)) {
		const match = SEMVER_TOKEN_REGEX.exec(line.trim());
		if (match?.[1]) return match[1];
	}
	return null;
}

function parseCursorCliVersion(rawOutput: string): string | null {
	const parsed = parseCliSemver(rawOutput);
	if (!parsed) return null;
	const [core] = parsed.split("-", 1);
	const major = Number.parseInt(core?.split(".")[0] ?? "", 10);
	// Calendar builds append a commit hash (`2026.01.15-abc1234`) that is not a semver prerelease.
	if (Number.isFinite(major) && major >= 2000 && core) {
		return core;
	}
	return parsed;
}

interface ParsedSemver {
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
	readonly prerelease: readonly string[];
}

function toParsedSemver(version: string): ParsedSemver | null {
	const trimmed = version.trim().replace(/^v/i, "");
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(trimmed);
	if (!match) return null;
	const major = Number.parseInt(match[1] ?? "", 10);
	const minor = Number.parseInt(match[2] ?? "", 10);
	const patch = Number.parseInt(match[3] ?? "", 10);
	if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
	const prerelease = match[4] ? match[4].split(".").filter((part) => part.length > 0) : [];
	return { major, minor, patch, prerelease };
}

function comparePrereleaseIdentifiers(a: readonly string[], b: readonly string[]): number {
	if (a.length === 0 && b.length === 0) return 0;
	if (a.length === 0) return 1;
	if (b.length === 0) return -1;
	const limit = Math.max(a.length, b.length);
	for (let index = 0; index < limit; index += 1) {
		const left = a[index];
		const right = b[index];
		if (left === undefined) return -1;
		if (right === undefined) return 1;
		if (left === right) continue;
		const leftNumeric = /^\d+$/.test(left);
		const rightNumeric = /^\d+$/.test(right);
		if (leftNumeric && rightNumeric) {
			const diff = Number.parseInt(left, 10) - Number.parseInt(right, 10);
			if (diff !== 0) return diff > 0 ? 1 : -1;
			continue;
		}
		if (leftNumeric !== rightNumeric) {
			return leftNumeric ? -1 : 1;
		}
		return left < right ? -1 : 1;
	}
	return 0;
}

/**
 * Compares two CLI version strings using SemVer 2.0 rules.
 * Returns `1` when `a > b`, `-1` when `a < b`, and `0` when equal or unparseable.
 */
export function compareCliSemver(a: string, b: string): number {
	const left = toParsedSemver(a);
	const right = toParsedSemver(b);
	if (!left || !right) return 0;
	if (left.major !== right.major) return left.major > right.major ? 1 : -1;
	if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
	if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;
	return comparePrereleaseIdentifiers(left.prerelease, right.prerelease);
}

function normalizePosixPath(filePath: string): string {
	return filePath.replace(/\\/g, "/");
}

export function detectHomebrewCask(realPath: string, allowedCasks: readonly string[]): string | null {
	const match = /(?:^|\/)Caskroom\/([^/]+)\//.exec(normalizePosixPath(realPath));
	const cask = match?.[1];
	return cask && allowedCasks.includes(cask) ? cask : null;
}

export function detectHomebrewFormula(realPath: string, allowedFormulae: readonly string[]): string | null {
	const match = /(?:^|\/)Cellar\/([^/]+)\//.exec(normalizePosixPath(realPath));
	const formula = match?.[1];
	return formula && allowedFormulae.includes(formula) ? formula : null;
}

function isNpmNodeModulesPath(realPath: string): boolean {
	return normalizePosixPath(realPath).includes("/node_modules/");
}

function isCodexDesktopBundlePath(realPath: string): boolean {
	return /\/Codex\.app\/Contents\//i.test(normalizePosixPath(realPath));
}

function powershellScriptCommand(url: string): string {
	return `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm ${url} | iex"`;
}

export function resolveAgyManifestPlatform(platform: NodeJS.Platform, arch: string): string | null {
	const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
	if (!cpu) return null;
	if (platform === "darwin") return `darwin_${cpu}`;
	if (platform === "win32") return `windows_${cpu}`;
	if (platform === "linux") return `linux_${cpu}`;
	return null;
}

export const EXTERNAL_CLI_CATALOG: readonly ExternalCliCatalogEntry[] = [
	{
		id: "claude-code",
		label: "Claude Code",
		executable: "claude",
		versionArgs: ["--version"],
		authProbeArgs: ["auth", "status"],
		signInCommand: "claude auth login",
		installGuide: (platform) => ({
			kind: "command",
			command:
				platform === "win32"
					? powershellScriptCommand("https://claude.ai/install.ps1")
					: "curl -fsSL https://claude.ai/install.sh | bash",
		}),
		releaseSource: (_installed, realPath) => {
			const cask = detectHomebrewCask(realPath, ["claude-code", "claude-code@latest"]);
			if (cask) return { kind: "homebrew-cask", cask };
			return { kind: "npm", packageName: "@anthropic-ai/claude-code" };
		},
		updatePlan: (_installed, realPath) => {
			const cask = detectHomebrewCask(realPath, ["claude-code", "claude-code@latest"]);
			if (cask) {
				return { kind: "manual-command", command: `brew upgrade --cask ${cask}` };
			}
			if (/Microsoft[/\\]WinGet[/\\]Packages[/\\]Anthropic\.ClaudeCode_/i.test(realPath)) {
				return { kind: "manual-command", command: "winget upgrade Anthropic.ClaudeCode" };
			}
			return { kind: "self-update", args: ["update"], commandDisplay: "claude update" };
		},
	},
	{
		id: "codex",
		label: "codex",
		executable: "codex",
		versionArgs: ["--version"],
		authProbeArgs: ["login", "status"],
		signInCommand: "codex login",
		installGuide: (platform) => ({
			kind: "command",
			command:
				platform === "win32"
					? powershellScriptCommand("https://chatgpt.com/codex/install.ps1")
					: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
		}),
		releaseSource: (_installed, realPath) => {
			const cask = detectHomebrewCask(realPath, ["codex"]);
			if (cask) return { kind: "homebrew-cask", cask };
			if (isNpmNodeModulesPath(realPath)) {
				return { kind: "npm", packageName: "@openai/codex" };
			}
			return {
				kind: "github-release",
				repo: "openai/codex",
				tagPrefix: "rust-v",
				fallbackNpmPackage: "@openai/codex",
			};
		},
		updatePlan: (installed, realPath, platform) => {
			if (isCodexDesktopBundlePath(realPath)) {
				return { kind: "url", url: "https://chatgpt.com/codex" };
			}
			const cask = detectHomebrewCask(realPath, ["codex"]);
			const standardMacHomebrew =
				platform === "darwin" && /^\/(?:opt\/homebrew|usr\/local)\//.test(normalizePosixPath(realPath));
			if (cask && !standardMacHomebrew) {
				return { kind: "manual-command", command: "brew upgrade --cask codex" };
			}
			const supportsOwnUpdate = installed !== null && compareCliSemver(installed, CODEX_SELF_UPDATE_SINCE) >= 0;
			if (!supportsOwnUpdate) {
				if (isNpmNodeModulesPath(realPath)) {
					return { kind: "manual-command", command: "npm install -g @openai/codex@latest" };
				}
				if (cask || detectHomebrewFormula(realPath, ["codex"])) {
					return { kind: "manual-command", command: "brew upgrade --cask codex" };
				}
				if (installed !== null) {
					return {
						kind: "manual-command",
						command:
							platform === "win32"
								? powershellScriptCommand("https://chatgpt.com/codex/install.ps1")
								: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
					};
				}
			}
			return { kind: "self-update", args: ["update"], commandDisplay: "codex update" };
		},
	},
	{
		id: "grok",
		label: "Grok",
		executable: "grok",
		versionArgs: ["--version"],
		signInCommand: "grok login",
		installGuide: () => ({
			kind: "url",
			url: "https://docs.x.ai",
		}),
		releaseSource: (_installed, realPath) => {
			const cask = detectHomebrewCask(realPath, ["grok-build"]);
			if (cask) return { kind: "homebrew-cask", cask };
			return { kind: "cli-json-check", args: ["update", "--check", "--json"] };
		},
		updatePlan: (_installed, realPath) => {
			const cask = detectHomebrewCask(realPath, ["grok-build"]);
			if (cask) {
				return { kind: "manual-command", command: "brew upgrade --cask grok-build" };
			}
			if (/[/\\]WinGet[/\\]Packages[/\\]xAI\.GrokBuild_/i.test(realPath)) {
				return { kind: "manual-command", command: "winget upgrade --id xAI.GrokBuild -e" };
			}
			return { kind: "self-update", args: ["update"], commandDisplay: "grok update" };
		},
	},
	{
		id: "cursor-agent",
		label: "cursor-agent",
		executable: "cursor-agent",
		versionArgs: ["--version"],
		signInCommand: "cursor-agent login",
		parseVersion: parseCursorCliVersion,
		installGuide: (platform) =>
			platform === "win32"
				? { kind: "url", url: "https://cursor.com/cli" }
				: { kind: "command", command: "curl https://cursor.com/install -fsS | bash" },
		releaseSource: () => ({ kind: "acp-registry", agentId: "cursor" }),
		updatePlan: () => ({
			kind: "self-update",
			args: ["update"],
			commandDisplay: "cursor-agent update",
		}),
	},
	{
		id: "agy",
		label: "agy",
		executable: "agy",
		versionArgs: ["--version"],
		signInCommand: "agy",
		installGuide: (platform) => ({
			kind: "command",
			command:
				platform === "win32"
					? powershellScriptCommand("https://antigravity.google/cli/install.ps1")
					: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
		}),
		releaseSource: () => ({ kind: "agy-manifest" }),
		updatePlan: () => ({
			kind: "self-update",
			args: ["update"],
			commandDisplay: "agy update",
		}),
	},
	{
		id: "omp",
		label: "OMP",
		executable: "omp",
		versionArgs: ["--version"],
		signInCommand: "omp",
		installGuide: () => ({
			kind: "command",
			command: "npm install -g @oh-my-pi/pi-coding-agent",
		}),
		releaseSource: () => ({
			kind: "npm",
			packageName: "@oh-my-pi/pi-coding-agent",
		}),
		updatePlan: () => ({
			kind: "self-update",
			args: ["update"],
			commandDisplay: "omp update",
		}),
	},
	{
		id: "pi",
		label: "pi",
		executable: "pi",
		versionArgs: ["--version"],
		signInCommand: "pi",
		installGuide: () => ({
			kind: "command",
			command: "npm install -g @mariozechner/pi-coding-agent",
		}),
		releaseSource: () => ({
			kind: "npm",
			packageName: "@mariozechner/pi-coding-agent",
		}),
		// `pi` takes bare positional words as prompts; update via npm rather than invoking `pi update`.
		updatePlan: () => ({
			kind: "manual-command",
			command: "npm install -g @mariozechner/pi-coding-agent@latest",
		}),
	},
	{
		id: "droid",
		label: "droid",
		executable: "droid",
		versionArgs: ["--version"],
		signInCommand: "droid",
		installGuide: (platform) =>
			platform === "win32"
				? { kind: "url", url: "https://docs.factory.ai" }
				: { kind: "command", command: "curl -fsSL https://app.factory.ai/cli | sh" },
		releaseSource: () => ({ kind: "none" }),
		updatePlan: (_installed, _realPath, platform) =>
			platform === "win32"
				? { kind: "url", url: "https://docs.factory.ai" }
				: { kind: "manual-command", command: "curl -fsSL https://app.factory.ai/cli | sh" },
	},
	{
		id: "opencode",
		label: "opencode",
		executable: "opencode",
		versionArgs: ["--version"],
		signInCommand: "opencode auth login",
		installGuide: (platform) =>
			platform === "win32"
				? { kind: "command", command: "npm install -g opencode-ai" }
				: { kind: "command", command: "curl -fsSL https://opencode.ai/install | bash" },
		releaseSource: (installed, realPath) => {
			const formula = detectHomebrewFormula(realPath, ["opencode"]);
			if (formula && installed !== null && compareCliSemver(installed, "2.0.0") >= 0) {
				return { kind: "homebrew-formula", formula };
			}
			const packageName =
				installed !== null && compareCliSemver(installed, "2.0.0") >= 0 ? "@opencode/cli" : "opencode-ai";
			return { kind: "npm", packageName };
		},
		updatePlan: () => ({
			kind: "self-update",
			args: ["upgrade"],
			commandDisplay: "opencode upgrade",
		}),
	},
] as const;

export function findExternalCliCatalogEntry(id: string): ExternalCliCatalogEntry | undefined {
	return EXTERNAL_CLI_CATALOG.find((entry) => entry.id === id);
}
