import type {
	AgentAccountProvider,
	AgentAccountSignInProgress,
	AgentAccountsSnapshot,
	WorkspaceProfileColor,
	WorkspaceProfileSummary,
} from "@preload/api-types/agent-accounts";
import { projectDisplayName, projectsAtom } from "@shared/store/atoms";
import { spacesAtom } from "@shared/store/spaces";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_WORKSPACE_PROFILE_ID, SYSTEM_AGENT_ACCOUNT_ID } from "@/shared/agent-accounts-ipc";

export interface ProfileEditorState {
	readonly mode: "create" | "edit";
	readonly id?: string;
	readonly name: string;
	readonly description: string;
	readonly color: WorkspaceProfileColor;
	/** `""` 表示跟随全局激活账号；`"system"` 表示系统默认；其余为托管账号 id。 */
	readonly claudeAccountId: string;
	readonly codexAccountId: string;
	readonly envText: string;
}

export interface RenameAccountState {
	readonly provider: AgentAccountProvider;
	readonly accountId: string;
	readonly label: string;
}

export interface BindingProjectItem {
	readonly path: string;
	readonly name: string;
	readonly boundProfileId: string;
}

export interface BindingSpaceItem {
	readonly id: string;
	readonly name: string;
	readonly boundProfileId: string;
}

export interface CustomPathBindingItem {
	readonly path: string;
	readonly profileId: string;
}

export interface AgentAccountsSettingsLabels {
	readonly title: string;
	readonly description: string;
	readonly loading: string;
	readonly refresh: string;
	readonly newProfile: string;
	readonly active: string;
	readonly use: string;
	readonly systemDefault: string;
	readonly followGlobal: string;
	readonly signedIn: string;
	readonly signedOut: string;
	readonly apiKeyMode: string;
	readonly oauthMode: string;
	readonly defaultProfileName: string;
	readonly profilesHint: string;
	readonly profileEdit: string;
	readonly profileDelete: string;
	readonly profileEnvCount: (count: number) => string;
	readonly profileClaudeLabel: string;
	readonly profileCodexLabel: string;
	readonly profileDialogCreateTitle: string;
	readonly profileDialogEditTitle: string;
	readonly profileDialogDescription: string;
	readonly profileFieldName: string;
	readonly profileFieldNamePlaceholder: string;
	readonly profileFieldDesc: string;
	readonly profileFieldDescPlaceholder: string;
	readonly profileFieldColor: string;
	readonly profileFieldClaude: string;
	readonly profileFieldCodex: string;
	readonly profileFieldEnv: string;
	readonly profileFieldEnvPlaceholder: string;
	readonly profileSave: string;
	readonly cancel: string;
	readonly bindingsTitle: string;
	readonly bindingsHint: string;
	readonly bindingsProjects: string;
	readonly bindingsSpaces: string;
	readonly bindingsFollowActive: string;
	readonly bindingsCustomPathPlaceholder: string;
	readonly bindingsAddPath: string;
	readonly bindingsRemove: string;
	readonly bindingsEmptyProjects: string;
	readonly claudeDescription: string;
	readonly claudeSignIn: string;
	readonly claudeImportSystem: string;
	readonly claudeEmpty: string;
	readonly codexDescription: string;
	readonly codexSignIn: string;
	readonly codexDeviceSignIn: string;
	readonly codexImportSystem: string;
	readonly codexEmpty: string;
	readonly accountReauth: string;
	readonly accountRename: string;
	readonly accountRemove: string;
	readonly renameDialogTitle: string;
	readonly renameFieldLabel: string;
	readonly renameSave: string;
	readonly signInBannerTitle: (provider: string, label: string) => string;
	readonly signInWaitingBrowser: string;
	readonly signInWaitingDevice: string;
	readonly signInStarting: string;
	readonly signInCopyUrl: string;
	readonly signInOpenUrl: string;
	readonly signInCopyCode: string;
	readonly signInCopied: string;
	readonly signInCancel: string;
	readonly colors: Readonly<Record<WorkspaceProfileColor, string>>;
}

export interface AgentAccountsSettingsModel {
	readonly loading: boolean;
	readonly busy: boolean;
	readonly snapshot: AgentAccountsSnapshot | null;
	readonly signInProgress: AgentAccountSignInProgress | null;
	readonly feedback: { readonly tone: "success" | "error"; readonly text: string } | null;
	readonly copiedKey: string | null;
	readonly profileEditor: ProfileEditorState | null;
	readonly renameEditor: RenameAccountState | null;
	readonly customBindPath: string;
	readonly customBindProfileId: string;
	readonly projectBindings: readonly BindingProjectItem[];
	readonly spaceBindings: readonly BindingSpaceItem[];
	readonly customBindings: readonly CustomPathBindingItem[];
	readonly labels: AgentAccountsSettingsLabels;
	readonly actions: {
		readonly refresh: () => Promise<void>;
		readonly selectProfile: (profileId: string) => Promise<void>;
		readonly openCreateProfile: () => void;
		readonly openEditProfile: (profile: WorkspaceProfileSummary) => void;
		readonly updateProfileEditor: (patch: Partial<ProfileEditorState>) => void;
		readonly closeProfileEditor: () => void;
		readonly saveProfile: () => Promise<void>;
		readonly deleteProfile: (profileId: string) => Promise<void>;
		readonly setWorkspaceBinding: (path: string, profileId: string | null) => Promise<void>;
		readonly setSpaceBinding: (spaceId: string, profileId: string | null) => Promise<void>;
		readonly setCustomBindPath: (path: string) => void;
		readonly setCustomBindProfileId: (profileId: string) => void;
		readonly addCustomWorkspaceBinding: () => Promise<void>;
		readonly selectAccount: (provider: AgentAccountProvider, accountId: string) => Promise<void>;
		readonly importSystemAccount: (provider: AgentAccountProvider) => Promise<void>;
		readonly startClaudeSignIn: (accountId?: string) => Promise<void>;
		readonly startCodexSignIn: (options?: { accountId?: string; deviceAuth?: boolean }) => Promise<void>;
		readonly cancelSignIn: () => Promise<void>;
		readonly openRenameAccount: (provider: AgentAccountProvider, accountId: string, label: string) => void;
		readonly updateRenameLabel: (label: string) => void;
		readonly closeRenameAccount: () => void;
		readonly saveRenameAccount: () => Promise<void>;
		readonly removeAccount: (provider: AgentAccountProvider, accountId: string) => Promise<void>;
		readonly copyText: (key: string, text: string) => Promise<void>;
		readonly openExternalUrl: (url: string) => void;
		readonly dismissFeedback: () => void;
	};
}

export function formatEnvOverridesToText(env: Readonly<Record<string, string>>): string {
	return Object.entries(env)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([key, value]) => `${key}=${value}`)
		.join("\n");
}

export function parseEnvOverridesText(text: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eqIndex = line.indexOf("=");
		if (eqIndex <= 0) continue;
		const key = line.slice(0, eqIndex).trim();
		const value = line.slice(eqIndex + 1).trim();
		if (key) result[key] = value;
	}
	return result;
}

function normalizePathKey(rawPath: string): string {
	const normalized = rawPath.trim().replace(/\\/g, "/");
	return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

export function useAgentAccountsSettingsModel(): AgentAccountsSettingsModel {
	const { t } = useTranslation("settings");
	const projects = useAtomValue(projectsAtom);
	const spaceState = useAtomValue(spacesAtom);

	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [snapshot, setSnapshot] = useState<AgentAccountsSnapshot | null>(null);
	const [signInProgress, setSignInProgress] = useState<AgentAccountSignInProgress | null>(null);
	const [feedback, setFeedback] = useState<{ readonly tone: "success" | "error"; readonly text: string } | null>(null);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const [profileEditor, setProfileEditor] = useState<ProfileEditorState | null>(null);
	const [renameEditor, setRenameEditor] = useState<RenameAccountState | null>(null);
	const [customBindPath, setCustomBindPath] = useState("");
	const [customBindProfileId, setCustomBindProfileId] = useState(DEFAULT_WORKSPACE_PROFILE_ID);

	const errorMessage = useCallback(
		(error: unknown): string => {
			if (error instanceof Error && error.message.trim().length > 0) return error.message;
			return t("agentAccounts.actionErrorFallback");
		},
		[t],
	);
	const errorMessageRef = useRef(errorMessage);
	errorMessageRef.current = errorMessage;

	useEffect(() => {
		const api = window.vetta?.agentAccounts;
		if (!api) {
			setLoading(false);
			return;
		}
		let cancelled = false;
		void api
			.getSnapshot()
			.then((next) => {
				if (cancelled) return;
				setSnapshot(next);
				setSignInProgress(next.activeSignIn);
				setCustomBindProfileId(next.activeProfileId);
			})
			.catch((error) => {
				if (!cancelled) setFeedback({ tone: "error", text: errorMessageRef.current(error) });
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});

		const offChanged = api.onChanged((next) => {
			setSnapshot(next);
			if (next.activeSignIn !== undefined) {
				setSignInProgress(next.activeSignIn);
			}
		});
		const offProgress = api.onSignInProgress((progress) => {
			if (progress && (progress.phase === "cancelled" || progress.phase === "failed")) {
				setSignInProgress(null);
				if (progress.message) {
					setFeedback({ tone: "error", text: progress.message });
				}
				return;
			}
			setSignInProgress(progress);
		});
		return () => {
			cancelled = true;
			offChanged();
			offProgress();
		};
	}, []);

	const runMutation = useCallback(
		async <T>(action: () => Promise<T>, onSuccess?: (result: T) => void): Promise<void> => {
			setBusy(true);
			setFeedback(null);
			try {
				const result = await action();
				onSuccess?.(result);
			} catch (error) {
				setFeedback({ tone: "error", text: errorMessage(error) });
			} finally {
				setBusy(false);
			}
		},
		[errorMessage],
	);

	const labels: AgentAccountsSettingsLabels = useMemo(
		() => ({
			title: t("agentAccounts.title"),
			description: t("agentAccounts.description"),
			loading: t("agentAccounts.loading"),
			refresh: t("agentAccounts.refresh"),
			newProfile: t("agentAccounts.newProfile"),
			active: t("agentAccounts.active"),
			use: t("agentAccounts.use"),
			systemDefault: t("agentAccounts.systemDefault"),
			followGlobal: t("agentAccounts.followGlobal"),
			signedIn: t("agentAccounts.signedIn"),
			signedOut: t("agentAccounts.signedOut"),
			apiKeyMode: t("agentAccounts.apiKeyMode"),
			oauthMode: t("agentAccounts.oauthMode"),
			defaultProfileName: t("agentAccounts.defaultProfileName"),
			profilesHint: t("agentAccounts.profilesHint"),
			profileEdit: t("agentAccounts.profileEdit"),
			profileDelete: t("agentAccounts.profileDelete"),
			profileEnvCount: (count: number) => t("agentAccounts.profileEnvCount", { count }),
			profileClaudeLabel: t("agentAccounts.profileClaudeLabel"),
			profileCodexLabel: t("agentAccounts.profileCodexLabel"),
			profileDialogCreateTitle: t("agentAccounts.profileDialogCreateTitle"),
			profileDialogEditTitle: t("agentAccounts.profileDialogEditTitle"),
			profileDialogDescription: t("agentAccounts.profileDialogDescription"),
			profileFieldName: t("agentAccounts.profileFieldName"),
			profileFieldNamePlaceholder: t("agentAccounts.profileFieldNamePlaceholder"),
			profileFieldDesc: t("agentAccounts.profileFieldDesc"),
			profileFieldDescPlaceholder: t("agentAccounts.profileFieldDescPlaceholder"),
			profileFieldColor: t("agentAccounts.profileFieldColor"),
			profileFieldClaude: t("agentAccounts.profileFieldClaude"),
			profileFieldCodex: t("agentAccounts.profileFieldCodex"),
			profileFieldEnv: t("agentAccounts.profileFieldEnv"),
			profileFieldEnvPlaceholder: t("agentAccounts.profileFieldEnvPlaceholder"),
			profileSave: t("agentAccounts.profileSave"),
			cancel: t("agentAccounts.cancel"),
			bindingsTitle: t("agentAccounts.bindingsTitle"),
			bindingsHint: t("agentAccounts.bindingsHint"),
			bindingsProjects: t("agentAccounts.bindingsProjects"),
			bindingsSpaces: t("agentAccounts.bindingsSpaces"),
			bindingsFollowActive: t("agentAccounts.bindingsFollowActive"),
			bindingsCustomPathPlaceholder: t("agentAccounts.bindingsCustomPathPlaceholder"),
			bindingsAddPath: t("agentAccounts.bindingsAddPath"),
			bindingsRemove: t("agentAccounts.bindingsRemove"),
			bindingsEmptyProjects: t("agentAccounts.bindingsEmptyProjects"),
			claudeDescription: t("agentAccounts.claudeDescription"),
			claudeSignIn: t("agentAccounts.claudeSignIn"),
			claudeImportSystem: t("agentAccounts.claudeImportSystem"),
			claudeEmpty: t("agentAccounts.claudeEmpty"),
			codexDescription: t("agentAccounts.codexDescription"),
			codexSignIn: t("agentAccounts.codexSignIn"),
			codexDeviceSignIn: t("agentAccounts.codexDeviceSignIn"),
			codexImportSystem: t("agentAccounts.codexImportSystem"),
			codexEmpty: t("agentAccounts.codexEmpty"),
			accountReauth: t("agentAccounts.accountReauth"),
			accountRename: t("agentAccounts.accountRename"),
			accountRemove: t("agentAccounts.accountRemove"),
			renameDialogTitle: t("agentAccounts.renameDialogTitle"),
			renameFieldLabel: t("agentAccounts.renameFieldLabel"),
			renameSave: t("agentAccounts.renameSave"),
			signInBannerTitle: (provider: string, label: string) =>
				t("agentAccounts.signInBannerTitle", { provider, label }),
			signInWaitingBrowser: t("agentAccounts.signInWaitingBrowser"),
			signInWaitingDevice: t("agentAccounts.signInWaitingDevice"),
			signInStarting: t("agentAccounts.signInStarting"),
			signInCopyUrl: t("agentAccounts.signInCopyUrl"),
			signInOpenUrl: t("agentAccounts.signInOpenUrl"),
			signInCopyCode: t("agentAccounts.signInCopyCode"),
			signInCopied: t("agentAccounts.signInCopied"),
			signInCancel: t("agentAccounts.signInCancel"),
			colors: {
				primary: t("agentAccounts.colorPrimary"),
				emerald: t("agentAccounts.colorEmerald"),
				amber: t("agentAccounts.colorAmber"),
				muted: t("agentAccounts.colorMuted"),
			},
		}),
		[t],
	);

	const projectBindings: BindingProjectItem[] = useMemo(() => {
		const map = snapshot?.workspaceBindings ?? {};
		return projects
			.filter((project) => !project.isDefault && Boolean(project.cwd))
			.map((project) => {
				const normalized = normalizePathKey(project.cwd);
				const boundProfileId = map[normalized] ?? map[project.cwd] ?? "";
				return {
					path: project.cwd,
					name: projectDisplayName(project),
					boundProfileId,
				};
			});
	}, [projects, snapshot?.workspaceBindings]);

	const customBindings: CustomPathBindingItem[] = useMemo(() => {
		const map = snapshot?.workspaceBindings ?? {};
		const knownPaths = new Set(projectBindings.map((item) => normalizePathKey(item.path)));
		return Object.entries(map)
			.filter(([path]) => !knownPaths.has(normalizePathKey(path)))
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([path, profileId]) => ({ path, profileId }));
	}, [projectBindings, snapshot?.workspaceBindings]);

	const spaceBindings: BindingSpaceItem[] = useMemo(() => {
		const map = snapshot?.spaceBindings ?? {};
		return spaceState.spaces.map((space) => ({
			id: space.id,
			name: space.name,
			boundProfileId: map[space.id] ?? "",
		}));
	}, [spaceState.spaces, snapshot?.spaceBindings]);

	const actions = useMemo<AgentAccountsSettingsModel["actions"]>(
		() => ({
			refresh: async () => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.refresh(),
					(next) => setSnapshot(next),
				);
			},
			selectProfile: async (profileId) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.selectProfile(profileId),
					(next) => setSnapshot(next),
				);
			},
			openCreateProfile: () => {
				setProfileEditor({
					mode: "create",
					name: "",
					description: "",
					color: "primary",
					claudeAccountId: "",
					codexAccountId: "",
					envText: "",
				});
			},
			openEditProfile: (profile) => {
				setProfileEditor({
					mode: "edit",
					id: profile.id,
					name: profile.name,
					description: profile.description,
					color: profile.color,
					claudeAccountId: profile.claudeAccountId ?? "",
					codexAccountId: profile.codexAccountId ?? "",
					envText: formatEnvOverridesToText(profile.envOverrides),
				});
			},
			updateProfileEditor: (patch) => {
				setProfileEditor((current) => (current ? { ...current, ...patch } : current));
			},
			closeProfileEditor: () => setProfileEditor(null),
			saveProfile: async () => {
				const api = window.vetta?.agentAccounts;
				if (!api || !profileEditor) return;
				const name = profileEditor.name.trim();
				if (!name) return;
				const claudeAccountId = profileEditor.claudeAccountId || null;
				const codexAccountId = profileEditor.codexAccountId || null;
				const envOverrides = parseEnvOverridesText(profileEditor.envText);
				await runMutation(
					async () => {
						if (profileEditor.mode === "create") {
							const created = await api.createProfile({
								name,
								description: profileEditor.description.trim(),
								color: profileEditor.color,
								claudeAccountId,
								codexAccountId,
								envOverrides,
							});
							return created.snapshot;
						}
						return api.updateProfile({
							id: profileEditor.id ?? DEFAULT_WORKSPACE_PROFILE_ID,
							name,
							description: profileEditor.description.trim(),
							color: profileEditor.color,
							claudeAccountId,
							codexAccountId,
							envOverrides,
						});
					},
					(next) => {
						setSnapshot(next);
						setProfileEditor(null);
					},
				);
			},
			deleteProfile: async (profileId) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.deleteProfile(profileId),
					(next) => setSnapshot(next),
				);
			},
			setWorkspaceBinding: async (path, profileId) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.setWorkspaceBinding(path, profileId),
					(next) => setSnapshot(next),
				);
			},
			setSpaceBinding: async (spaceId, profileId) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.setSpaceBinding(spaceId, profileId),
					(next) => setSnapshot(next),
				);
			},
			setCustomBindPath,
			setCustomBindProfileId,
			addCustomWorkspaceBinding: async () => {
				const api = window.vetta?.agentAccounts;
				const trimmed = customBindPath.trim();
				if (!api || !trimmed) return;
				const targetProfileId = customBindProfileId || snapshot?.activeProfileId || DEFAULT_WORKSPACE_PROFILE_ID;
				await runMutation(
					() => api.setWorkspaceBinding(trimmed, targetProfileId),
					(next) => {
						setSnapshot(next);
						setCustomBindPath("");
					},
				);
			},
			selectAccount: async (provider, accountId) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.selectAccount(provider, accountId),
					(next) => setSnapshot(next),
				);
			},
			importSystemAccount: async (provider) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.importSystemAccount({ provider, activate: true }),
					(result) => {
						setSnapshot(result.snapshot);
						setFeedback({ tone: "success", text: t("agentAccounts.actionSuccessImported") });
					},
				);
			},
			startClaudeSignIn: async (accountId) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.startClaudeSignIn({ ...(accountId ? { accountId } : {}), activate: true }),
					(result) => setSnapshot(result.snapshot),
				);
			},
			startCodexSignIn: async (options) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() =>
						api.startCodexSignIn({
							...(options?.accountId ? { accountId: options.accountId } : {}),
							...(options?.deviceAuth ? { deviceAuth: true } : {}),
							activate: true,
						}),
					(result) => setSnapshot(result.snapshot),
				);
			},
			cancelSignIn: async () => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await api.cancelSignIn();
			},
			openRenameAccount: (provider, accountId, label) => {
				if (accountId === SYSTEM_AGENT_ACCOUNT_ID) return;
				setRenameEditor({ provider, accountId, label });
			},
			updateRenameLabel: (label) => {
				setRenameEditor((current) => (current ? { ...current, label } : current));
			},
			closeRenameAccount: () => setRenameEditor(null),
			saveRenameAccount: async () => {
				const api = window.vetta?.agentAccounts;
				if (!api || !renameEditor) return;
				const nextLabel = renameEditor.label.trim();
				if (!nextLabel) return;
				await runMutation(
					() => api.renameAccount(renameEditor.provider, renameEditor.accountId, nextLabel),
					(next) => {
						setSnapshot(next);
						setRenameEditor(null);
					},
				);
			},
			removeAccount: async (provider, accountId) => {
				const api = window.vetta?.agentAccounts;
				if (!api) return;
				await runMutation(
					() => api.removeAccount(provider, accountId),
					(next) => setSnapshot(next),
				);
			},
			copyText: async (key, text) => {
				try {
					await navigator.clipboard.writeText(text);
					setCopiedKey(key);
					window.setTimeout(() => {
						setCopiedKey((current) => (current === key ? null : current));
					}, 1_800);
				} catch {
					// Ignore clipboard permission failure.
				}
			},
			openExternalUrl: (url) => {
				void window.vetta?.shell?.openExternal(url);
			},
			dismissFeedback: () => setFeedback(null),
		}),
		[customBindPath, customBindProfileId, profileEditor, renameEditor, runMutation, snapshot?.activeProfileId, t],
	);

	return {
		loading,
		busy,
		snapshot,
		signInProgress,
		feedback,
		copiedKey,
		profileEditor,
		renameEditor,
		customBindPath,
		customBindProfileId,
		projectBindings,
		spaceBindings,
		customBindings,
		labels,
		actions,
	};
}
