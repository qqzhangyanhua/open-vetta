import { ipcMain } from "electron";
import {
	AGENT_ACCOUNTS_CHANNELS,
	type AgentAccountProvider,
	type CreateWorkspaceProfileInput,
	type ImportSystemAccountInput,
	type StartClaudeSignInInput,
	type StartCodexSignInInput,
	SUBSCRIPTION_PROVIDERS,
	type UpdateWorkspaceProfileInput,
	type WorkspaceProfileColor,
} from "../../shared/agent-accounts-ipc.js";
import { getDesktopAgentAccountsService } from "../agent-accounts/host.js";
import { getSubscriptionUsage } from "../agent-accounts/subscription-usage.js";

function assertRecord(value: unknown, label: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`agent-accounts: ${label} must be an object`);
	}
	return value as Record<string, unknown>;
}

function assertNonEmptyString(value: unknown, field: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`agent-accounts: ${field} must be a non-empty string`);
	}
	return value.trim();
}

function parseOptionalString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function parseNullableAccountRef(value: unknown): string | null | undefined {
	if (value === undefined) return undefined;
	if (value === null || value === "") return null;
	if (typeof value === "string") return value.trim() || null;
	return undefined;
}

function parseProvider(value: unknown): AgentAccountProvider {
	if (value === "claude" || value === "codex") return value;
	throw new Error("agent-accounts: provider must be 'claude' or 'codex'");
}

function parseColor(value: unknown): WorkspaceProfileColor | undefined {
	if (value === "primary" || value === "emerald" || value === "amber" || value === "muted") return value;
	return undefined;
}

function parseEnvOverrides(value: unknown): Record<string, string> | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
	const next: Record<string, string> = {};
	for (const [k, v] of Object.entries(value)) {
		if (typeof v === "string") next[k] = v;
	}
	return next;
}

const HANDLED_CHANNELS = [
	AGENT_ACCOUNTS_CHANNELS.GET_SUBSCRIPTION_USAGE,
	AGENT_ACCOUNTS_CHANNELS.GET_SNAPSHOT,
	AGENT_ACCOUNTS_CHANNELS.REFRESH,
	AGENT_ACCOUNTS_CHANNELS.RESOLVE_WORKSPACE,
	AGENT_ACCOUNTS_CHANNELS.SELECT_ACCOUNT,
	AGENT_ACCOUNTS_CHANNELS.RENAME_ACCOUNT,
	AGENT_ACCOUNTS_CHANNELS.REMOVE_ACCOUNT,
	AGENT_ACCOUNTS_CHANNELS.IMPORT_SYSTEM_ACCOUNT,
	AGENT_ACCOUNTS_CHANNELS.START_CLAUDE_SIGN_IN,
	AGENT_ACCOUNTS_CHANNELS.START_CODEX_SIGN_IN,
	AGENT_ACCOUNTS_CHANNELS.CANCEL_SIGN_IN,
	AGENT_ACCOUNTS_CHANNELS.CREATE_PROFILE,
	AGENT_ACCOUNTS_CHANNELS.UPDATE_PROFILE,
	AGENT_ACCOUNTS_CHANNELS.DELETE_PROFILE,
	AGENT_ACCOUNTS_CHANNELS.SELECT_PROFILE,
	AGENT_ACCOUNTS_CHANNELS.SET_WORKSPACE_BINDING,
	AGENT_ACCOUNTS_CHANNELS.SET_SPACE_BINDING,
] as const;

export function registerAgentAccountsIpc(): () => void {
	ipcMain.handle(
		AGENT_ACCOUNTS_CHANNELS.GET_SUBSCRIPTION_USAGE,
		(_event, raw: unknown, cwd: unknown, spaceId: unknown) => {
			const provider = SUBSCRIPTION_PROVIDERS.find((id) => id === raw);
			if (!provider) throw new Error("agent-accounts: unknown subscription provider");
			return getSubscriptionUsage(
				provider,
				cwd === null ? "" : assertNonEmptyString(cwd, "cwd"),
				assertNonEmptyString(spaceId, "spaceId"),
			);
		},
	);
	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.GET_SNAPSHOT, () => getDesktopAgentAccountsService().getSnapshot());
	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.REFRESH, () => getDesktopAgentAccountsService().refresh());

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.RESOLVE_WORKSPACE, (_event, cwd: unknown, spaceId?: unknown) => {
		const validCwd = assertNonEmptyString(cwd, "cwd");
		const validSpaceId = spaceId === null ? null : parseOptionalString(spaceId);
		return getDesktopAgentAccountsService().resolveForWorkspace(validCwd, validSpaceId);
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.SELECT_ACCOUNT, (_event, provider: unknown, accountId: unknown) => {
		return getDesktopAgentAccountsService().selectActiveAccount(
			parseProvider(provider),
			assertNonEmptyString(accountId, "accountId"),
		);
	});

	ipcMain.handle(
		AGENT_ACCOUNTS_CHANNELS.RENAME_ACCOUNT,
		(_event, provider: unknown, accountId: unknown, label: unknown) => {
			return getDesktopAgentAccountsService().renameAccount(
				parseProvider(provider),
				assertNonEmptyString(accountId, "accountId"),
				assertNonEmptyString(label, "label"),
			);
		},
	);

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.REMOVE_ACCOUNT, (_event, provider: unknown, accountId: unknown) => {
		return getDesktopAgentAccountsService().removeAccount(
			parseProvider(provider),
			assertNonEmptyString(accountId, "accountId"),
		);
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.IMPORT_SYSTEM_ACCOUNT, (_event, raw: unknown) => {
		const input = assertRecord(raw, "importInput");
		const parsed: ImportSystemAccountInput = {
			provider: parseProvider(input.provider),
			...(parseOptionalString(input.label) ? { label: parseOptionalString(input.label) } : {}),
			...(parseOptionalString(input.sourceDir) ? { sourceDir: parseOptionalString(input.sourceDir) } : {}),
			...(typeof input.activate === "boolean" ? { activate: input.activate } : {}),
		};
		return getDesktopAgentAccountsService().importSystemAccount(parsed);
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.START_CLAUDE_SIGN_IN, (_event, raw?: unknown) => {
		const input = raw === undefined || raw === null ? {} : assertRecord(raw, "claudeSignInInput");
		const parsed: StartClaudeSignInInput = {
			...(parseOptionalString(input.accountId) ? { accountId: parseOptionalString(input.accountId) } : {}),
			...(parseOptionalString(input.label) ? { label: parseOptionalString(input.label) } : {}),
			...(typeof input.activate === "boolean" ? { activate: input.activate } : {}),
		};
		return getDesktopAgentAccountsService().startClaudeSignIn(parsed);
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.START_CODEX_SIGN_IN, (_event, raw?: unknown) => {
		const input = raw === undefined || raw === null ? {} : assertRecord(raw, "codexSignInInput");
		const parsed: StartCodexSignInInput = {
			...(parseOptionalString(input.accountId) ? { accountId: parseOptionalString(input.accountId) } : {}),
			...(parseOptionalString(input.label) ? { label: parseOptionalString(input.label) } : {}),
			...(typeof input.deviceAuth === "boolean" ? { deviceAuth: input.deviceAuth } : {}),
			...(typeof input.activate === "boolean" ? { activate: input.activate } : {}),
		};
		return getDesktopAgentAccountsService().startCodexSignIn(parsed);
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.CANCEL_SIGN_IN, () => getDesktopAgentAccountsService().cancelSignIn());

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.CREATE_PROFILE, (_event, raw: unknown) => {
		const input = assertRecord(raw, "createProfileInput");
		const color = parseColor(input.color);
		const envOverrides = parseEnvOverrides(input.envOverrides);
		const parsed: CreateWorkspaceProfileInput = {
			name: assertNonEmptyString(input.name, "name"),
			...(typeof input.description === "string" ? { description: input.description } : {}),
			...(color ? { color } : {}),
			...(input.claudeAccountId !== undefined
				? { claudeAccountId: parseNullableAccountRef(input.claudeAccountId) ?? null }
				: {}),
			...(input.codexAccountId !== undefined
				? { codexAccountId: parseNullableAccountRef(input.codexAccountId) ?? null }
				: {}),
			...(envOverrides ? { envOverrides } : {}),
			...(typeof input.activate === "boolean" ? { activate: input.activate } : {}),
		};
		return getDesktopAgentAccountsService().createProfile(parsed);
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.UPDATE_PROFILE, (_event, raw: unknown) => {
		const input = assertRecord(raw, "updateProfileInput");
		const color = parseColor(input.color);
		const envOverrides = parseEnvOverrides(input.envOverrides);
		const parsed: UpdateWorkspaceProfileInput = {
			id: assertNonEmptyString(input.id, "id"),
			...(typeof input.name === "string" ? { name: input.name } : {}),
			...(typeof input.description === "string" ? { description: input.description } : {}),
			...(color ? { color } : {}),
			...(input.claudeAccountId !== undefined
				? { claudeAccountId: parseNullableAccountRef(input.claudeAccountId) ?? null }
				: {}),
			...(input.codexAccountId !== undefined
				? { codexAccountId: parseNullableAccountRef(input.codexAccountId) ?? null }
				: {}),
			...(envOverrides !== undefined ? { envOverrides } : {}),
		};
		return getDesktopAgentAccountsService().updateProfile(parsed);
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.DELETE_PROFILE, (_event, profileId: unknown) => {
		return getDesktopAgentAccountsService().deleteProfile(assertNonEmptyString(profileId, "profileId"));
	});

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.SELECT_PROFILE, (_event, profileId: unknown) => {
		return getDesktopAgentAccountsService().selectActiveProfile(assertNonEmptyString(profileId, "profileId"));
	});

	ipcMain.handle(
		AGENT_ACCOUNTS_CHANNELS.SET_WORKSPACE_BINDING,
		(_event, workspacePath: unknown, profileId: unknown) => {
			const validPath = assertNonEmptyString(workspacePath, "workspacePath");
			const validProfileId =
				profileId === null || profileId === "" ? null : assertNonEmptyString(profileId, "profileId");
			return getDesktopAgentAccountsService().setWorkspaceBinding(validPath, validProfileId);
		},
	);

	ipcMain.handle(AGENT_ACCOUNTS_CHANNELS.SET_SPACE_BINDING, (_event, spaceId: unknown, profileId: unknown) => {
		const validSpaceId = assertNonEmptyString(spaceId, "spaceId");
		const validProfileId =
			profileId === null || profileId === "" ? null : assertNonEmptyString(profileId, "profileId");
		return getDesktopAgentAccountsService().setSpaceBinding(validSpaceId, validProfileId);
	});

	return () => {
		for (const channel of HANDLED_CHANNELS) {
			ipcMain.removeHandler(channel);
		}
	};
}
