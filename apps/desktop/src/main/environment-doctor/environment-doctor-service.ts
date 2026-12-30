import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type {
	EnvironmentDoctorCheckItem,
	EnvironmentDoctorReport,
	EnvironmentDoctorScanOptions,
	ExternalCliAuthStatus,
	ExternalCliId,
	ExternalCliStatusItem,
	ExternalCliUpdateResult,
} from "../../shared/environment-doctor.js";
import { resolveLoginShellPathAsync } from "../fix-path.js";
import { HANG_REPORTS_DIR, type RecentHangSummary, readRecentHangSummary } from "../hang-watchdog/hang-store.js";
import {
	type CliReleaseSource,
	compareCliSemver,
	EXTERNAL_CLI_CATALOG,
	type ExternalCliCatalogEntry,
	findExternalCliCatalogEntry,
	parseCliSemver,
	resolveAgyManifestPlatform,
	stripAnsiCodes,
} from "./cli-catalog.js";

const PROBE_TIMEOUT_MS = 4_000;
const RELEASE_FETCH_TIMEOUT_MS = 6_000;
const SELF_UPDATE_TIMEOUT_MS = 120_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const RELEASE_CACHE_TTL_MS = 30 * 60 * 1000;

const GIB = 1024 ** 3;
const DISK_FAIL_THRESHOLD_BYTES = 1 * GIB;
const DISK_WARN_THRESHOLD_BYTES = 5 * GIB;

const ACP_REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const AGY_MANIFEST_BASE_URL = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const GH_DOCS_URL = "https://cli.github.com";

export interface CommandProbeResult {
	readonly exitCode: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
}

export interface EnvironmentDoctorServiceDeps {
	readonly platform?: NodeJS.Platform;
	readonly arch?: string;
	readonly homedir?: () => string;
	readonly now?: () => number;
	readonly resolvePathEnv?: () => Promise<string>;
	readonly canExecute?: (candidate: string) => Promise<boolean>;
	readonly resolveRealPath?: (candidate: string) => Promise<string>;
	readonly runCommand?: (
		file: string,
		args: readonly string[],
		options: { readonly timeoutMs: number; readonly pathEnv: string },
	) => Promise<CommandProbeResult>;
	readonly fetchJson?: (
		url: string,
		options?: { readonly timeoutMs?: number; readonly headers?: Readonly<Record<string, string>> },
	) => Promise<unknown>;
	readonly readFreeDiskBytes?: (targetPath: string) => Promise<number | null>;
	readonly readRecentHangs?: () => RecentHangSummary;
	readonly isAgentRunning?: (agentId: ExternalCliId) => boolean;
	readonly onCliChanged?: () => void;
}

export interface EnvironmentDoctorService {
	scan(options?: EnvironmentDoctorScanOptions): Promise<EnvironmentDoctorReport>;
	updateCli(agentId: ExternalCliId): Promise<ExternalCliUpdateResult>;
}

function uniquePathDirectories(pathValue: string, platform: NodeJS.Platform): readonly string[] {
	const sep = platform === "win32" ? ";" : delimiter;
	const seen = new Set<string>();
	const directories: string[] = [];
	for (const raw of pathValue.split(sep)) {
		const trimmed = raw.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		directories.push(trimmed);
	}
	return directories;
}

function executableCandidateNames(baseNames: readonly string[], platform: NodeJS.Platform): readonly string[] {
	if (platform !== "win32") return baseNames;
	return baseNames.flatMap((name) => [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name]);
}

async function locateExecutableOnPath(
	baseNames: readonly string[],
	directories: readonly string[],
	canExecute: (candidate: string) => Promise<boolean>,
): Promise<string | null> {
	if (directories.length === 0) return null;
	const candidates: string[] = [];
	for (const name of baseNames) {
		for (const dir of directories) {
			candidates.push(join(dir, name));
		}
	}
	const results = await Promise.all(candidates.map((candidate) => canExecute(candidate)));
	const index = results.findIndex(Boolean);
	return index >= 0 ? (candidates[index] ?? null) : null;
}

function defaultCanExecute(platform: NodeJS.Platform): (candidate: string) => Promise<boolean> {
	return async (candidate: string) => {
		try {
			if (platform === "win32") {
				const info = await stat(candidate);
				return info.isFile();
			}
			await access(candidate, constants.X_OK);
			return true;
		} catch {
			return false;
		}
	};
}

async function defaultResolveRealPath(candidate: string): Promise<string> {
	try {
		return await realpath(candidate);
	} catch {
		return candidate;
	}
}

function terminateSpawnedTree(pid: number | undefined, detached: boolean): void {
	if (pid === undefined) return;
	if (detached) {
		try {
			process.kill(-pid, "SIGKILL");
			return;
		} catch {
			// Fall back to direct child kill below.
		}
	}
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// Already exited.
	}
}

function defaultRunCommand(platform: NodeJS.Platform): NonNullable<EnvironmentDoctorServiceDeps["runCommand"]> {
	return (file, args, options) =>
		new Promise<CommandProbeResult>((resolve) => {
			const detached = platform !== "win32";
			const useWindowsCmd = platform === "win32" && /\.(?:cmd|bat)$/i.test(file);
			let settled = false;
			let timedOut = false;
			let stdout = "";
			let stderr = "";

			const finish = (exitCode: number | null): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve({ exitCode, stdout, stderr, timedOut });
			};

			let child: ReturnType<typeof spawn>;
			try {
				child = spawn(file, [...args], {
					stdio: ["ignore", "pipe", "pipe"],
					detached,
					shell: useWindowsCmd,
					windowsHide: true,
					env: {
						...process.env,
						PATH: options.pathEnv,
						CI: "1",
						TERM: "dumb",
						NO_COLOR: "1",
					},
				});
			} catch (err) {
				stderr = err instanceof Error ? err.message : String(err);
				resolve({ exitCode: null, stdout: "", stderr, timedOut: false });
				return;
			}

			child.stdout?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				if (stdout.length < MAX_CAPTURE_BYTES) {
					stdout += chunk.slice(0, MAX_CAPTURE_BYTES - stdout.length);
				}
			});
			child.stderr?.setEncoding("utf8");
			child.stderr?.on("data", (chunk: string) => {
				if (stderr.length < MAX_CAPTURE_BYTES) {
					stderr += chunk.slice(0, MAX_CAPTURE_BYTES - stderr.length);
				}
			});

			const timer = setTimeout(() => {
				timedOut = true;
				terminateSpawnedTree(child.pid, detached);
			}, options.timeoutMs);
			timer.unref?.();

			child.on("error", (err) => {
				if (!stderr) stderr = err.message;
				finish(null);
			});
			child.on("close", (code) => {
				finish(code);
			});
		});
}

async function defaultFetchJson(
	url: string,
	options?: { readonly timeoutMs?: number; readonly headers?: Readonly<Record<string, string>> },
): Promise<unknown> {
	const response = await fetch(url, {
		headers: {
			Accept: "application/json",
			...options?.headers,
		},
		signal: AbortSignal.timeout(options?.timeoutMs ?? RELEASE_FETCH_TIMEOUT_MS),
	});
	if (!response.ok) {
		await response.body?.cancel().catch(() => undefined);
		throw new Error(`HTTP ${response.status} from ${url}`);
	}
	return response.json();
}

async function defaultReadFreeDiskBytes(targetPath: string): Promise<number | null> {
	try {
		const stats = await statfs(targetPath);
		const free = Number(stats.bavail) * Number(stats.bsize);
		return Number.isFinite(free) && free >= 0 ? free : null;
	} catch {
		return null;
	}
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Readonly<Record<string, unknown>>)
		: null;
}

function asValidSemver(value: unknown): string | null {
	if (typeof value !== "string") return null;
	return parseCliSemver(value);
}

function formatCommandOutput(stdout: string, stderr: string): string {
	const combined = stripAnsiCodes([stdout.trim(), stderr.trim()].filter(Boolean).join("\n")).trim();
	if (combined.length <= 2000) return combined;
	return `${combined.slice(0, 2000)}…`;
}

function buildGitIdentityRemediation(userName: string | null, userEmail: string | null): string {
	const commands: string[] = [];
	if (!userName) commands.push('git config --global user.name "Your Name"');
	if (!userEmail) commands.push('git config --global user.email "you@example.com"');
	return commands.join(" && ");
}

function resolveGithubCliInstallCommand(platform: NodeJS.Platform): string | null {
	if (platform === "darwin") return "brew install gh";
	if (platform === "win32") return "winget install --id GitHub.cli -e";
	return null;
}

export function createEnvironmentDoctorService(deps: EnvironmentDoctorServiceDeps = {}): EnvironmentDoctorService {
	const platform = deps.platform ?? process.platform;
	const arch = deps.arch ?? process.arch;
	const getHomeDir = deps.homedir ?? homedir;
	const now = deps.now ?? Date.now;
	const resolvePathEnv = deps.resolvePathEnv ?? (() => resolveLoginShellPathAsync());
	const canExecute = deps.canExecute ?? defaultCanExecute(platform);
	const resolveRealPath = deps.resolveRealPath ?? defaultResolveRealPath;
	const runCommand = deps.runCommand ?? defaultRunCommand(platform);
	const fetchJson = deps.fetchJson ?? defaultFetchJson;
	const readFreeDiskBytes = deps.readFreeDiskBytes ?? defaultReadFreeDiskBytes;
	const isAgentRunning = deps.isAgentRunning ?? (() => false);

	const releaseCache = new Map<string, { readonly version: string; readonly expiresAt: number }>();
	let updatesEverChecked = false;

	async function fetchNpmLatest(packageName: string): Promise<string | null> {
		const encoded = packageName.replace("/", "%2f");
		const payload = asRecord(await fetchJson(`https://registry.npmjs.org/${encoded}/latest`));
		return asValidSemver(payload?.version);
	}

	async function lookupReleaseVersion(
		source: CliReleaseSource,
		binaryPath: string,
		pathEnv: string,
		sharedAcpRegistry: () => Promise<ReadonlyMap<string, string>>,
		forceRefresh: boolean,
	): Promise<string | null> {
		if (source.kind === "none") return null;
		const cacheKey =
			source.kind === "cli-json-check"
				? `${source.kind}:${binaryPath}:${source.args.join(" ")}`
				: JSON.stringify(source);
		if (!forceRefresh) {
			const cached = releaseCache.get(cacheKey);
			if (cached && now() < cached.expiresAt) return cached.version;
		}
		try {
			let resolved: string | null = null;
			switch (source.kind) {
				case "npm": {
					resolved = await fetchNpmLatest(source.packageName);
					if (!resolved && source.fallbackPackageName) {
						resolved = await fetchNpmLatest(source.fallbackPackageName);
					}
					break;
				}
				case "homebrew-cask": {
					const payload = asRecord(
						await fetchJson(`https://formulae.brew.sh/api/cask/${encodeURIComponent(source.cask)}.json`),
					);
					resolved = asValidSemver(payload?.version);
					break;
				}
				case "homebrew-formula": {
					const payload = asRecord(
						await fetchJson(`https://formulae.brew.sh/api/formula/${encodeURIComponent(source.formula)}.json`),
					);
					const versions = asRecord(payload?.versions);
					resolved = asValidSemver(versions?.stable);
					break;
				}
				case "github-release": {
					try {
						const payload = asRecord(
							await fetchJson(`https://api.github.com/repos/${source.repo}/releases/latest`, {
								headers: { Accept: "application/vnd.github+json" },
							}),
						);
						const tag = typeof payload?.tag_name === "string" ? payload.tag_name : "";
						if (tag.startsWith(source.tagPrefix)) {
							resolved = asValidSemver(tag.slice(source.tagPrefix.length));
						}
					} catch {
						if (source.fallbackNpmPackage) {
							resolved = await fetchNpmLatest(source.fallbackNpmPackage);
						}
					}
					break;
				}
				case "acp-registry": {
					const map = await sharedAcpRegistry();
					resolved = map.get(source.agentId) ?? null;
					break;
				}
				case "agy-manifest": {
					const manifestKey = resolveAgyManifestPlatform(platform, arch);
					if (manifestKey) {
						const payload = asRecord(await fetchJson(`${AGY_MANIFEST_BASE_URL}/${manifestKey}.json`));
						resolved = asValidSemver(payload?.version);
					}
					break;
				}
				case "cli-json-check": {
					const probe = await runCommand(binaryPath, source.args, {
						timeoutMs: RELEASE_FETCH_TIMEOUT_MS,
						pathEnv,
					});
					if (probe.exitCode === 0 && probe.stdout.trim()) {
						try {
							const parsed = asRecord(JSON.parse(probe.stdout.trim()));
							resolved =
								asValidSemver(parsed?.latestVersion) ??
								asValidSemver(parsed?.latest) ??
								asValidSemver(parsed?.version);
						} catch {
							resolved = null;
						}
					}
					break;
				}
			}
			if (resolved) {
				releaseCache.set(cacheKey, { version: resolved, expiresAt: now() + RELEASE_CACHE_TTL_MS });
			}
			return resolved;
		} catch {
			return null;
		}
	}

	function cachedReleaseFor(source: CliReleaseSource, binaryPath: string): string | null {
		if (source.kind === "none") return null;
		const cacheKey =
			source.kind === "cli-json-check"
				? `${source.kind}:${binaryPath}:${source.args.join(" ")}`
				: JSON.stringify(source);
		const cached = releaseCache.get(cacheKey);
		return cached && now() < cached.expiresAt ? cached.version : null;
	}

	async function probeCliItem(
		entry: ExternalCliCatalogEntry,
		directories: readonly string[],
		pathEnv: string,
		checkUpdates: boolean,
		sharedAcpRegistry: () => Promise<ReadonlyMap<string, string>>,
	): Promise<ExternalCliStatusItem> {
		const candidateNames = executableCandidateNames([entry.executable, ...(entry.detectAliases ?? [])], platform);
		const binaryPath = await locateExecutableOnPath(candidateNames, directories, canExecute);
		const installGuide = entry.installGuide(platform);
		if (!binaryPath) {
			return {
				id: entry.id,
				label: entry.label,
				executable: entry.executable,
				installed: false,
				binaryPath: null,
				installedVersion: null,
				latestVersion: null,
				updateAvailable: false,
				authStatus: "unknown",
				signInCommand: entry.signInCommand,
				installGuide,
				updatePlan: null,
			};
		}

		const [realPath, versionProbe, authProbe] = await Promise.all([
			resolveRealPath(binaryPath),
			runCommand(binaryPath, entry.versionArgs, { timeoutMs: PROBE_TIMEOUT_MS, pathEnv }),
			entry.authProbeArgs
				? runCommand(binaryPath, entry.authProbeArgs, { timeoutMs: PROBE_TIMEOUT_MS, pathEnv })
				: Promise.resolve<CommandProbeResult | null>(null),
		]);

		const parseVersion = entry.parseVersion ?? parseCliSemver;
		const installedVersion = parseVersion(`${versionProbe.stdout}\n${versionProbe.stderr}`);
		let authStatus: ExternalCliAuthStatus = "unknown";
		if (authProbe) {
			if (authProbe.exitCode === 0) {
				authStatus = "signed-in";
			} else if (!authProbe.timedOut) {
				authStatus = "signed-out";
			}
		}

		const updatePlan = entry.updatePlan(installedVersion, realPath, platform);
		const releaseSource = entry.releaseSource(installedVersion, realPath);
		const latestVersion = checkUpdates
			? await lookupReleaseVersion(releaseSource, binaryPath, pathEnv, sharedAcpRegistry, true)
			: cachedReleaseFor(releaseSource, binaryPath);
		const updateAvailable =
			installedVersion !== null && latestVersion !== null && compareCliSemver(latestVersion, installedVersion) > 0;

		return {
			id: entry.id,
			label: entry.label,
			executable: entry.executable,
			installed: true,
			binaryPath,
			installedVersion,
			latestVersion,
			updateAvailable,
			authStatus,
			signInCommand: entry.signInCommand,
			installGuide,
			updatePlan,
		};
	}

	async function checkGitIdentity(
		directories: readonly string[],
		pathEnv: string,
	): Promise<EnvironmentDoctorCheckItem> {
		const gitBinary = await locateExecutableOnPath(
			executableCandidateNames(["git"], platform),
			directories,
			canExecute,
		);
		if (!gitBinary) {
			return {
				id: "git-identity",
				status: "warn",
				facts: { kind: "git-identity", gitInstalled: false, userName: null, userEmail: null },
				remediationCommand: null,
				remediationUrl: null,
			};
		}

		const [nameRes, emailRes] = await Promise.all([
			runCommand(gitBinary, ["config", "--get", "user.name"], {
				timeoutMs: PROBE_TIMEOUT_MS,
				pathEnv,
			}),
			runCommand(gitBinary, ["config", "--get", "user.email"], {
				timeoutMs: PROBE_TIMEOUT_MS,
				pathEnv,
			}),
		]);
		const userName = nameRes.exitCode === 0 ? nameRes.stdout.trim() || null : null;
		const userEmail = emailRes.exitCode === 0 ? emailRes.stdout.trim() || null : null;
		const configured = userName !== null && userEmail !== null;

		return {
			id: "git-identity",
			status: configured ? "pass" : "warn",
			facts: { kind: "git-identity", gitInstalled: true, userName, userEmail },
			remediationCommand: configured ? null : buildGitIdentityRemediation(userName, userEmail),
			remediationUrl: null,
		};
	}

	async function checkGithubCli(directories: readonly string[], pathEnv: string): Promise<EnvironmentDoctorCheckItem> {
		const ghBinary = await locateExecutableOnPath(
			executableCandidateNames(["gh"], platform),
			directories,
			canExecute,
		);
		if (!ghBinary) {
			return {
				id: "github-cli",
				status: "warn",
				facts: { kind: "github-cli", installed: false, version: null, authenticated: false },
				remediationCommand: resolveGithubCliInstallCommand(platform),
				remediationUrl: GH_DOCS_URL,
			};
		}

		const [versionRes, authRes] = await Promise.all([
			runCommand(ghBinary, ["--version"], { timeoutMs: PROBE_TIMEOUT_MS, pathEnv }),
			runCommand(ghBinary, ["auth", "status"], { timeoutMs: PROBE_TIMEOUT_MS, pathEnv }),
		]);
		const version = parseCliSemver(`${versionRes.stdout}\n${versionRes.stderr}`);
		const authenticated = authRes.exitCode === 0;

		return {
			id: "github-cli",
			status: authenticated ? "pass" : "warn",
			facts: { kind: "github-cli", installed: true, version, authenticated },
			remediationCommand: authenticated ? null : "gh auth login",
			remediationUrl: null,
		};
	}

	async function checkDiskSpace(): Promise<EnvironmentDoctorCheckItem> {
		const targetPath = getHomeDir();
		const freeBytes = await readFreeDiskBytes(targetPath);
		const status =
			freeBytes === null
				? "warn"
				: freeBytes < DISK_FAIL_THRESHOLD_BYTES
					? "fail"
					: freeBytes < DISK_WARN_THRESHOLD_BYTES
						? "warn"
						: "pass";
		return {
			id: "disk-space",
			status,
			facts: { kind: "disk-space", freeBytes, targetPath },
			remediationCommand: null,
			remediationUrl: null,
		};
	}

	function checkRecentHangs(): EnvironmentDoctorCheckItem {
		const summary = deps.readRecentHangs
			? deps.readRecentHangs()
			: readRecentHangSummary(HANG_REPORTS_DIR, { now: now() });
		return {
			id: "recent-hangs",
			status: summary.count > 0 ? "warn" : "pass",
			facts: {
				kind: "recent-hangs",
				count: summary.count,
				worstDurationMs: summary.worstDurationMs,
			},
			remediationCommand: null,
			remediationUrl: null,
		};
	}

	return {
		async scan(options) {
			const checkUpdates = options?.checkUpdates === true;
			if (checkUpdates) updatesEverChecked = true;
			const pathEnv = await resolvePathEnv();
			const directories = uniquePathDirectories(pathEnv, platform);

			let acpRegistryPromise: Promise<ReadonlyMap<string, string>> | null = null;
			const sharedAcpRegistry = (): Promise<ReadonlyMap<string, string>> => {
				if (!acpRegistryPromise) {
					acpRegistryPromise = fetchJson(ACP_REGISTRY_URL)
						.then((raw) => {
							const map = new Map<string, string>();
							const record = asRecord(raw);
							const list = Array.isArray(record?.agents) ? record.agents : [];
							for (const item of list) {
								const agent = asRecord(item);
								const id = typeof agent?.id === "string" ? agent.id : null;
								const ver = asValidSemver(agent?.version);
								if (id && ver) map.set(id, ver);
							}
							return map as ReadonlyMap<string, string>;
						})
						.catch(() => new Map<string, string>());
				}
				return acpRegistryPromise;
			};

			const [agents, gitIdentity, githubCli, diskSpace] = await Promise.all([
				Promise.all(
					EXTERNAL_CLI_CATALOG.map((entry) =>
						probeCliItem(entry, directories, pathEnv, checkUpdates, sharedAcpRegistry),
					),
				),
				checkGitIdentity(directories, pathEnv),
				checkGithubCli(directories, pathEnv),
				checkDiskSpace(),
			]);

			deps.onCliChanged?.();

			return {
				checkedAt: now(),
				updatesChecked: checkUpdates || updatesEverChecked,
				agents,
				checks: [gitIdentity, githubCli, diskSpace, checkRecentHangs()],
			};
		},

		async updateCli(agentId) {
			const entry = findExternalCliCatalogEntry(agentId);
			if (!entry) {
				return {
					agentId,
					ok: false,
					previousVersion: null,
					currentVersion: null,
					output: `Unknown external CLI: ${agentId}`,
					errorCode: "not-installed",
				};
			}
			if (isAgentRunning(entry.id)) {
				return {
					agentId: entry.id,
					ok: false,
					previousVersion: null,
					currentVersion: null,
					output: "",
					errorCode: "agent-busy",
				};
			}

			const pathEnv = await resolvePathEnv();
			const directories = uniquePathDirectories(pathEnv, platform);
			const candidateNames = executableCandidateNames([entry.executable, ...(entry.detectAliases ?? [])], platform);
			const binaryPath = await locateExecutableOnPath(candidateNames, directories, canExecute);
			if (!binaryPath) {
				return {
					agentId: entry.id,
					ok: false,
					previousVersion: null,
					currentVersion: null,
					output: "",
					errorCode: "not-installed",
				};
			}

			const [realPath, beforeVersionProbe] = await Promise.all([
				resolveRealPath(binaryPath),
				runCommand(binaryPath, entry.versionArgs, { timeoutMs: PROBE_TIMEOUT_MS, pathEnv }),
			]);
			const parseVersion = entry.parseVersion ?? parseCliSemver;
			const previousVersion = parseVersion(`${beforeVersionProbe.stdout}\n${beforeVersionProbe.stderr}`);
			const plan = entry.updatePlan(previousVersion, realPath, platform);

			if (plan.kind !== "self-update") {
				return {
					agentId: entry.id,
					ok: false,
					previousVersion,
					currentVersion: previousVersion,
					output: plan.kind === "manual-command" ? plan.command : plan.url,
					errorCode: "manual-only",
				};
			}

			if (isAgentRunning(entry.id)) {
				return {
					agentId: entry.id,
					ok: false,
					previousVersion,
					currentVersion: previousVersion,
					output: "",
					errorCode: "agent-busy",
				};
			}

			const updateResult = await runCommand(binaryPath, plan.args, {
				timeoutMs: SELF_UPDATE_TIMEOUT_MS,
				pathEnv,
			});

			const refreshedBinary = (await locateExecutableOnPath(candidateNames, directories, canExecute)) ?? binaryPath;
			const afterVersionProbe = await runCommand(refreshedBinary, entry.versionArgs, {
				timeoutMs: PROBE_TIMEOUT_MS,
				pathEnv,
			});
			const currentVersion =
				parseVersion(`${afterVersionProbe.stdout}\n${afterVersionProbe.stderr}`) ?? previousVersion;

			deps.onCliChanged?.();

			const output = formatCommandOutput(updateResult.stdout, updateResult.stderr);
			if (updateResult.timedOut) {
				return {
					agentId: entry.id,
					ok: false,
					previousVersion,
					currentVersion,
					output,
					errorCode: "timed-out",
				};
			}
			if (updateResult.exitCode !== 0) {
				return {
					agentId: entry.id,
					ok: false,
					previousVersion,
					currentVersion,
					output,
					errorCode: "command-failed",
				};
			}

			return {
				agentId: entry.id,
				ok: true,
				previousVersion,
				currentVersion,
				output,
			};
		},
	};
}
