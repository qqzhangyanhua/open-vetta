import type {
	AgentAccountProvider,
	AgentAccountSignInProgress,
	AgentAccountsSnapshot,
	CreateWorkspaceProfileInput,
	EffectiveWorkspaceAccountsResolution,
	ImportSystemAccountInput,
	StartClaudeSignInInput,
	StartCodexSignInInput,
	SubscriptionProvider,
	SubscriptionUsage,
	UpdateWorkspaceProfileInput,
} from "../../shared/agent-accounts-ipc.js";

export type {
	AgentAccountAuthMode,
	AgentAccountProvider,
	AgentAccountSignInPhase,
	AgentAccountSignInProgress,
	AgentAccountsSnapshot,
	ClaudeSystemDefaultStatus,
	CodexSystemDefaultStatus,
	CreateWorkspaceProfileInput,
	EffectiveWorkspaceAccountsResolution,
	ImportSystemAccountInput,
	ManagedClaudeAccountSummary,
	ManagedCodexAccountSummary,
	ResolvedProviderAccount,
	StartClaudeSignInInput,
	StartCodexSignInInput,
	UpdateWorkspaceProfileInput,
	WorkspaceProfileColor,
	WorkspaceProfileResolutionSource,
	WorkspaceProfileSummary,
} from "../../shared/agent-accounts-ipc.js";

export interface DesktopAgentAccountsApi {
	getSubscriptionUsage(
		provider: SubscriptionProvider,
		cwd: string | null,
		spaceId: string,
	): Promise<SubscriptionUsage>;
	getSnapshot(): Promise<AgentAccountsSnapshot>;
	refresh(): Promise<AgentAccountsSnapshot>;
	resolveForWorkspace(cwd: string, spaceId?: string | null): Promise<EffectiveWorkspaceAccountsResolution>;
	selectAccount(provider: AgentAccountProvider, accountId: string): Promise<AgentAccountsSnapshot>;
	renameAccount(provider: AgentAccountProvider, accountId: string, label: string): Promise<AgentAccountsSnapshot>;
	removeAccount(provider: AgentAccountProvider, accountId: string): Promise<AgentAccountsSnapshot>;
	importSystemAccount(
		input: ImportSystemAccountInput,
	): Promise<{ readonly accountId: string; readonly snapshot: AgentAccountsSnapshot }>;
	startClaudeSignIn(
		input?: StartClaudeSignInInput,
	): Promise<{ readonly accountId: string; readonly snapshot: AgentAccountsSnapshot }>;
	startCodexSignIn(
		input?: StartCodexSignInInput,
	): Promise<{ readonly accountId: string; readonly snapshot: AgentAccountsSnapshot }>;
	cancelSignIn(): Promise<boolean>;
	createProfile(
		input: CreateWorkspaceProfileInput,
	): Promise<{ readonly profileId: string; readonly snapshot: AgentAccountsSnapshot }>;
	updateProfile(input: UpdateWorkspaceProfileInput): Promise<AgentAccountsSnapshot>;
	deleteProfile(profileId: string): Promise<AgentAccountsSnapshot>;
	selectProfile(profileId: string): Promise<AgentAccountsSnapshot>;
	setWorkspaceBinding(workspacePath: string, profileId: string | null): Promise<AgentAccountsSnapshot>;
	setSpaceBinding(spaceId: string, profileId: string | null): Promise<AgentAccountsSnapshot>;
	onChanged(listener: (snapshot: AgentAccountsSnapshot) => void): () => void;
	onSignInProgress(listener: (progress: AgentAccountSignInProgress | null) => void): () => void;
}
