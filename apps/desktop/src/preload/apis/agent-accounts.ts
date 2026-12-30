import type { IpcRenderer, IpcRendererEvent } from "electron";
import {
	AGENT_ACCOUNTS_CHANNELS,
	type AgentAccountSignInProgress,
	type AgentAccountsSnapshot,
} from "../../shared/agent-accounts-ipc.js";
import type { DesktopApi } from "../api.js";

export function createAgentAccountsApi(ipc: IpcRenderer): Pick<DesktopApi, "agentAccounts"> {
	return {
		agentAccounts: {
			getSubscriptionUsage: (provider, cwd, spaceId) =>
				ipc.invoke(AGENT_ACCOUNTS_CHANNELS.GET_SUBSCRIPTION_USAGE, provider, cwd, spaceId),
			getSnapshot: () => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.GET_SNAPSHOT),
			refresh: () => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.REFRESH),
			resolveForWorkspace: (cwd, spaceId) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.RESOLVE_WORKSPACE, cwd, spaceId),
			selectAccount: (provider, accountId) =>
				ipc.invoke(AGENT_ACCOUNTS_CHANNELS.SELECT_ACCOUNT, provider, accountId),
			renameAccount: (provider, accountId, label) =>
				ipc.invoke(AGENT_ACCOUNTS_CHANNELS.RENAME_ACCOUNT, provider, accountId, label),
			removeAccount: (provider, accountId) =>
				ipc.invoke(AGENT_ACCOUNTS_CHANNELS.REMOVE_ACCOUNT, provider, accountId),
			importSystemAccount: (input) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.IMPORT_SYSTEM_ACCOUNT, input),
			startClaudeSignIn: (input) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.START_CLAUDE_SIGN_IN, input),
			startCodexSignIn: (input) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.START_CODEX_SIGN_IN, input),
			cancelSignIn: () => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.CANCEL_SIGN_IN),
			createProfile: (input) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.CREATE_PROFILE, input),
			updateProfile: (input) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.UPDATE_PROFILE, input),
			deleteProfile: (profileId) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.DELETE_PROFILE, profileId),
			selectProfile: (profileId) => ipc.invoke(AGENT_ACCOUNTS_CHANNELS.SELECT_PROFILE, profileId),
			setWorkspaceBinding: (workspacePath, profileId) =>
				ipc.invoke(AGENT_ACCOUNTS_CHANNELS.SET_WORKSPACE_BINDING, workspacePath, profileId),
			setSpaceBinding: (spaceId, profileId) =>
				ipc.invoke(AGENT_ACCOUNTS_CHANNELS.SET_SPACE_BINDING, spaceId, profileId),
			onChanged: (listener) => {
				const handler = (_event: IpcRendererEvent, snapshot: AgentAccountsSnapshot): void => listener(snapshot);
				ipc.on(AGENT_ACCOUNTS_CHANNELS.CHANGED, handler);
				return () => ipc.removeListener(AGENT_ACCOUNTS_CHANNELS.CHANGED, handler);
			},
			onSignInProgress: (listener) => {
				const handler = (_event: IpcRendererEvent, progress: AgentAccountSignInProgress | null): void =>
					listener(progress);
				ipc.on(AGENT_ACCOUNTS_CHANNELS.SIGN_IN_PROGRESS, handler);
				return () => ipc.removeListener(AGENT_ACCOUNTS_CHANNELS.SIGN_IN_PROGRESS, handler);
			},
		},
	};
}
