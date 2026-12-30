export type AgentAccountProvider = "claude" | "codex";

/** 保留标识：沿用用户系统默认目录（`~/.claude` / `~/.codex`）。 */
export const SYSTEM_AGENT_ACCOUNT_ID = "system";

/** 保留标识：默认个人工作区 Profile，不可删除。 */
export const DEFAULT_WORKSPACE_PROFILE_ID = "default";

export type WorkspaceProfileColor = "primary" | "emerald" | "amber" | "muted";

export type AgentAccountAuthMode = "oauth" | "api-key" | "none";

export interface ClaudeSystemDefaultStatus {
	readonly signedIn: boolean;
	readonly authMode: AgentAccountAuthMode;
	readonly email: string | null;
	readonly organizationName: string | null;
	readonly organizationUuid: string | null;
	readonly configDir: string;
}

export interface ManagedClaudeAccountSummary {
	readonly id: string;
	readonly label: string;
	readonly email: string | null;
	readonly organizationName: string | null;
	readonly organizationUuid: string | null;
	readonly accountUuid: string | null;
	readonly signedIn: boolean;
	readonly authMode: AgentAccountAuthMode;
	readonly configDir: string;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface CodexSystemDefaultStatus {
	readonly signedIn: boolean;
	readonly authMode: AgentAccountAuthMode;
	readonly email: string | null;
	readonly planLabel: string | null;
	readonly workspaceLabel: string | null;
	readonly providerAccountId: string | null;
	readonly expiresAt: number | null;
	readonly codexHome: string;
}

export interface ManagedCodexAccountSummary {
	readonly id: string;
	readonly label: string;
	readonly email: string | null;
	readonly planLabel: string | null;
	readonly workspaceLabel: string | null;
	readonly providerAccountId: string | null;
	readonly workspaceAccountId: string | null;
	readonly signedIn: boolean;
	readonly authMode: AgentAccountAuthMode;
	readonly expiresAt: number | null;
	readonly codexHome: string;
	readonly createdAt: number;
	readonly updatedAt: number;
}

export interface WorkspaceProfileSummary {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly initials: string;
	readonly color: WorkspaceProfileColor;
	/**
	 * `null` 表示跟随全局激活账号；`"system"` 表示强制使用系统默认目录；
	 * 其余字符串指向对应的托管账号 id。
	 */
	readonly claudeAccountId: string | null;
	readonly codexAccountId: string | null;
	/** 叠加在终端与外部 Agent 启动环境上的非密钥自定义环境变量。 */
	readonly envOverrides: Readonly<Record<string, string>>;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly lastUsedAt: number;
}

export type AgentAccountSignInPhase =
	| "starting"
	| "waiting-browser"
	| "waiting-device-code"
	| "completed"
	| "cancelled"
	| "failed";

export interface AgentAccountSignInProgress {
	readonly provider: AgentAccountProvider;
	readonly accountId: string;
	readonly label: string;
	readonly phase: AgentAccountSignInPhase;
	readonly authUrl?: string;
	readonly deviceCode?: string;
	readonly message?: string;
	readonly startedAt: number;
}

export interface AgentAccountsSnapshot {
	readonly activeProfileId: string;
	readonly profiles: readonly WorkspaceProfileSummary[];
	/** 规范化目录路径 → WorkspaceProfile id。 */
	readonly workspaceBindings: Readonly<Record<string, string>>;
	/** OpenVetta 工作空间（Space）id → WorkspaceProfile id。 */
	readonly spaceBindings: Readonly<Record<string, string>>;
	readonly claude: {
		readonly activeAccountId: string;
		readonly systemDefault: ClaudeSystemDefaultStatus;
		readonly accounts: readonly ManagedClaudeAccountSummary[];
	};
	readonly codex: {
		readonly activeAccountId: string;
		readonly systemDefault: CodexSystemDefaultStatus;
		readonly accounts: readonly ManagedCodexAccountSummary[];
	};
	readonly activeSignIn: AgentAccountSignInProgress | null;
}

export type WorkspaceProfileResolutionSource = "workspace" | "space" | "active-profile" | "global";

export interface ResolvedProviderAccount {
	readonly accountId: string;
	readonly label: string;
	readonly email: string | null;
	readonly isManaged: boolean;
	readonly homeDir: string | null;
	readonly authMode: AgentAccountAuthMode;
}

export interface EffectiveWorkspaceAccountsResolution {
	readonly cwd: string;
	readonly source: WorkspaceProfileResolutionSource;
	readonly matchedWorkspacePath: string | null;
	readonly matchedSpaceId: string | null;
	readonly profile: WorkspaceProfileSummary;
	readonly claude: ResolvedProviderAccount;
	readonly codex: ResolvedProviderAccount;
	readonly envOverrides: Readonly<Record<string, string>>;
}

export interface StartClaudeSignInInput {
	readonly accountId?: string;
	readonly label?: string;
	readonly activate?: boolean;
}

export interface StartCodexSignInInput {
	readonly accountId?: string;
	readonly label?: string;
	readonly deviceAuth?: boolean;
	readonly activate?: boolean;
}

export interface ImportSystemAccountInput {
	readonly provider: AgentAccountProvider;
	readonly label?: string;
	readonly sourceDir?: string;
	readonly activate?: boolean;
}

export interface CreateWorkspaceProfileInput {
	readonly name: string;
	readonly description?: string;
	readonly color?: WorkspaceProfileColor;
	readonly claudeAccountId?: string | null;
	readonly codexAccountId?: string | null;
	readonly envOverrides?: Readonly<Record<string, string>>;
	readonly activate?: boolean;
}

export interface UpdateWorkspaceProfileInput {
	readonly id: string;
	readonly name?: string;
	readonly description?: string;
	readonly color?: WorkspaceProfileColor;
	readonly claudeAccountId?: string | null;
	readonly codexAccountId?: string | null;
	readonly envOverrides?: Readonly<Record<string, string>>;
}

export const SUBSCRIPTION_PROVIDERS = ["grok", "cursor", "agy", "codex", "claude"] as const;
export type SubscriptionProvider = (typeof SUBSCRIPTION_PROVIDERS)[number];

export interface SubscriptionWindow {
	readonly period: "weekly" | "monthly" | "fiveHour" | "daily" | "cycle";
	readonly usedPercent: number;
	readonly resetsAt: number | null;
	readonly model?: string;
}

export type SubscriptionUsage =
	| {
			readonly status: "ok";
			readonly plan: string | null;
			readonly account: string | null;
			readonly windows: readonly SubscriptionWindow[];
			readonly updatedAt: number;
	  }
	| { readonly status: "login" | "organization" | "apiKey" | "limited" | "unsupported" | "cli" | "failed" };

export const AGENT_ACCOUNTS_CHANNELS = {
	GET_SUBSCRIPTION_USAGE: "vetta:agent-accounts:get-subscription-usage",
	GET_SNAPSHOT: "vetta:agent-accounts:get-snapshot",
	REFRESH: "vetta:agent-accounts:refresh",
	RESOLVE_WORKSPACE: "vetta:agent-accounts:resolve-workspace",
	SELECT_ACCOUNT: "vetta:agent-accounts:select-account",
	RENAME_ACCOUNT: "vetta:agent-accounts:rename-account",
	REMOVE_ACCOUNT: "vetta:agent-accounts:remove-account",
	IMPORT_SYSTEM_ACCOUNT: "vetta:agent-accounts:import-system-account",
	START_CLAUDE_SIGN_IN: "vetta:agent-accounts:start-claude-sign-in",
	START_CODEX_SIGN_IN: "vetta:agent-accounts:start-codex-sign-in",
	CANCEL_SIGN_IN: "vetta:agent-accounts:cancel-sign-in",
	CREATE_PROFILE: "vetta:agent-accounts:create-profile",
	UPDATE_PROFILE: "vetta:agent-accounts:update-profile",
	DELETE_PROFILE: "vetta:agent-accounts:delete-profile",
	SELECT_PROFILE: "vetta:agent-accounts:select-profile",
	SET_WORKSPACE_BINDING: "vetta:agent-accounts:set-workspace-binding",
	SET_SPACE_BINDING: "vetta:agent-accounts:set-space-binding",
	/** main → renderer：载荷为 {@link AgentAccountsSnapshot}。 */
	CHANGED: "vetta:agent-accounts:changed",
	/** main → renderer：载荷为 {@link AgentAccountSignInProgress | null}。 */
	SIGN_IN_PROGRESS: "vetta:agent-accounts:sign-in-progress",
} as const;
