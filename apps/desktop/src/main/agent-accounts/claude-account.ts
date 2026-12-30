import { type ChildProcess, spawn } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import type { AgentAccountAuthMode, ClaudeSystemDefaultStatus } from "../../shared/agent-accounts-ipc.js";
import { isValidManagedAccountId } from "./store.js";

const CLAUDE_AUTH_ENV_KEYS = [
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"AWS_BEARER_TOKEN_BEDROCK",
] as const;

const CLAUDE_SHARED_DIRS = ["skills", "commands", "agents", "plugins", "hooks"] as const;
const CLAUDE_PROFILE_MARKER = "profile.json";
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const AUTH_URL_PATTERN = /https:\/\/(?:claude\.ai|console\.anthropic\.com)\/[^\s"'<>]+/i;

export interface ClaudeAccountIdentity {
	readonly signedIn: boolean;
	readonly authMode: AgentAccountAuthMode;
	readonly email: string | null;
	readonly organizationName: string | null;
	readonly organizationUuid: string | null;
	readonly accountUuid: string | null;
}

export interface ManagedHomeOwnershipMarker {
	readonly version: 1;
	readonly provider: "claude" | "codex";
	readonly accountId: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimNonEmpty(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export function resolveClaudeSystemConfigDir(userHome: string = homedir()): string {
	return join(userHome, ".claude");
}

/**
 * Claude Code 的全局状态文件位置：
 * - 自定义 `CLAUDE_CONFIG_DIR`：位于 `<configDir>/.claude.json`
 * - 默认 `~/.claude`：优先 `<userHome>/.claude.json`，若不存在则兼容 `<userHome>/.claude/.claude.json`
 */
export function resolveClaudeGlobalStateFile(configDir: string, userHome: string = homedir()): string {
	const defaultDir = resolve(resolveClaudeSystemConfigDir(userHome));
	const targetDir = resolve(configDir);
	if (targetDir === defaultDir) {
		const homeFile = join(userHome, ".claude.json");
		if (existsSync(homeFile)) return homeFile;
		const nested = join(targetDir, ".claude.json");
		if (existsSync(nested)) return nested;
		return homeFile;
	}
	return join(targetDir, ".claude.json");
}

export function parseClaudeStateLogin(raw: unknown): Omit<ClaudeAccountIdentity, "signedIn" | "authMode"> | null {
	if (!isPlainRecord(raw) || !isPlainRecord(raw.oauthAccount)) return null;
	const oauth = raw.oauthAccount;
	const email = trimNonEmpty(oauth.emailAddress);
	const accountUuid = trimNonEmpty(oauth.accountUuid);
	const organizationUuid = trimNonEmpty(oauth.organizationUuid);
	const organizationName = trimNonEmpty(oauth.organizationName);
	if (!email && !accountUuid) return null;
	return {
		email,
		organizationName,
		organizationUuid,
		accountUuid,
	};
}

export function readClaudeIdentityFromDir(
	configDir: string,
	options?: {
		readonly userHome?: string;
		readonly env?: NodeJS.ProcessEnv;
		readonly includeEnvFallback?: boolean;
	},
): ClaudeAccountIdentity {
	const userHome = options?.userHome ?? homedir();
	const stateFile = resolveClaudeGlobalStateFile(configDir, userHome);
	let parsedOAuth: Omit<ClaudeAccountIdentity, "signedIn" | "authMode"> | null = null;
	if (existsSync(stateFile)) {
		try {
			const parsed: unknown = JSON.parse(readFileSync(stateFile, "utf8"));
			parsedOAuth = parseClaudeStateLogin(parsed);
		} catch {
			// 损坏或正在写入的文件不暴露原始字节。
		}
	}

	if (parsedOAuth) {
		return {
			signedIn: true,
			authMode: "oauth",
			...parsedOAuth,
		};
	}

	const credentialsFile = join(configDir, ".credentials.json");
	if (existsSync(credentialsFile)) {
		try {
			const raw = readFileSync(credentialsFile, "utf8").trim();
			if (raw.length > 2) {
				return {
					signedIn: true,
					authMode: "oauth",
					email: null,
					organizationName: null,
					organizationUuid: null,
					accountUuid: null,
				};
			}
		} catch {
			// Ignore unreadable credentials file.
		}
	}

	if (options?.includeEnvFallback) {
		const env = options.env ?? process.env;
		if (trimNonEmpty(env.CLAUDE_CODE_OAUTH_TOKEN)) {
			return {
				signedIn: true,
				authMode: "oauth",
				email: null,
				organizationName: null,
				organizationUuid: null,
				accountUuid: null,
			};
		}
		if (trimNonEmpty(env.ANTHROPIC_API_KEY) || trimNonEmpty(env.ANTHROPIC_AUTH_TOKEN)) {
			return {
				signedIn: true,
				authMode: "api-key",
				email: null,
				organizationName: null,
				organizationUuid: null,
				accountUuid: null,
			};
		}
	}

	return {
		signedIn: false,
		authMode: "none",
		email: null,
		organizationName: null,
		organizationUuid: null,
		accountUuid: null,
	};
}

export function readClaudeSystemDefaultStatus(options?: {
	readonly userHome?: string;
	readonly env?: NodeJS.ProcessEnv;
}): ClaudeSystemDefaultStatus {
	const userHome = options?.userHome ?? homedir();
	const configDir = resolveClaudeSystemConfigDir(userHome);
	const identity = readClaudeIdentityFromDir(configDir, {
		userHome,
		env: options?.env,
		includeEnvFallback: true,
	});
	return {
		signedIn: identity.signedIn,
		authMode: identity.authMode,
		email: identity.email,
		organizationName: identity.organizationName,
		organizationUuid: identity.organizationUuid,
		configDir,
	};
}

export function describeClaudeManagedAccountDir(
	managedRoot: string,
	accountId: string,
): {
	readonly containerDir: string;
	readonly homeDir: string;
	readonly markerPath: string;
} {
	if (!isValidManagedAccountId(accountId)) {
		throw new Error(`Invalid managed Claude account id: ${accountId}`);
	}
	const providerRoot = resolve(managedRoot, "claude");
	const containerDir = resolve(providerRoot, accountId);
	const rel = relative(providerRoot, containerDir);
	if (!rel || rel.startsWith("..") || rel.includes("/") || rel.includes("\\")) {
		throw new Error(`Managed Claude account path escapes root: ${accountId}`);
	}
	return {
		containerDir,
		homeDir: join(containerDir, "home"),
		markerPath: join(containerDir, CLAUDE_PROFILE_MARKER),
	};
}

function writeOwnershipMarker(markerPath: string, accountId: string): void {
	const marker: ManagedHomeOwnershipMarker = {
		version: 1,
		provider: "claude",
		accountId,
	};
	writeFileSync(markerPath, `${JSON.stringify(marker, null, "\t")}\n`, { encoding: "utf8", mode: 0o600 });
}

export function assertClaudeManagedOwnership(
	managedRoot: string,
	accountId: string,
): {
	readonly containerDir: string;
	readonly homeDir: string;
	readonly markerPath: string;
} {
	const paths = describeClaudeManagedAccountDir(managedRoot, accountId);
	if (!existsSync(paths.markerPath)) {
		throw new Error(`Missing ownership marker for Claude account ${accountId}`);
	}
	const parsed: unknown = JSON.parse(readFileSync(paths.markerPath, "utf8"));
	if (
		!isPlainRecord(parsed) ||
		parsed.version !== 1 ||
		parsed.provider !== "claude" ||
		parsed.accountId !== accountId
	) {
		throw new Error(`Ownership marker mismatch for Claude account ${accountId}`);
	}
	return paths;
}

/**
 * 清洗系统 `settings.json` 再写入托管目录：保留通用偏好、hooks 与插件配置，
 * 但绝不把系统设置里写死的 API Key / OAuth Token 拷贝到隔离账号里。
 */
export function sanitizeClaudeSettingsForManagedHome(raw: unknown): Record<string, unknown> | null {
	if (!isPlainRecord(raw)) return null;
	const copy: Record<string, unknown> = { ...raw };
	if (isPlainRecord(copy.env)) {
		const filteredEnv: Record<string, unknown> = {};
		const blocked = new Set<string>(CLAUDE_AUTH_ENV_KEYS);
		for (const [key, value] of Object.entries(copy.env)) {
			if (blocked.has(key.toUpperCase())) continue;
			filteredEnv[key] = value;
		}
		if (Object.keys(filteredEnv).length > 0) {
			copy.env = filteredEnv;
		} else {
			delete copy.env;
		}
	}
	return copy;
}

function tryCreateDirLink(target: string, linkPath: string): void {
	try {
		lstatSync(linkPath);
		return;
	} catch {
		// Link does not exist yet.
	}
	try {
		symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
	} catch {
		// Best-effort symlink; Windows without symlink privilege degrades cleanly.
	}
}

/**
 * 初始化/同步托管 Claude 目录：
 * - 以 `0o700` 创建隔离主目录并写入归属标记 `profile.json`
 * - 共享非凭证资源（`skills` / `commands` / `agents` / `plugins` / `hooks`、`@~/.claude/CLAUDE.md`、清洗后的 `settings.json`）
 * - `.claude.json`、`.credentials.json` 与运行态目录（`projects/`、`sessions/`、`history.jsonl`、`cache/`）严格账号独立
 */
export function provisionClaudeManagedHome(options: {
	readonly managedRoot: string;
	readonly accountId: string;
	readonly userHome?: string;
}): string {
	const userHome = options.userHome ?? homedir();
	const systemDir = resolveClaudeSystemConfigDir(userHome);
	const paths = describeClaudeManagedAccountDir(options.managedRoot, options.accountId);

	mkdirSync(paths.containerDir, { recursive: true, mode: 0o700 });
	mkdirSync(paths.homeDir, { recursive: true, mode: 0o700 });
	if (process.platform !== "win32") {
		try {
			chmodSync(paths.containerDir, 0o700);
			chmodSync(paths.homeDir, 0o700);
		} catch {
			// Best-effort permission hardening.
		}
	}

	if (existsSync(systemDir)) {
		const systemMemory = join(systemDir, "CLAUDE.md");
		const managedMemory = join(paths.homeDir, "CLAUDE.md");
		if (existsSync(systemMemory) && !existsSync(managedMemory)) {
			try {
				writeFileSync(managedMemory, "@~/.claude/CLAUDE.md\n", "utf8");
			} catch {
				// Non-critical convenience import.
			}
		}

		for (const dirName of CLAUDE_SHARED_DIRS) {
			const sourcePath = join(systemDir, dirName);
			if (!existsSync(sourcePath)) continue;
			tryCreateDirLink(sourcePath, join(paths.homeDir, dirName));
		}

		const systemSettings = join(systemDir, "settings.json");
		const managedSettings = join(paths.homeDir, "settings.json");
		if (existsSync(systemSettings) && !existsSync(managedSettings)) {
			try {
				const parsed: unknown = JSON.parse(readFileSync(systemSettings, "utf8"));
				const sanitized = sanitizeClaudeSettingsForManagedHome(parsed);
				if (sanitized) {
					writeFileSync(managedSettings, `${JSON.stringify(sanitized, null, 2)}\n`, {
						encoding: "utf8",
						mode: 0o600,
					});
				}
			} catch {
				// Ignore malformed source settings.json.
			}
		}
	}

	writeOwnershipMarker(paths.markerPath, options.accountId);
	return paths.homeDir;
}

/**
 * 从现有 Claude 配置目录（默认 `~/.claude`）快照 OAuth 状态文件到托管账号目录。
 * 仅复制 `.claude.json` 与 `.credentials.json`（权限锁定为 `0o600`），不修改源目录。
 */
export function importClaudeLoginIntoManagedHome(options: {
	readonly sourceDir?: string;
	readonly targetHomeDir: string;
	readonly userHome?: string;
}): ClaudeAccountIdentity {
	const userHome = options.userHome ?? homedir();
	const sourceDir = options.sourceDir?.trim()
		? resolve(options.sourceDir.trim())
		: resolveClaudeSystemConfigDir(userHome);
	const sourceStateFile = resolveClaudeGlobalStateFile(sourceDir, userHome);
	const sourceCredsFile = join(sourceDir, ".credentials.json");
	const hasState = existsSync(sourceStateFile);
	const hasCreds = existsSync(sourceCredsFile);

	if (!hasState && !hasCreds) {
		throw new Error("No existing Claude Code login state found to import.");
	}

	mkdirSync(options.targetHomeDir, { recursive: true, mode: 0o700 });
	if (hasState) {
		const targetStateFile = join(options.targetHomeDir, ".claude.json");
		copyFileSync(sourceStateFile, targetStateFile);
		if (process.platform !== "win32") {
			try {
				chmodSync(targetStateFile, 0o600);
			} catch {
				// Ignore chmod failure.
			}
		}
	}
	if (hasCreds) {
		const targetCredsFile = join(options.targetHomeDir, ".credentials.json");
		copyFileSync(sourceCredsFile, targetCredsFile);
		if (process.platform !== "win32") {
			try {
				chmodSync(targetCredsFile, 0o600);
			} catch {
				// Ignore chmod failure.
			}
		}
	}

	const identity = readClaudeIdentityFromDir(options.targetHomeDir, { userHome });
	if (!identity.signedIn) {
		throw new Error("The selected Claude configuration directory does not contain an active OAuth login.");
	}
	return identity;
}

export function removeClaudeManagedHome(managedRoot: string, accountId: string): void {
	const paths = assertClaudeManagedOwnership(managedRoot, accountId);
	rmSync(paths.containerDir, { recursive: true, force: true });
}

export function buildClaudeSignInEnvironment(
	baseEnv: NodeJS.ProcessEnv,
	managedHomeDir: string,
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	const env: Record<string, string> = {};
	const blocked = new Set<string>(CLAUDE_AUTH_ENV_KEYS);
	for (const [key, value] of Object.entries(baseEnv)) {
		if (value === undefined) continue;
		const normalized = platform === "win32" ? key.toUpperCase() : key;
		if (blocked.has(normalized) || normalized === "CLAUDE_CONFIG_DIR") continue;
		env[key] = value;
	}
	env.CLAUDE_CONFIG_DIR = managedHomeDir;
	return env;
}

export type SignInSpawnFn = (
	command: string,
	args: readonly string[],
	options: { readonly env: Record<string, string>; readonly cwd?: string },
) => ChildProcess;

export interface RunClaudeSignInOptions {
	readonly managedHomeDir: string;
	readonly executable?: string;
	readonly baseEnv?: NodeJS.ProcessEnv;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly spawnProcess?: SignInSpawnFn;
	readonly onAuthUrl?: (url: string) => void;
}

export function extractClaudeAuthUrl(text: string): string | null {
	const match = AUTH_URL_PATTERN.exec(text);
	return match ? match[0] : null;
}

export async function runClaudeManagedSignIn(options: RunClaudeSignInOptions): Promise<void> {
	if (options.signal?.aborted) {
		throw new Error("Claude sign-in was cancelled.");
	}
	const env = buildClaudeSignInEnvironment(options.baseEnv ?? process.env, options.managedHomeDir);
	const executable = options.executable ?? "claude";
	const args = ["auth", "login", "--claudeai"];
	const spawnFn: SignInSpawnFn =
		options.spawnProcess ??
		((cmd, argv, opts) =>
			spawn(cmd, [...argv], {
				env: opts.env,
				cwd: opts.cwd ?? dirname(options.managedHomeDir),
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			}));

	await new Promise<void>((resolvePromise, rejectPromise) => {
		const child = spawnFn(executable, args, { env });
		let settled = false;
		let publishedUrl = false;
		let outputTail = "";

		const finish = (error?: Error): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			if (error) rejectPromise(error);
			else resolvePromise();
		};

		const onAbort = (): void => {
			finish(new Error("Claude sign-in was cancelled."));
			try {
				child.kill("SIGTERM");
			} catch {
				// Ignore kill failure.
			}
		};

		const timer = setTimeout(() => {
			finish(new Error("Timed out waiting for Claude sign-in to complete."));
			try {
				child.kill("SIGTERM");
			} catch {
				// Ignore kill failure.
			}
		}, options.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
		timer.unref?.();

		options.signal?.addEventListener("abort", onAbort, { once: true });

		const handleChunk = (chunk: Buffer | string): void => {
			const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
			outputTail = `${outputTail}${text}`.slice(-2_000);
			if (!publishedUrl) {
				const url = extractClaudeAuthUrl(outputTail);
				if (url) {
					publishedUrl = true;
					options.onAuthUrl?.(url);
				}
			}
		};

		child.stdout?.on("data", handleChunk);
		child.stderr?.on("data", handleChunk);
		child.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") {
				finish(new Error("Claude CLI (`claude`) was not found on PATH."));
				return;
			}
			finish(error);
		});
		child.once("close", (code) => {
			if (code === 0) {
				finish();
			} else {
				const snippet = outputTail.trim().split(/\r?\n/).slice(-2).join(" ");
				finish(new Error(snippet || `Claude sign-in exited with code ${code ?? "null"}.`));
			}
		});
	});
}
