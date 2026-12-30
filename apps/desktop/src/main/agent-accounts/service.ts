import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	type AgentAccountProvider,
	type AgentAccountSignInProgress,
	type AgentAccountsSnapshot,
	type CreateWorkspaceProfileInput,
	DEFAULT_WORKSPACE_PROFILE_ID,
	type EffectiveWorkspaceAccountsResolution,
	type ImportSystemAccountInput,
	type ManagedClaudeAccountSummary,
	type ManagedCodexAccountSummary,
	type StartClaudeSignInInput,
	type StartCodexSignInInput,
	SYSTEM_AGENT_ACCOUNT_ID,
	type UpdateWorkspaceProfileInput,
} from "../../shared/agent-accounts-ipc.js";
import {
	describeClaudeManagedAccountDir,
	importClaudeLoginIntoManagedHome,
	provisionClaudeManagedHome,
	readClaudeIdentityFromDir,
	readClaudeSystemDefaultStatus,
	removeClaudeManagedHome,
	runClaudeManagedSignIn,
	type SignInSpawnFn,
} from "./claude-account.js";
import {
	describeCodexManagedAccountDir,
	importCodexLoginIntoManagedHome,
	provisionCodexManagedHome,
	readCodexIdentityFromHome,
	readCodexSystemDefaultStatus,
	removeCodexManagedHome,
	runCodexManagedSignIn,
} from "./codex-account.js";
import {
	buildLaunchEnvironmentOverlay,
	computeProfileInitials,
	type LaunchEnvironmentOverlay,
	normalizeWorkspacePath,
	resolveEffectiveAccountsForWorkspace,
	sanitizeEnvOverrides,
} from "./routing.js";
import {
	AgentAccountsStore,
	defaultManagedAccountsRoot,
	isValidManagedAccountId,
	type StoredClaudeAccount,
	type StoredCodexAccount,
	type StoredWorkspaceProfile,
} from "./store.js";

export interface AgentAccountsServiceOptions {
	readonly store?: AgentAccountsStore;
	readonly managedRoot?: string;
	readonly userHome?: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly platform?: NodeJS.Platform;
	readonly now?: () => number;
	readonly createId?: () => string;
	readonly resolveSpaceIdForCwd?: (cwd: string) => Promise<string | null> | string | null;
	readonly spawnSignInProcess?: SignInSpawnFn;
	readonly onChanged?: (snapshot: AgentAccountsSnapshot) => void;
	readonly onSignInProgress?: (progress: AgentAccountSignInProgress | null) => void;
}

function makeAccountId(prefix: AgentAccountProvider, createId: () => string): string {
	const raw = createId()
		.replace(/[^a-zA-Z0-9_-]/g, "")
		.slice(0, 12);
	return `${prefix}-${raw || Date.now().toString(36)}`;
}

function makeProfileId(createId: () => string): string {
	const raw = createId()
		.replace(/[^a-zA-Z0-9_-]/g, "")
		.slice(0, 12);
	return `profile-${raw || Date.now().toString(36)}`;
}

export class AgentAccountsService {
	private readonly store: AgentAccountsStore;
	private readonly managedRoot: string;
	private readonly userHome: string;
	private readonly env: NodeJS.ProcessEnv;
	private readonly platform: NodeJS.Platform;
	private readonly now: () => number;
	private readonly createId: () => string;
	private readonly resolveSpaceIdForCwd?: (cwd: string) => Promise<string | null> | string | null;
	private readonly spawnSignInProcess?: SignInSpawnFn;
	private readonly onChanged?: (snapshot: AgentAccountsSnapshot) => void;
	private readonly onSignInProgress?: (progress: AgentAccountSignInProgress | null) => void;

	private activeSignIn: AgentAccountSignInProgress | null = null;
	private activeSignInController: AbortController | null = null;

	constructor(options: AgentAccountsServiceOptions = {}) {
		this.now = options.now ?? Date.now;
		this.store = options.store ?? new AgentAccountsStore(undefined, this.now);
		this.managedRoot = options.managedRoot ?? defaultManagedAccountsRoot();
		this.userHome = options.userHome ?? homedir();
		this.env = options.env ?? process.env;
		this.platform = options.platform ?? process.platform;
		this.createId = options.createId ?? (() => randomUUID());
		this.resolveSpaceIdForCwd = options.resolveSpaceIdForCwd;
		this.spawnSignInProcess = options.spawnSignInProcess;
		this.onChanged = options.onChanged;
		this.onSignInProgress = options.onSignInProgress;
	}

	getSnapshot(): AgentAccountsSnapshot {
		const doc = this.store.readSync();
		const claudeSystemDefault = readClaudeSystemDefaultStatus({ userHome: this.userHome, env: this.env });
		const codexSystemDefault = readCodexSystemDefaultStatus({ userHome: this.userHome, env: this.env });

		const claudeAccounts: ManagedClaudeAccountSummary[] = doc.claudeAccounts.map((account) => {
			const { homeDir } = describeClaudeManagedAccountDir(this.managedRoot, account.id);
			const live = readClaudeIdentityFromDir(homeDir, { userHome: this.userHome });
			return {
				id: account.id,
				label: account.label,
				email: live.email ?? account.email,
				organizationName: live.organizationName ?? account.organizationName,
				organizationUuid: live.organizationUuid ?? account.organizationUuid,
				accountUuid: live.accountUuid ?? account.accountUuid,
				signedIn: live.signedIn,
				authMode: live.authMode,
				configDir: homeDir,
				createdAt: account.createdAt,
				updatedAt: account.updatedAt,
			};
		});

		const codexAccounts: ManagedCodexAccountSummary[] = doc.codexAccounts.map((account) => {
			const { homeDir } = describeCodexManagedAccountDir(this.managedRoot, account.id);
			const live = readCodexIdentityFromHome(homeDir);
			return {
				id: account.id,
				label: account.label,
				email: live.email ?? account.email,
				planLabel: live.planLabel ?? account.planLabel,
				workspaceLabel: live.workspaceLabel ?? account.workspaceLabel,
				providerAccountId: live.providerAccountId ?? account.providerAccountId,
				workspaceAccountId: live.workspaceAccountId ?? account.workspaceAccountId,
				signedIn: live.signedIn,
				authMode: live.authMode,
				expiresAt: live.expiresAt ?? account.expiresAt,
				codexHome: homeDir,
				createdAt: account.createdAt,
				updatedAt: account.updatedAt,
			};
		});

		return {
			activeProfileId: doc.activeProfileId,
			profiles: doc.profiles,
			workspaceBindings: doc.workspaceBindings,
			spaceBindings: doc.spaceBindings,
			claude: {
				activeAccountId: doc.activeClaudeAccountId,
				systemDefault: claudeSystemDefault,
				accounts: claudeAccounts,
			},
			codex: {
				activeAccountId: doc.activeCodexAccountId,
				systemDefault: codexSystemDefault,
				accounts: codexAccounts,
			},
			activeSignIn: this.activeSignIn,
		};
	}

	async refresh(): Promise<AgentAccountsSnapshot> {
		this.store.invalidateCache();
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async resolveForWorkspace(
		cwd: string,
		explicitSpaceId?: string | null,
	): Promise<EffectiveWorkspaceAccountsResolution> {
		const doc = this.store.readSync();
		const spaceId =
			explicitSpaceId !== undefined
				? explicitSpaceId
				: this.resolveSpaceIdForCwd
					? await this.resolveSpaceIdForCwd(cwd)
					: null;
		const claudeSystemDefault = readClaudeSystemDefaultStatus({ userHome: this.userHome, env: this.env });
		const codexSystemDefault = readCodexSystemDefaultStatus({ userHome: this.userHome, env: this.env });
		return resolveEffectiveAccountsForWorkspace({
			document: doc,
			cwd,
			spaceId,
			claudeHomeForAccount: (id) => describeClaudeManagedAccountDir(this.managedRoot, id).homeDir,
			codexHomeForAccount: (id) => describeCodexManagedAccountDir(this.managedRoot, id).homeDir,
			claudeSystemDefault,
			codexSystemDefault,
			claudeAuthModeForAccount: (id) => {
				const { homeDir } = describeClaudeManagedAccountDir(this.managedRoot, id);
				return readClaudeIdentityFromDir(homeDir, { userHome: this.userHome }).authMode;
			},
			codexAuthModeForAccount: (id) => {
				const { homeDir } = describeCodexManagedAccountDir(this.managedRoot, id);
				return readCodexIdentityFromHome(homeDir).authMode;
			},
			platform: this.platform,
		});
	}

	async resolveLaunchOverlay(cwd: string, explicitSpaceId?: string | null): Promise<LaunchEnvironmentOverlay> {
		const resolution = await this.resolveForWorkspace(cwd, explicitSpaceId);
		return buildLaunchEnvironmentOverlay(resolution);
	}

	/**
	 * 返回指定外部 Agent 在指定工作区下对应的会话根目录（优先采用解析后的托管目录）。
	 */
	async resolveExternalSessionsRoot(agentId: string, cwd: string): Promise<string | null> {
		if (agentId !== "claude-code" && agentId !== "codex") return null;
		const resolution = await this.resolveForWorkspace(cwd);
		if (agentId === "claude-code" && resolution.claude.isManaged && resolution.claude.homeDir) {
			return join(resolution.claude.homeDir, "projects");
		}
		if (agentId === "codex" && resolution.codex.isManaged && resolution.codex.homeDir) {
			return join(resolution.codex.homeDir, "sessions");
		}
		return null;
	}

	async selectActiveAccount(provider: AgentAccountProvider, accountId: string): Promise<AgentAccountsSnapshot> {
		const doc = this.store.readSync();
		if (accountId !== SYSTEM_AGENT_ACCOUNT_ID) {
			const exists =
				provider === "claude"
					? doc.claudeAccounts.some((item) => item.id === accountId)
					: doc.codexAccounts.some((item) => item.id === accountId);
			if (!exists) {
				throw new Error(`Unknown ${provider} account: ${accountId}`);
			}
			// 切换前确保托管目录及其非凭证镜像配置最新就绪。
			if (provider === "claude") {
				provisionClaudeManagedHome({ managedRoot: this.managedRoot, accountId, userHome: this.userHome });
			} else {
				provisionCodexManagedHome({ managedRoot: this.managedRoot, accountId, userHome: this.userHome });
			}
		}

		await this.store.update((current) =>
			provider === "claude"
				? { ...current, activeClaudeAccountId: accountId }
				: { ...current, activeCodexAccountId: accountId },
		);
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async renameAccount(
		provider: AgentAccountProvider,
		accountId: string,
		label: string,
	): Promise<AgentAccountsSnapshot> {
		const trimmed = label.trim();
		if (!trimmed) throw new Error("Account name cannot be empty.");
		const timestamp = this.now();
		let found = false;
		await this.store.update((current) => {
			if (provider === "claude") {
				const claudeAccounts = current.claudeAccounts.map((item) => {
					if (item.id !== accountId) return item;
					found = true;
					return { ...item, label: trimmed, updatedAt: timestamp };
				});
				return { ...current, claudeAccounts };
			}
			const codexAccounts = current.codexAccounts.map((item) => {
				if (item.id !== accountId) return item;
				found = true;
				return { ...item, label: trimmed, updatedAt: timestamp };
			});
			return { ...current, codexAccounts };
		});
		if (!found) throw new Error(`Unknown ${provider} account: ${accountId}`);
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async removeAccount(provider: AgentAccountProvider, accountId: string): Promise<AgentAccountsSnapshot> {
		if (!isValidManagedAccountId(accountId)) {
			throw new Error("Cannot remove the system default account.");
		}
		if (this.activeSignIn?.provider === provider && this.activeSignIn.accountId === accountId) {
			this.cancelSignIn();
		}

		await this.store.update((current) => {
			if (provider === "claude") {
				const claudeAccounts = current.claudeAccounts.filter((item) => item.id !== accountId);
				const profiles = current.profiles.map((profile) =>
					profile.claudeAccountId === accountId ? { ...profile, claudeAccountId: null } : profile,
				);
				return {
					...current,
					activeClaudeAccountId:
						current.activeClaudeAccountId === accountId ? SYSTEM_AGENT_ACCOUNT_ID : current.activeClaudeAccountId,
					claudeAccounts,
					profiles,
				};
			}
			const codexAccounts = current.codexAccounts.filter((item) => item.id !== accountId);
			const profiles = current.profiles.map((profile) =>
				profile.codexAccountId === accountId ? { ...profile, codexAccountId: null } : profile,
			);
			return {
				...current,
				activeCodexAccountId:
					current.activeCodexAccountId === accountId ? SYSTEM_AGENT_ACCOUNT_ID : current.activeCodexAccountId,
				codexAccounts,
				profiles,
			};
		});

		try {
			if (provider === "claude") {
				removeClaudeManagedHome(this.managedRoot, accountId);
			} else {
				removeCodexManagedHome(this.managedRoot, accountId);
			}
		} catch {
			// 若目录已手工删除或从未落盘，不影响记录清理。
		}

		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async importSystemAccount(input: ImportSystemAccountInput): Promise<{
		readonly accountId: string;
		readonly snapshot: AgentAccountsSnapshot;
	}> {
		const timestamp = this.now();
		const accountId = makeAccountId(input.provider, this.createId);

		if (input.provider === "claude") {
			const homeDir = provisionClaudeManagedHome({
				managedRoot: this.managedRoot,
				accountId,
				userHome: this.userHome,
			});
			try {
				const identity = importClaudeLoginIntoManagedHome({
					sourceDir: input.sourceDir,
					targetHomeDir: homeDir,
					userHome: this.userHome,
				});
				const label =
					input.label?.trim() || identity.email || identity.organizationName || `Claude ${accountId.slice(-4)}`;
				const record: StoredClaudeAccount = {
					id: accountId,
					label,
					email: identity.email,
					organizationName: identity.organizationName,
					organizationUuid: identity.organizationUuid,
					accountUuid: identity.accountUuid,
					createdAt: timestamp,
					updatedAt: timestamp,
				};
				await this.store.update((current) => ({
					...current,
					claudeAccounts: [...current.claudeAccounts, record],
					activeClaudeAccountId: input.activate ? accountId : current.activeClaudeAccountId,
				}));
			} catch (error) {
				try {
					removeClaudeManagedHome(this.managedRoot, accountId);
				} catch {
					// Ignore cleanup failure.
				}
				throw error;
			}
		} else {
			const homeDir = provisionCodexManagedHome({
				managedRoot: this.managedRoot,
				accountId,
				userHome: this.userHome,
			});
			try {
				const identity = importCodexLoginIntoManagedHome({
					sourceHome: input.sourceDir,
					targetHomeDir: homeDir,
					userHome: this.userHome,
				});
				const label =
					input.label?.trim() || identity.email || identity.workspaceLabel || `Codex ${accountId.slice(-4)}`;
				const record: StoredCodexAccount = {
					id: accountId,
					label,
					email: identity.email,
					planLabel: identity.planLabel,
					workspaceLabel: identity.workspaceLabel,
					providerAccountId: identity.providerAccountId,
					workspaceAccountId: identity.workspaceAccountId,
					expiresAt: identity.expiresAt,
					createdAt: timestamp,
					updatedAt: timestamp,
				};
				await this.store.update((current) => ({
					...current,
					codexAccounts: [...current.codexAccounts, record],
					activeCodexAccountId: input.activate ? accountId : current.activeCodexAccountId,
				}));
			} catch (error) {
				try {
					removeCodexManagedHome(this.managedRoot, accountId);
				} catch {
					// Ignore cleanup failure.
				}
				throw error;
			}
		}

		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return { accountId, snapshot };
	}

	async startClaudeSignIn(input: StartClaudeSignInInput = {}): Promise<{
		readonly accountId: string;
		readonly snapshot: AgentAccountsSnapshot;
	}> {
		if (this.activeSignInController) {
			throw new Error("Another account sign-in is already in progress.");
		}
		const existing = input.accountId
			? this.store.readSync().claudeAccounts.find((item) => item.id === input.accountId)
			: undefined;
		if (input.accountId && !existing) {
			throw new Error(`Unknown Claude account: ${input.accountId}`);
		}

		const accountId = existing?.id ?? makeAccountId("claude", this.createId);
		const label = input.label?.trim() || existing?.label || `Claude ${accountId.slice(-4)}`;
		const isNewAccount = !existing;
		const homeDir = provisionClaudeManagedHome({
			managedRoot: this.managedRoot,
			accountId,
			userHome: this.userHome,
		});

		const controller = new AbortController();
		this.activeSignInController = controller;
		const startedAt = this.now();
		this.publishSignInProgress({
			provider: "claude",
			accountId,
			label,
			phase: "starting",
			startedAt,
		});

		try {
			await runClaudeManagedSignIn({
				managedHomeDir: homeDir,
				baseEnv: this.env,
				signal: controller.signal,
				spawnProcess: this.spawnSignInProcess,
				onAuthUrl: (authUrl) => {
					this.publishSignInProgress({
						provider: "claude",
						accountId,
						label,
						phase: "waiting-browser",
						authUrl,
						startedAt,
					});
				},
			});

			const identity = readClaudeIdentityFromDir(homeDir, { userHome: this.userHome });
			const timestamp = this.now();
			const resolvedLabel = input.label?.trim() || existing?.label || identity.email || label;

			await this.store.update((current) => {
				const already = current.claudeAccounts.some((item) => item.id === accountId);
				const record: StoredClaudeAccount = {
					id: accountId,
					label: resolvedLabel,
					email: identity.email,
					organizationName: identity.organizationName,
					organizationUuid: identity.organizationUuid,
					accountUuid: identity.accountUuid,
					createdAt: existing?.createdAt ?? timestamp,
					updatedAt: timestamp,
				};
				const claudeAccounts = already
					? current.claudeAccounts.map((item) => (item.id === accountId ? record : item))
					: [...current.claudeAccounts, record];
				return {
					...current,
					claudeAccounts,
					activeClaudeAccountId: input.activate ? accountId : current.activeClaudeAccountId,
				};
			});

			this.activeSignInController = null;
			this.publishSignInProgress(null);
			const snapshot = this.getSnapshot();
			this.emitChanged(snapshot);
			return { accountId, snapshot };
		} catch (error) {
			this.activeSignInController = null;
			if (isNewAccount) {
				try {
					removeClaudeManagedHome(this.managedRoot, accountId);
				} catch {
					// Ignore cleanup failure.
				}
			}
			const cancelled = controller.signal.aborted;
			this.publishSignInProgress({
				provider: "claude",
				accountId,
				label,
				phase: cancelled ? "cancelled" : "failed",
				message: error instanceof Error ? error.message : String(error),
				startedAt,
			});
			this.activeSignIn = null;
			throw error;
		}
	}

	async startCodexSignIn(input: StartCodexSignInInput = {}): Promise<{
		readonly accountId: string;
		readonly snapshot: AgentAccountsSnapshot;
	}> {
		if (this.activeSignInController) {
			throw new Error("Another account sign-in is already in progress.");
		}
		const existing = input.accountId
			? this.store.readSync().codexAccounts.find((item) => item.id === input.accountId)
			: undefined;
		if (input.accountId && !existing) {
			throw new Error(`Unknown Codex account: ${input.accountId}`);
		}

		const accountId = existing?.id ?? makeAccountId("codex", this.createId);
		const label = input.label?.trim() || existing?.label || `Codex ${accountId.slice(-4)}`;
		const isNewAccount = !existing;
		const homeDir = provisionCodexManagedHome({
			managedRoot: this.managedRoot,
			accountId,
			userHome: this.userHome,
		});

		const controller = new AbortController();
		this.activeSignInController = controller;
		const startedAt = this.now();
		let currentUrl: string | undefined;
		let currentCode: string | undefined;
		this.publishSignInProgress({
			provider: "codex",
			accountId,
			label,
			phase: input.deviceAuth ? "waiting-device-code" : "starting",
			startedAt,
		});

		try {
			await runCodexManagedSignIn({
				managedHomeDir: homeDir,
				deviceAuth: input.deviceAuth,
				baseEnv: this.env,
				signal: controller.signal,
				spawnProcess: this.spawnSignInProcess,
				onAuthUrl: (authUrl) => {
					currentUrl = authUrl;
					this.publishSignInProgress({
						provider: "codex",
						accountId,
						label,
						phase: input.deviceAuth ? "waiting-device-code" : "waiting-browser",
						authUrl: currentUrl,
						...(currentCode ? { deviceCode: currentCode } : {}),
						startedAt,
					});
				},
				onDeviceCode: (deviceCode) => {
					currentCode = deviceCode;
					this.publishSignInProgress({
						provider: "codex",
						accountId,
						label,
						phase: "waiting-device-code",
						...(currentUrl ? { authUrl: currentUrl } : {}),
						deviceCode: currentCode,
						startedAt,
					});
				},
			});

			const identity = readCodexIdentityFromHome(homeDir);
			const timestamp = this.now();
			const resolvedLabel = input.label?.trim() || existing?.label || identity.email || label;

			await this.store.update((current) => {
				const already = current.codexAccounts.some((item) => item.id === accountId);
				const record: StoredCodexAccount = {
					id: accountId,
					label: resolvedLabel,
					email: identity.email,
					planLabel: identity.planLabel,
					workspaceLabel: identity.workspaceLabel,
					providerAccountId: identity.providerAccountId,
					workspaceAccountId: identity.workspaceAccountId,
					expiresAt: identity.expiresAt,
					createdAt: existing?.createdAt ?? timestamp,
					updatedAt: timestamp,
				};
				const codexAccounts = already
					? current.codexAccounts.map((item) => (item.id === accountId ? record : item))
					: [...current.codexAccounts, record];
				return {
					...current,
					codexAccounts,
					activeCodexAccountId: input.activate ? accountId : current.activeCodexAccountId,
				};
			});

			this.activeSignInController = null;
			this.publishSignInProgress(null);
			const snapshot = this.getSnapshot();
			this.emitChanged(snapshot);
			return { accountId, snapshot };
		} catch (error) {
			this.activeSignInController = null;
			if (isNewAccount) {
				try {
					removeCodexManagedHome(this.managedRoot, accountId);
				} catch {
					// Ignore cleanup failure.
				}
			}
			const cancelled = controller.signal.aborted;
			this.publishSignInProgress({
				provider: "codex",
				accountId,
				label,
				phase: cancelled ? "cancelled" : "failed",
				message: error instanceof Error ? error.message : String(error),
				startedAt,
			});
			this.activeSignIn = null;
			throw error;
		}
	}

	cancelSignIn(): boolean {
		if (!this.activeSignInController) return false;
		this.activeSignInController.abort();
		return true;
	}

	async createProfile(input: CreateWorkspaceProfileInput): Promise<{
		readonly profileId: string;
		readonly snapshot: AgentAccountsSnapshot;
	}> {
		const name = input.name.trim();
		if (!name) throw new Error("Workspace profile name cannot be empty.");
		const timestamp = this.now();
		const profileId = makeProfileId(this.createId);

		await this.store.update((current) => {
			const profile: StoredWorkspaceProfile = {
				id: profileId,
				name,
				description: input.description?.trim().slice(0, 200) ?? "",
				initials: computeProfileInitials(name),
				color: input.color ?? "primary",
				claudeAccountId: input.claudeAccountId ?? null,
				codexAccountId: input.codexAccountId ?? null,
				envOverrides: sanitizeEnvOverrides(input.envOverrides),
				createdAt: timestamp,
				updatedAt: timestamp,
				lastUsedAt: timestamp,
			};
			return {
				...current,
				profiles: [...current.profiles, profile],
				activeProfileId: input.activate ? profileId : current.activeProfileId,
			};
		});

		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return { profileId, snapshot };
	}

	async updateProfile(input: UpdateWorkspaceProfileInput): Promise<AgentAccountsSnapshot> {
		const timestamp = this.now();
		let found = false;
		await this.store.update((current) => {
			const profiles = current.profiles.map((profile) => {
				if (profile.id !== input.id) return profile;
				found = true;
				const nextName = input.name !== undefined ? input.name.trim() : profile.name;
				if (!nextName) throw new Error("Workspace profile name cannot be empty.");
				return {
					...profile,
					name: nextName,
					description:
						input.description !== undefined ? input.description.trim().slice(0, 200) : profile.description,
					initials: computeProfileInitials(nextName),
					color: input.color ?? profile.color,
					claudeAccountId: input.claudeAccountId !== undefined ? input.claudeAccountId : profile.claudeAccountId,
					codexAccountId: input.codexAccountId !== undefined ? input.codexAccountId : profile.codexAccountId,
					envOverrides:
						input.envOverrides !== undefined ? sanitizeEnvOverrides(input.envOverrides) : profile.envOverrides,
					updatedAt: timestamp,
				};
			});
			return { ...current, profiles };
		});
		if (!found) throw new Error(`Unknown workspace profile: ${input.id}`);
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async deleteProfile(profileId: string): Promise<AgentAccountsSnapshot> {
		if (profileId === DEFAULT_WORKSPACE_PROFILE_ID) {
			throw new Error("The default workspace profile cannot be deleted.");
		}
		await this.store.update((current) => {
			const profiles = current.profiles.filter((profile) => profile.id !== profileId);
			const workspaceBindings: Record<string, string> = {};
			for (const [path, boundId] of Object.entries(current.workspaceBindings)) {
				if (boundId !== profileId) workspaceBindings[path] = boundId;
			}
			const spaceBindings: Record<string, string> = {};
			for (const [spaceId, boundId] of Object.entries(current.spaceBindings)) {
				if (boundId !== profileId) spaceBindings[spaceId] = boundId;
			}
			return {
				...current,
				activeProfileId:
					current.activeProfileId === profileId ? DEFAULT_WORKSPACE_PROFILE_ID : current.activeProfileId,
				profiles,
				workspaceBindings,
				spaceBindings,
			};
		});
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async selectActiveProfile(profileId: string): Promise<AgentAccountsSnapshot> {
		const timestamp = this.now();
		let found = false;
		await this.store.update((current) => {
			const profiles = current.profiles.map((profile) => {
				if (profile.id !== profileId) return profile;
				found = true;
				return { ...profile, lastUsedAt: timestamp };
			});
			return {
				...current,
				activeProfileId: found ? profileId : current.activeProfileId,
				profiles,
			};
		});
		if (!found) throw new Error(`Unknown workspace profile: ${profileId}`);
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async setWorkspaceBinding(workspacePath: string, profileId: string | null): Promise<AgentAccountsSnapshot> {
		const normalized = normalizeWorkspacePath(workspacePath, this.platform);
		if (!normalized) throw new Error("Workspace path cannot be empty.");
		await this.store.update((current) => {
			if (profileId !== null && !current.profiles.some((profile) => profile.id === profileId)) {
				throw new Error(`Unknown workspace profile: ${profileId}`);
			}
			const workspaceBindings = { ...current.workspaceBindings };
			if (profileId === null) {
				delete workspaceBindings[normalized];
			} else {
				workspaceBindings[normalized] = profileId;
			}
			return { ...current, workspaceBindings };
		});
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	async setSpaceBinding(spaceId: string, profileId: string | null): Promise<AgentAccountsSnapshot> {
		const trimmed = spaceId.trim();
		if (!trimmed) throw new Error("Space id cannot be empty.");
		await this.store.update((current) => {
			if (profileId !== null && !current.profiles.some((profile) => profile.id === profileId)) {
				throw new Error(`Unknown workspace profile: ${profileId}`);
			}
			const spaceBindings = { ...current.spaceBindings };
			if (profileId === null) {
				delete spaceBindings[trimmed];
			} else {
				spaceBindings[trimmed] = profileId;
			}
			return { ...current, spaceBindings };
		});
		const snapshot = this.getSnapshot();
		this.emitChanged(snapshot);
		return snapshot;
	}

	private emitChanged(snapshot: AgentAccountsSnapshot): void {
		this.onChanged?.(snapshot);
	}

	private publishSignInProgress(progress: AgentAccountSignInProgress | null): void {
		this.activeSignIn = progress;
		this.onSignInProgress?.(progress);
	}
}
