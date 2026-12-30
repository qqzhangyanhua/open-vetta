// @vitest-environment jsdom
import type {
	AgentAccountProvider,
	AgentAccountSignInProgress,
	AgentAccountsSnapshot,
	CreateWorkspaceProfileInput,
	ImportSystemAccountInput,
	UpdateWorkspaceProfileInput,
} from "@preload/api-types/agent-accounts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKSPACE_PROFILE_ID, SYSTEM_AGENT_ACCOUNT_ID } from "@/shared/agent-accounts-ipc";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, params?: Record<string, unknown>) =>
			params ? `${key}:${JSON.stringify(params)}` : key,
	}),
}));

import { AgentAccountsSettings } from "./AgentAccountsSettings";

afterEach(() => {
	cleanup();
});

function createInMemoryAgentAccountsApi() {
	let snapshot: AgentAccountsSnapshot = {
		activeProfileId: DEFAULT_WORKSPACE_PROFILE_ID,
		profiles: [
			{
				id: DEFAULT_WORKSPACE_PROFILE_ID,
				name: "Default",
				description: "",
				initials: "DE",
				color: "primary",
				claudeAccountId: null,
				codexAccountId: null,
				envOverrides: {},
				createdAt: 1,
				updatedAt: 1,
				lastUsedAt: 1,
			},
		],
		workspaceBindings: {},
		spaceBindings: {},
		claude: {
			activeAccountId: SYSTEM_AGENT_ACCOUNT_ID,
			systemDefault: {
				signedIn: true,
				authMode: "oauth",
				email: "alice@anthropic.test",
				organizationName: "Alice Lab",
				organizationUuid: "org-1",
				configDir: "/Users/alice/.claude",
			},
			accounts: [],
		},
		codex: {
			activeAccountId: SYSTEM_AGENT_ACCOUNT_ID,
			systemDefault: {
				signedIn: true,
				authMode: "oauth",
				email: "alice@openai.test",
				planLabel: "Pro",
				workspaceLabel: "Alice Pro",
				providerAccountId: "acct-1",
				expiresAt: null,
				codexHome: "/Users/alice/.codex",
			},
			accounts: [],
		},
		activeSignIn: null,
	};

	const changedListeners = new Set<(next: AgentAccountsSnapshot) => void>();
	const progressListeners = new Set<(progress: AgentAccountSignInProgress | null) => void>();
	let cancelCount = 0;

	const emitChanged = () => {
		for (const listener of changedListeners) listener(snapshot);
	};

	const emitProgress = (progress: AgentAccountSignInProgress | null) => {
		snapshot = { ...snapshot, activeSignIn: progress };
		for (const listener of progressListeners) listener(progress);
	};

	const api = {
		getSnapshot: async () => snapshot,
		refresh: async () => snapshot,
		resolveForWorkspace: async (cwd: string) => ({
			cwd,
			source: "active-profile" as const,
			matchedWorkspacePath: null,
			matchedSpaceId: null,
			profile: snapshot.profiles[0],
			claude: {
				accountId: snapshot.claude.activeAccountId,
				label: "System Default",
				email: snapshot.claude.systemDefault.email,
				isManaged: false,
				homeDir: null,
				authMode: "oauth" as const,
			},
			codex: {
				accountId: snapshot.codex.activeAccountId,
				label: "System Default",
				email: snapshot.codex.systemDefault.email,
				isManaged: false,
				homeDir: null,
				authMode: "oauth" as const,
			},
			envOverrides: {},
		}),
		selectAccount: async (provider: AgentAccountProvider, accountId: string) => {
			snapshot =
				provider === "claude"
					? { ...snapshot, claude: { ...snapshot.claude, activeAccountId: accountId } }
					: { ...snapshot, codex: { ...snapshot.codex, activeAccountId: accountId } };
			emitChanged();
			return snapshot;
		},
		renameAccount: async (provider: AgentAccountProvider, accountId: string, label: string) => {
			if (provider === "claude") {
				snapshot = {
					...snapshot,
					claude: {
						...snapshot.claude,
						accounts: snapshot.claude.accounts.map((a) => (a.id === accountId ? { ...a, label } : a)),
					},
				};
			} else {
				snapshot = {
					...snapshot,
					codex: {
						...snapshot.codex,
						accounts: snapshot.codex.accounts.map((a) => (a.id === accountId ? { ...a, label } : a)),
					},
				};
			}
			emitChanged();
			return snapshot;
		},
		removeAccount: async (provider: AgentAccountProvider, accountId: string) => {
			if (provider === "claude") {
				snapshot = {
					...snapshot,
					claude: {
						...snapshot.claude,
						activeAccountId:
							snapshot.claude.activeAccountId === accountId
								? SYSTEM_AGENT_ACCOUNT_ID
								: snapshot.claude.activeAccountId,
						accounts: snapshot.claude.accounts.filter((a) => a.id !== accountId),
					},
				};
			} else {
				snapshot = {
					...snapshot,
					codex: {
						...snapshot.codex,
						activeAccountId:
							snapshot.codex.activeAccountId === accountId
								? SYSTEM_AGENT_ACCOUNT_ID
								: snapshot.codex.activeAccountId,
						accounts: snapshot.codex.accounts.filter((a) => a.id !== accountId),
					},
				};
			}
			emitChanged();
			return snapshot;
		},
		importSystemAccount: async (input: ImportSystemAccountInput) => {
			const accountId = `${input.provider}-imported-1`;
			if (input.provider === "claude") {
				snapshot = {
					...snapshot,
					claude: {
						...snapshot.claude,
						activeAccountId: input.activate ? accountId : snapshot.claude.activeAccountId,
						accounts: [
							...snapshot.claude.accounts,
							{
								id: accountId,
								label: "alice@anthropic.test",
								email: "alice@anthropic.test",
								organizationName: "Alice Lab",
								organizationUuid: "org-1",
								accountUuid: "acc-1",
								signedIn: true,
								authMode: "oauth",
								configDir: "/Users/alice/.vetta/agent-accounts/claude/claude-imported-1/home",
								createdAt: 2,
								updatedAt: 2,
							},
						],
					},
				};
			} else {
				snapshot = {
					...snapshot,
					codex: {
						...snapshot.codex,
						activeAccountId: input.activate ? accountId : snapshot.codex.activeAccountId,
						accounts: [
							...snapshot.codex.accounts,
							{
								id: accountId,
								label: "alice@openai.test",
								email: "alice@openai.test",
								planLabel: "Pro",
								workspaceLabel: "Alice Pro",
								providerAccountId: "acct-1",
								workspaceAccountId: "ws-1",
								signedIn: true,
								authMode: "oauth",
								expiresAt: null,
								codexHome: "/Users/alice/.vetta/agent-accounts/codex/codex-imported-1/home",
								createdAt: 2,
								updatedAt: 2,
							},
						],
					},
				};
			}
			emitChanged();
			return { accountId, snapshot };
		},
		startClaudeSignIn: async () => ({ accountId: "claude-new", snapshot }),
		startCodexSignIn: async () => ({ accountId: "codex-new", snapshot }),
		cancelSignIn: async () => {
			cancelCount += 1;
			emitProgress(null);
			return true;
		},
		createProfile: async (input: CreateWorkspaceProfileInput) => {
			const profileId = "profile-work";
			snapshot = {
				...snapshot,
				profiles: [
					...snapshot.profiles,
					{
						id: profileId,
						name: input.name,
						description: input.description ?? "",
						initials: "WO",
						color: input.color ?? "primary",
						claudeAccountId: input.claudeAccountId ?? null,
						codexAccountId: input.codexAccountId ?? null,
						envOverrides: input.envOverrides ?? {},
						createdAt: 3,
						updatedAt: 3,
						lastUsedAt: 3,
					},
				],
			};
			emitChanged();
			return { profileId, snapshot };
		},
		updateProfile: async (input: UpdateWorkspaceProfileInput) => {
			snapshot = {
				...snapshot,
				profiles: snapshot.profiles.map((p) => (p.id === input.id ? { ...p, ...input } : p)),
			};
			emitChanged();
			return snapshot;
		},
		deleteProfile: async (profileId: string) => {
			snapshot = {
				...snapshot,
				activeProfileId:
					snapshot.activeProfileId === profileId ? DEFAULT_WORKSPACE_PROFILE_ID : snapshot.activeProfileId,
				profiles: snapshot.profiles.filter((p) => p.id !== profileId),
			};
			emitChanged();
			return snapshot;
		},
		selectProfile: async (profileId: string) => {
			snapshot = { ...snapshot, activeProfileId: profileId };
			emitChanged();
			return snapshot;
		},
		setWorkspaceBinding: async (workspacePath: string, profileId: string | null) => {
			const next = { ...snapshot.workspaceBindings };
			if (profileId === null) delete next[workspacePath];
			else next[workspacePath] = profileId;
			snapshot = { ...snapshot, workspaceBindings: next };
			emitChanged();
			return snapshot;
		},
		setSpaceBinding: async (spaceId: string, profileId: string | null) => {
			const next = { ...snapshot.spaceBindings };
			if (profileId === null) delete next[spaceId];
			else next[spaceId] = profileId;
			snapshot = { ...snapshot, spaceBindings: next };
			emitChanged();
			return snapshot;
		},
		onChanged: (listener: (next: AgentAccountsSnapshot) => void) => {
			changedListeners.add(listener);
			return () => changedListeners.delete(listener);
		},
		onSignInProgress: (listener: (progress: AgentAccountSignInProgress | null) => void) => {
			progressListeners.add(listener);
			return () => progressListeners.delete(listener);
		},
	};

	return {
		api,
		getSnapshot: () => snapshot,
		emitProgress,
		getCancelCount: () => cancelCount,
	};
}

describe("AgentAccountsSettings 用户操作流程", () => {
	it("完整覆盖导入系统账号、创建并切换工作区 Profile、绑定目录与登录进度取消", async () => {
		const user = userEvent.setup();
		const fake = createInMemoryAgentAccountsApi();
		const store = createStore();

		Object.defineProperty(window, "vetta", {
			configurable: true,
			value: {
				agentAccounts: fake.api,
				shell: { openExternal: async () => {} },
			},
		});

		render(
			<Provider store={store}>
				<AgentAccountsSettings />
			</Provider>,
		);

		// 1. 初始渲染展示系统默认 Claude 与 Codex 状态
		expect(await screen.findByText("alice@anthropic.test")).toBeTruthy();
		expect(screen.getByText("alice@openai.test")).toBeTruthy();
		expect(screen.getByText("Pro")).toBeTruthy();

		// 2. 从系统默认导入 Claude 与 Codex 托管账号
		await user.click(screen.getByRole("button", { name: "agentAccounts.claudeImportSystem" }));
		await waitFor(() => {
			expect(fake.getSnapshot().claude.accounts).toHaveLength(1);
		});
		expect(screen.getByText("/Users/alice/.vetta/agent-accounts/claude/claude-imported-1/home")).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "agentAccounts.codexImportSystem" }));
		await waitFor(() => {
			expect(fake.getSnapshot().codex.accounts).toHaveLength(1);
		});

		// 3. 新建工作区 Profile（填入名称、自定义环境变量）并切换为当前使用
		await user.click(screen.getByRole("button", { name: "agentAccounts.newProfile" }));
		await user.type(screen.getByPlaceholderText("agentAccounts.profileFieldNamePlaceholder"), "Acme Work");
		await user.type(
			screen.getByPlaceholderText("agentAccounts.profileFieldEnvPlaceholder"),
			"ANTHROPIC_BASE_URL=https://gw.acme.test",
		);
		await user.click(screen.getByRole("button", { name: "agentAccounts.profileSave" }));
		await waitFor(() => {
			expect(screen.getAllByText("Acme Work").length).toBeGreaterThanOrEqual(2);
		});
		expect(fake.getSnapshot().profiles).toHaveLength(2);
		expect(fake.getSnapshot().profiles[1]?.envOverrides).toEqual({
			ANTHROPIC_BASE_URL: "https://gw.acme.test",
		});

		const switchButtons = screen.getAllByRole("button", { name: "agentAccounts.use" });
		await user.click(switchButtons[0] as HTMLElement);
		await waitFor(() => {
			expect(fake.getSnapshot().activeProfileId).toBe("profile-work");
		});

		// 4. 绑定自定义项目目录路径到新建的 Acme Work Profile
		const pathInput = screen.getByPlaceholderText("agentAccounts.bindingsCustomPathPlaceholder");
		await user.type(pathInput, "/Users/alice/work/acme");
		await user.selectOptions(screen.getByLabelText("agentAccounts.bindingsAddPath"), "profile-work");
		await user.click(screen.getByRole("button", { name: "agentAccounts.bindingsAddPath" }));
		await waitFor(() => {
			expect(screen.getByText("/Users/alice/work/acme")).toBeTruthy();
		});
		expect(fake.getSnapshot().workspaceBindings["/Users/alice/work/acme"]).toBe("profile-work");

		// 5. 实时登录进度横幅展示设备码并可取消
		fake.emitProgress({
			provider: "codex",
			accountId: "codex-live",
			label: "Work Codex",
			phase: "waiting-device-code",
			authUrl: "https://auth.openai.com/device",
			deviceCode: "WXYZ-1234",
			startedAt: Date.now(),
		});
		expect(await screen.findByText("WXYZ-1234")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "agentAccounts.signInCancel" }));
		await waitFor(() => {
			expect(screen.queryByText("WXYZ-1234")).toBeNull();
		});
		expect(fake.getCancelCount()).toBe(1);
	});
});
