import { spawn } from "node:child_process";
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
import type { AgentAccountAuthMode, CodexSystemDefaultStatus } from "../../shared/agent-accounts-ipc.js";
import type { ManagedHomeOwnershipMarker, SignInSpawnFn } from "./claude-account.js";
import { isValidManagedAccountId } from "./store.js";

/**
 * 托管 Codex 目录必须强制使用文件凭据存储，避免 macOS/Windows 系统钥匙串覆盖或串联其他账号。
 */
export const CODEX_FILE_AUTH_STORE_ARGS = ["-c", "cli_auth_credentials_store=file"] as const;

const CODEX_SHARED_ENTRIES = ["skills", "rules", "AGENTS.md"] as const;
const CODEX_PROFILE_MARKER = "profile.json";
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const CODEX_AUTH_URL_PATTERN = /https:\/\/(?:auth\.openai\.com|chatgpt\.com)\/[^\s"'<>]+/i;
const CODEX_DEVICE_CODE_PATTERN = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/;

export interface CodexAccountIdentity {
	readonly signedIn: boolean;
	readonly authMode: AgentAccountAuthMode;
	readonly email: string | null;
	readonly planLabel: string | null;
	readonly workspaceLabel: string | null;
	readonly providerAccountId: string | null;
	readonly workspaceAccountId: string | null;
	readonly chatgptUserId: string | null;
	readonly expiresAt: number | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown> | null, key: string): string | null {
	const value = record?.[key];
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function readNumber(record: Record<string, unknown> | null, key: string): number | null {
	const value = record?.[key];
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

function readRecord(record: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
	const value = record?.[key];
	return isPlainRecord(value) ? value : null;
}

export function formatCodexPlanLabel(rawPlan: string | null): string | null {
	if (!rawPlan) return null;
	switch (rawPlan.trim().toLowerCase()) {
		case "free":
			return "Free";
		case "plus":
			return "Plus";
		case "pro":
			return "Pro";
		case "team":
			return "Team";
		case "enterprise":
			return "Enterprise";
		case "edu":
			return "Edu";
		default:
			return rawPlan.trim();
	}
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
	const parts = token.split(".");
	if (parts.length < 2 || !parts[1]) return null;
	try {
		const parsed: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
		return isPlainRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

export function resolveCodexStoredAuthMode(parsed: Record<string, unknown>): AgentAccountAuthMode {
	const rawMode = typeof parsed.auth_mode === "string" ? parsed.auth_mode.trim() : null;
	if (rawMode === "chatgpt" || rawMode === "chatgptAuthTokens") return "oauth";
	if (rawMode === "apikey" || rawMode === "bedrockApiKey" || rawMode === "bedrockAccessKeys") return "api-key";
	if (readString(parsed, "OPENAI_API_KEY")) return "api-key";
	const tokens = readRecord(parsed, "tokens");
	if (
		tokens &&
		(readString(tokens, "id_token") ||
			readString(tokens, "idToken") ||
			readString(tokens, "access_token") ||
			readString(tokens, "accessToken") ||
			readString(tokens, "refresh_token"))
	) {
		return "oauth";
	}
	return "none";
}

export function parseCodexAuthContents(contents: string): CodexAccountIdentity {
	let parsed: unknown;
	try {
		parsed = JSON.parse(contents);
	} catch {
		return {
			signedIn: false,
			authMode: "none",
			email: null,
			planLabel: null,
			workspaceLabel: null,
			providerAccountId: null,
			workspaceAccountId: null,
			chatgptUserId: null,
			expiresAt: null,
		};
	}
	if (!isPlainRecord(parsed)) {
		return {
			signedIn: false,
			authMode: "none",
			email: null,
			planLabel: null,
			workspaceLabel: null,
			providerAccountId: null,
			workspaceAccountId: null,
			chatgptUserId: null,
			expiresAt: null,
		};
	}

	const authMode = resolveCodexStoredAuthMode(parsed);
	if (authMode === "none") {
		return {
			signedIn: false,
			authMode: "none",
			email: null,
			planLabel: null,
			workspaceLabel: null,
			providerAccountId: null,
			workspaceAccountId: null,
			chatgptUserId: null,
			expiresAt: null,
		};
	}

	if (authMode === "api-key") {
		return {
			signedIn: true,
			authMode: "api-key",
			email: null,
			planLabel: "API Key",
			workspaceLabel: null,
			providerAccountId: null,
			workspaceAccountId: null,
			chatgptUserId: null,
			expiresAt: null,
		};
	}

	const tokens = readRecord(parsed, "tokens");
	const idToken = readString(tokens, "id_token") ?? readString(tokens, "idToken");
	const accessToken = readString(tokens, "access_token") ?? readString(tokens, "accessToken");
	const payload = (idToken ? decodeJwtPayload(idToken) : null) ?? (accessToken ? decodeJwtPayload(accessToken) : null);
	const authClaims = readRecord(payload, "https://api.openai.com/auth");
	const profileClaims = readRecord(payload, "https://api.openai.com/profile");

	const tokenAccountId = readString(tokens, "account_id") ?? readString(tokens, "accountId");
	const email = readString(payload, "email") ?? readString(profileClaims, "email");
	const rawPlan = readString(authClaims, "chatgpt_plan_type");
	const planLabel = formatCodexPlanLabel(rawPlan);
	const workspaceLabel =
		readString(authClaims, "workspace_name") ?? readString(profileClaims, "workspace_name") ?? planLabel;
	const providerAccountId =
		tokenAccountId ?? readString(authClaims, "chatgpt_account_id") ?? readString(payload, "chatgpt_account_id");
	const workspaceAccountId =
		readString(authClaims, "workspace_account_id") ?? tokenAccountId ?? readString(payload, "chatgpt_account_id");
	const chatgptUserId = readString(authClaims, "chatgpt_user_id") ?? readString(authClaims, "user_id");

	const expSec = readNumber(payload, "exp");
	const expiresAt = expSec !== null ? Math.trunc(expSec * 1000) : null;

	return {
		signedIn: true,
		authMode: "oauth",
		email,
		planLabel,
		workspaceLabel,
		providerAccountId,
		workspaceAccountId,
		chatgptUserId,
		expiresAt,
	};
}

export function resolveCodexSystemHome(userHome: string = homedir()): string {
	return join(userHome, ".codex");
}

export function readCodexIdentityFromHome(
	codexHome: string,
	options?: {
		readonly env?: NodeJS.ProcessEnv;
		readonly includeEnvFallback?: boolean;
	},
): CodexAccountIdentity {
	const authFile = join(codexHome, "auth.json");
	if (existsSync(authFile)) {
		try {
			const contents = readFileSync(authFile, "utf8");
			const parsed = parseCodexAuthContents(contents);
			if (parsed.signedIn) return parsed;
		} catch {
			// Ignore unreadable auth file.
		}
	}

	if (options?.includeEnvFallback) {
		const env = options.env ?? process.env;
		if (typeof env.OPENAI_API_KEY === "string" && env.OPENAI_API_KEY.trim().length > 0) {
			return {
				signedIn: true,
				authMode: "api-key",
				email: null,
				planLabel: "API Key",
				workspaceLabel: null,
				providerAccountId: null,
				workspaceAccountId: null,
				chatgptUserId: null,
				expiresAt: null,
			};
		}
	}

	return {
		signedIn: false,
		authMode: "none",
		email: null,
		planLabel: null,
		workspaceLabel: null,
		providerAccountId: null,
		workspaceAccountId: null,
		chatgptUserId: null,
		expiresAt: null,
	};
}

export function readCodexSystemDefaultStatus(options?: {
	readonly userHome?: string;
	readonly env?: NodeJS.ProcessEnv;
}): CodexSystemDefaultStatus {
	const codexHome = resolveCodexSystemHome(options?.userHome ?? homedir());
	const identity = readCodexIdentityFromHome(codexHome, {
		env: options?.env,
		includeEnvFallback: true,
	});
	return {
		signedIn: identity.signedIn,
		authMode: identity.authMode,
		email: identity.email,
		planLabel: identity.planLabel,
		workspaceLabel: identity.workspaceLabel,
		providerAccountId: identity.providerAccountId,
		expiresAt: identity.expiresAt,
		codexHome,
	};
}

export function describeCodexManagedAccountDir(
	managedRoot: string,
	accountId: string,
): {
	readonly containerDir: string;
	readonly homeDir: string;
	readonly markerPath: string;
} {
	if (!isValidManagedAccountId(accountId)) {
		throw new Error(`Invalid managed Codex account id: ${accountId}`);
	}
	const providerRoot = resolve(managedRoot, "codex");
	const containerDir = resolve(providerRoot, accountId);
	const rel = relative(providerRoot, containerDir);
	if (!rel || rel.startsWith("..") || rel.includes("/") || rel.includes("\\")) {
		throw new Error(`Managed Codex account path escapes root: ${accountId}`);
	}
	return {
		containerDir,
		homeDir: join(containerDir, "home"),
		markerPath: join(containerDir, CODEX_PROFILE_MARKER),
	};
}

function writeOwnershipMarker(markerPath: string, accountId: string): void {
	const marker: ManagedHomeOwnershipMarker = {
		version: 1,
		provider: "codex",
		accountId,
	};
	writeFileSync(markerPath, `${JSON.stringify(marker, null, "\t")}\n`, { encoding: "utf8", mode: 0o600 });
}

export function assertCodexManagedOwnership(
	managedRoot: string,
	accountId: string,
): {
	readonly containerDir: string;
	readonly homeDir: string;
	readonly markerPath: string;
} {
	const paths = describeCodexManagedAccountDir(managedRoot, accountId);
	if (!existsSync(paths.markerPath)) {
		throw new Error(`Missing ownership marker for Codex account ${accountId}`);
	}
	const parsed: unknown = JSON.parse(readFileSync(paths.markerPath, "utf8"));
	if (
		!isPlainRecord(parsed) ||
		parsed.version !== 1 ||
		parsed.provider !== "codex" ||
		parsed.accountId !== accountId
	) {
		throw new Error(`Ownership marker mismatch for Codex account ${accountId}`);
	}
	return paths;
}

/**
 * 规范化镜像到托管 `CODEX_HOME` 的 `config.toml`：
 * 保留模型、审批策略、MCP 等顶层配置，同时将 `cli_auth_credentials_store` 固定为 `"file"`，
 * 防止 Codex CLI 写入或删除共享的系统钥匙串。
 */
export function normalizeCodexConfigForManagedHome(rawToml: string): string {
	const lines = rawToml.split(/\r?\n/);
	let replaced = false;
	let inTopLevel = true;
	const output: string[] = [];

	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith("[")) {
			if (inTopLevel && !replaced) {
				output.push('cli_auth_credentials_store = "file"');
				replaced = true;
			}
			inTopLevel = false;
			output.push(line);
			continue;
		}
		if (inTopLevel && /^cli_auth_credentials_store\s*=/.test(trimmed)) {
			if (!replaced) {
				output.push('cli_auth_credentials_store = "file"');
				replaced = true;
			}
			continue;
		}
		output.push(line);
	}

	if (!replaced) {
		if (output.length > 0 && output[output.length - 1]?.trim() !== "") {
			output.push("");
		}
		output.unshift('cli_auth_credentials_store = "file"');
	}

	return `${output.join("\n").trimEnd()}\n`;
}

function tryCreateEntryLink(target: string, linkPath: string): void {
	try {
		lstatSync(linkPath);
		return;
	} catch {
		// Target link does not exist yet.
	}
	try {
		const isDir = lstatSync(target).isDirectory();
		symlinkSync(target, linkPath, isDir ? (process.platform === "win32" ? "junction" : "dir") : "file");
	} catch {
		// Best-effort symlink.
	}
}

export function provisionCodexManagedHome(options: {
	readonly managedRoot: string;
	readonly accountId: string;
	readonly userHome?: string;
}): string {
	const userHome = options.userHome ?? homedir();
	const systemHome = resolveCodexSystemHome(userHome);
	const paths = describeCodexManagedAccountDir(options.managedRoot, options.accountId);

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

	const systemConfig = join(systemHome, "config.toml");
	const managedConfig = join(paths.homeDir, "config.toml");
	if (existsSync(systemConfig)) {
		try {
			const normalized = normalizeCodexConfigForManagedHome(readFileSync(systemConfig, "utf8"));
			writeFileSync(managedConfig, normalized, { encoding: "utf8", mode: 0o600 });
		} catch {
			// Fall back to minimal file store config below.
		}
	} else if (!existsSync(managedConfig)) {
		writeFileSync(managedConfig, 'cli_auth_credentials_store = "file"\n', { encoding: "utf8", mode: 0o600 });
	}

	if (existsSync(systemHome)) {
		for (const entry of CODEX_SHARED_ENTRIES) {
			const sourcePath = join(systemHome, entry);
			if (!existsSync(sourcePath)) continue;
			tryCreateEntryLink(sourcePath, join(paths.homeDir, entry));
		}
	}

	writeOwnershipMarker(paths.markerPath, options.accountId);
	return paths.homeDir;
}

export function importCodexLoginIntoManagedHome(options: {
	readonly sourceHome?: string;
	readonly targetHomeDir: string;
	readonly userHome?: string;
}): CodexAccountIdentity {
	const sourceHome = options.sourceHome?.trim()
		? resolve(options.sourceHome.trim())
		: resolveCodexSystemHome(options.userHome ?? homedir());
	const sourceAuthFile = join(sourceHome, "auth.json");
	if (!existsSync(sourceAuthFile)) {
		throw new Error("No existing Codex auth.json found to import.");
	}
	const contents = readFileSync(sourceAuthFile, "utf8");
	const parsed = parseCodexAuthContents(contents);
	if (!parsed.signedIn) {
		throw new Error("The selected Codex auth.json does not contain valid credentials.");
	}

	mkdirSync(options.targetHomeDir, { recursive: true, mode: 0o700 });
	const targetAuthFile = join(options.targetHomeDir, "auth.json");
	copyFileSync(sourceAuthFile, targetAuthFile);
	if (process.platform !== "win32") {
		try {
			chmodSync(targetAuthFile, 0o600);
		} catch {
			// Ignore chmod failure.
		}
	}
	return parsed;
}

export function removeCodexManagedHome(managedRoot: string, accountId: string): void {
	const paths = assertCodexManagedOwnership(managedRoot, accountId);
	rmSync(paths.containerDir, { recursive: true, force: true });
}

export function buildCodexSignInEnvironment(
	baseEnv: NodeJS.ProcessEnv,
	managedHomeDir: string,
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(baseEnv)) {
		if (value === undefined) continue;
		const normalized = platform === "win32" ? key.toUpperCase() : key;
		if (normalized === "CODEX_HOME" || normalized === "OPENAI_API_KEY") continue;
		env[key] = value;
	}
	env.CODEX_HOME = managedHomeDir;
	return env;
}

export function extractCodexAuthUrl(text: string): string | null {
	const match = CODEX_AUTH_URL_PATTERN.exec(text);
	return match ? match[0] : null;
}

export function extractCodexDeviceCode(text: string): string | null {
	const match = CODEX_DEVICE_CODE_PATTERN.exec(text);
	return match ? (match[1] ?? null) : null;
}

export interface RunCodexSignInOptions {
	readonly managedHomeDir: string;
	readonly deviceAuth?: boolean;
	readonly executable?: string;
	readonly baseEnv?: NodeJS.ProcessEnv;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly spawnProcess?: SignInSpawnFn;
	readonly onAuthUrl?: (url: string) => void;
	readonly onDeviceCode?: (code: string) => void;
}

export async function runCodexManagedSignIn(options: RunCodexSignInOptions): Promise<void> {
	if (options.signal?.aborted) {
		throw new Error("Codex sign-in was cancelled.");
	}
	const env = buildCodexSignInEnvironment(options.baseEnv ?? process.env, options.managedHomeDir);
	const executable = options.executable ?? "codex";
	const args = [...CODEX_FILE_AUTH_STORE_ARGS, "login", ...(options.deviceAuth ? ["--device-auth"] : [])];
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
		let publishedCode = false;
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
			finish(new Error("Codex sign-in was cancelled."));
			try {
				child.kill("SIGTERM");
			} catch {
				// Ignore kill failure.
			}
		};

		const timer = setTimeout(() => {
			finish(new Error("Timed out waiting for Codex sign-in to complete."));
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
			outputTail = `${outputTail}${text}`.slice(-2_500);
			if (!publishedUrl) {
				const url = extractCodexAuthUrl(outputTail);
				if (url) {
					publishedUrl = true;
					options.onAuthUrl?.(url);
				}
			}
			if (options.deviceAuth && !publishedCode) {
				const code = extractCodexDeviceCode(outputTail);
				if (code) {
					publishedCode = true;
					options.onDeviceCode?.(code);
				}
			}
		};

		child.stdout?.on("data", handleChunk);
		child.stderr?.on("data", handleChunk);
		child.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") {
				finish(new Error("Codex CLI (`codex`) was not found on PATH."));
				return;
			}
			finish(error);
		});
		child.once("close", (code) => {
			if (code === 0) {
				finish();
			} else {
				const snippet = outputTail.trim().split(/\r?\n/).slice(-2).join(" ");
				finish(new Error(snippet || `Codex sign-in exited with code ${code ?? "null"}.`));
			}
		});
	});
}
