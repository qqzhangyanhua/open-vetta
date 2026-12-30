import { isAbsolute, normalize, resolve } from "node:path";
import {
	type AgentAccountAuthMode,
	type ClaudeSystemDefaultStatus,
	type CodexSystemDefaultStatus,
	DEFAULT_WORKSPACE_PROFILE_ID,
	type EffectiveWorkspaceAccountsResolution,
	type ResolvedProviderAccount,
	SYSTEM_AGENT_ACCOUNT_ID,
	type WorkspaceProfileResolutionSource,
} from "../../shared/agent-accounts-ipc.js";
import type { AgentAccountsDocument, StoredWorkspaceProfile } from "./store.js";

/**
 * 环境变量名白名单：仅允许标准 POSIX 标识符，禁止覆盖 PATH / 敏感路由变量。
 */
const VALID_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const RESERVED_PROFILE_ENV_KEYS = new Set([
	"PATH",
	"HOME",
	"USERPROFILE",
	"CLAUDE_CONFIG_DIR",
	"CODEX_HOME",
	"VETTA_WORKSPACE_PROFILE",
	"ELECTRON_RUN_AS_NODE",
]);

export interface LaunchEnvironmentOverlay {
	readonly env: Readonly<Record<string, string>>;
	readonly unsetKeys: readonly string[];
	readonly claudeConfigDir: string | null;
	readonly codexHome: string | null;
	readonly profileId: string;
	readonly profileName: string;
}

export function computeProfileInitials(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) return "DF";
	const words = trimmed.split(/[\s/_-]+/).filter(Boolean);
	if (words.length >= 2) {
		const first = Array.from(words[0] ?? "")[0] ?? "";
		const second = Array.from(words[1] ?? "")[0] ?? "";
		return `${first}${second}`.toUpperCase();
	}
	const chars = Array.from(trimmed);
	return chars.slice(0, 2).join("").toUpperCase();
}

export function sanitizeEnvOverrides(raw: unknown): Record<string, string> {
	const result: Record<string, string> = {};
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return result;
	for (const [key, value] of Object.entries(raw)) {
		const trimmedKey = key.trim();
		if (!VALID_ENV_KEY.test(trimmedKey)) continue;
		if (RESERVED_PROFILE_ENV_KEYS.has(trimmedKey.toUpperCase())) continue;
		if (typeof value !== "string") continue;
		const cleanedValue = value.replace(/[\r\n\0]/g, "");
		result[trimmedKey] = cleanedValue;
	}
	return result;
}

/**
 * 规范化工作区路径用于前缀匹配：去掉尾部斜杠，Windows 下不区分盘符与路径大小写。
 */
export function normalizeWorkspacePath(rawPath: string, platform: NodeJS.Platform = process.platform): string {
	const trimmed = rawPath.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("ssh://")) {
		return trimmed.replace(/\/+$/, "");
	}
	const resolved = isAbsolute(trimmed) ? resolve(trimmed) : normalize(trimmed);
	let normalized = resolved.replace(/\\/g, "/");
	if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
		normalized = normalized.replace(/\/+$/, "");
	}
	return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isPathPrefixMatch(candidate: string, prefix: string): boolean {
	if (!candidate || !prefix) return false;
	if (candidate === prefix) return true;
	const boundary = prefix.endsWith("/") ? prefix : `${prefix}/`;
	return candidate.startsWith(boundary);
}

/**
 * 在所有工作区绑定中寻找最长路径前缀匹配（支持项目绑定自动覆盖子目录与同根 worktree）。
 */
export function findBestWorkspaceBinding(
	cwd: string,
	workspaceBindings: Readonly<Record<string, string>>,
	platform: NodeJS.Platform = process.platform,
): { readonly path: string; readonly profileId: string } | null {
	const normalizedCwd = normalizeWorkspacePath(cwd, platform);
	if (!normalizedCwd) return null;
	let best: { readonly path: string; readonly profileId: string } | null = null;
	for (const [bindingPath, profileId] of Object.entries(workspaceBindings)) {
		const normalizedBinding = normalizeWorkspacePath(bindingPath, platform);
		if (!isPathPrefixMatch(normalizedCwd, normalizedBinding)) continue;
		if (!best || normalizedBinding.length > best.path.length) {
			best = { path: normalizedBinding, profileId };
		}
	}
	return best;
}

export interface ResolveWorkspaceAccountsInput {
	readonly document: AgentAccountsDocument;
	readonly cwd: string;
	readonly spaceId?: string | null;
	readonly claudeHomeForAccount: (accountId: string) => string;
	readonly codexHomeForAccount: (accountId: string) => string;
	readonly claudeSystemDefault: ClaudeSystemDefaultStatus;
	readonly codexSystemDefault: CodexSystemDefaultStatus;
	readonly claudeAuthModeForAccount?: (accountId: string) => AgentAccountAuthMode;
	readonly codexAuthModeForAccount?: (accountId: string) => AgentAccountAuthMode;
	readonly platform?: NodeJS.Platform;
}

/**
 * 多级路由优先级：
 * 1. 工作区/项目路径绑定（最长前缀优先）
 * 2. 所属 Space 工作空间绑定
 * 3. 当前全局激活的 Workspace Profile
 * 4. Profile 未显式指定某家账号时，回退至该家全局激活账号，再回退到系统默认目录
 */
export function resolveEffectiveAccountsForWorkspace(
	input: ResolveWorkspaceAccountsInput,
): EffectiveWorkspaceAccountsResolution {
	const { document, cwd } = input;
	const profileById = new Map<string, StoredWorkspaceProfile>(
		document.profiles.map((profile) => [profile.id, profile]),
	);
	const fallbackProfile =
		profileById.get(document.activeProfileId) ??
		profileById.get(DEFAULT_WORKSPACE_PROFILE_ID) ??
		document.profiles[0];

	let selectedProfile = fallbackProfile;
	let source: WorkspaceProfileResolutionSource = "active-profile";
	let matchedWorkspacePath: string | null = null;
	let matchedSpaceId: string | null = null;

	const workspaceMatch = findBestWorkspaceBinding(cwd, document.workspaceBindings, input.platform);
	if (workspaceMatch && profileById.has(workspaceMatch.profileId)) {
		selectedProfile = profileById.get(workspaceMatch.profileId) ?? fallbackProfile;
		source = "workspace";
		matchedWorkspacePath = workspaceMatch.path;
	} else if (input.spaceId && document.spaceBindings[input.spaceId]) {
		const spaceProfileId = document.spaceBindings[input.spaceId];
		if (spaceProfileId && profileById.has(spaceProfileId)) {
			selectedProfile = profileById.get(spaceProfileId) ?? fallbackProfile;
			source = "space";
			matchedSpaceId = input.spaceId;
		}
	}

	const effectiveClaudeId =
		selectedProfile.claudeAccountId ?? document.activeClaudeAccountId ?? SYSTEM_AGENT_ACCOUNT_ID;
	const effectiveCodexId = selectedProfile.codexAccountId ?? document.activeCodexAccountId ?? SYSTEM_AGENT_ACCOUNT_ID;

	const claudeAccount = document.claudeAccounts.find((item) => item.id === effectiveClaudeId);
	const codexAccount = document.codexAccounts.find((item) => item.id === effectiveCodexId);

	const claude: ResolvedProviderAccount = claudeAccount
		? {
				accountId: claudeAccount.id,
				label: claudeAccount.label,
				email: claudeAccount.email,
				isManaged: true,
				homeDir: input.claudeHomeForAccount(claudeAccount.id),
				authMode: input.claudeAuthModeForAccount?.(claudeAccount.id) ?? (claudeAccount.email ? "oauth" : "none"),
			}
		: {
				accountId: SYSTEM_AGENT_ACCOUNT_ID,
				label: "System Default",
				email: input.claudeSystemDefault.email,
				isManaged: false,
				homeDir: null,
				authMode: input.claudeSystemDefault.authMode,
			};

	const codex: ResolvedProviderAccount = codexAccount
		? {
				accountId: codexAccount.id,
				label: codexAccount.label,
				email: codexAccount.email,
				isManaged: true,
				homeDir: input.codexHomeForAccount(codexAccount.id),
				authMode: input.codexAuthModeForAccount?.(codexAccount.id) ?? (codexAccount.email ? "oauth" : "none"),
			}
		: {
				accountId: SYSTEM_AGENT_ACCOUNT_ID,
				label: "System Default",
				email: input.codexSystemDefault.email,
				isManaged: false,
				homeDir: null,
				authMode: input.codexSystemDefault.authMode,
			};

	return {
		cwd,
		source,
		matchedWorkspacePath,
		matchedSpaceId,
		profile: selectedProfile,
		claude,
		codex,
		envOverrides: selectedProfile.envOverrides,
	};
}

/**
 * 将解析结果编译为可叠加到 PTY / 外部 CLI 进程上的环境变量补丁与需要剥离的冲突键。
 *
 * - 当 Claude 选用托管账号时，设置 `CLAUDE_CONFIG_DIR` 并剥离继承自宿主 shell 的
 *   `CLAUDE_CODE_OAUTH_TOKEN`（它在 Claude CLI 中优先级高于 `CLAUDE_CONFIG_DIR` 内的登录态）。
 * - 当 Codex 选用托管订阅账号时，设置 `CODEX_HOME` 并剥离继承的 `OPENAI_API_KEY`，
 *   避免宿主 API Key 静默覆盖所选 ChatGPT 订阅账号。
 */
export function buildLaunchEnvironmentOverlay(
	resolution: EffectiveWorkspaceAccountsResolution,
): LaunchEnvironmentOverlay {
	const env: Record<string, string> = {
		...resolution.envOverrides,
		VETTA_WORKSPACE_PROFILE: resolution.profile.id,
	};
	const unsetKeys: string[] = [];

	if (resolution.claude.isManaged && resolution.claude.homeDir) {
		env.CLAUDE_CONFIG_DIR = resolution.claude.homeDir;
		unsetKeys.push("CLAUDE_CODE_OAUTH_TOKEN");
	}
	if (resolution.codex.isManaged && resolution.codex.homeDir) {
		env.CODEX_HOME = resolution.codex.homeDir;
		if (resolution.codex.authMode === "oauth") {
			unsetKeys.push("OPENAI_API_KEY");
		}
	}

	return {
		env,
		unsetKeys,
		claudeConfigDir: resolution.claude.isManaged ? resolution.claude.homeDir : null,
		codexHome: resolution.codex.isManaged ? resolution.codex.homeDir : null,
		profileId: resolution.profile.id,
		profileName: resolution.profile.name,
	};
}

/** 把环境变量补丁与剥离键应用到目标环境对象上（支持 Windows 键名大小写去重）。 */
export function applyLaunchEnvironmentOverlay(
	baseEnv: Record<string, string>,
	overlay: Pick<LaunchEnvironmentOverlay, "env" | "unsetKeys">,
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	const next: Record<string, string> = { ...baseEnv };
	const unsetSet = new Set(overlay.unsetKeys.map((key) => (platform === "win32" ? key.toUpperCase() : key)));
	if (unsetSet.size > 0) {
		for (const key of Object.keys(next)) {
			const normalized = platform === "win32" ? key.toUpperCase() : key;
			if (unsetSet.has(normalized)) {
				delete next[key];
			}
		}
	}
	for (const [key, value] of Object.entries(overlay.env)) {
		if (platform === "win32") {
			const upper = key.toUpperCase();
			for (const existing of Object.keys(next)) {
				if (existing !== key && existing.toUpperCase() === upper) {
					delete next[existing];
				}
			}
		}
		next[key] = value;
	}
	return next;
}
