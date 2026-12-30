import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcRenderer } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentAccountsApi } from "../../preload/apis/agent-accounts.js";

const ipcMocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	removed: [] as string[],
	dashboard: vi.fn(),
}));

vi.mock("electron", () => ({
	session: { fromPartition: () => ({ fetch: ipcMocks.dashboard }) },
	BrowserWindow: {
		getAllWindows: () => [],
	},
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
			ipcMocks.handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => {
			ipcMocks.removed.push(channel);
			ipcMocks.handlers.delete(channel);
		},
	},
}));

import {
	AGENT_ACCOUNTS_CHANNELS,
	type AgentAccountsSnapshot,
	type EffectiveWorkspaceAccountsResolution,
} from "../../shared/agent-accounts-ipc.js";
import { setDesktopAgentAccountsServiceForTests } from "../agent-accounts/host.js";
import { AgentAccountsService } from "../agent-accounts/service.js";
import { AgentAccountsStore } from "../agent-accounts/store.js";
import { registerAgentAccountsIpc } from "./agent-accounts.js";

let tempRoot = "";
let teardown: (() => void) | undefined;

async function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
	const handler = ipcMocks.handlers.get(channel);
	if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
	return (await handler({}, ...args)) as T;
}

beforeEach(() => {
	ipcMocks.dashboard.mockReset();
	ipcMocks.handlers.clear();
	ipcMocks.removed.length = 0;
	tempRoot = mkdtempSync(join(tmpdir(), "vetta-accounts-ipc-"));
	const fakeHome = join(tempRoot, "home");
	mkdirSync(join(fakeHome, ".claude"), { recursive: true });
	writeFileSync(
		join(fakeHome, ".claude.json"),
		JSON.stringify({
			oauthAccount: {
				emailAddress: "ipc-test@example.com",
				organizationName: "IPC Org",
				organizationUuid: "org-ipc",
				accountUuid: "acc-ipc",
			},
		}),
		"utf8",
	);

	const service = new AgentAccountsService({
		store: new AgentAccountsStore(join(tempRoot, "agent-accounts.v1.json")),
		managedRoot: join(tempRoot, "managed"),
		userHome: fakeHome,
		env: {},
	});
	setDesktopAgentAccountsServiceForTests(service);
	teardown = registerAgentAccountsIpc();
});

afterEach(() => {
	vi.unstubAllGlobals();
	teardown?.();
	teardown = undefined;
	setDesktopAgentAccountsServiceForTests(undefined);
	if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
});

describe("registerAgentAccountsIpc", () => {
	it("注册并清理全部请求-响应频道，拒绝非法入参", async () => {
		const pushOnly = new Set<string>([AGENT_ACCOUNTS_CHANNELS.CHANGED, AGENT_ACCOUNTS_CHANNELS.SIGN_IN_PROGRESS]);
		const expectedChannels = Object.values(AGENT_ACCOUNTS_CHANNELS).filter((ch) => !pushOnly.has(ch));
		for (const channel of expectedChannels) {
			expect(ipcMocks.handlers.has(channel)).toBe(true);
		}

		await expect(invoke(AGENT_ACCOUNTS_CHANNELS.SELECT_ACCOUNT, "unknown", "acc-1")).rejects.toThrow(
			/provider must be/,
		);
		await expect(invoke(AGENT_ACCOUNTS_CHANNELS.CREATE_PROFILE, { name: "   " })).rejects.toThrow(/non-empty/);

		teardown?.();
		teardown = undefined;
		expect(ipcMocks.removed.sort()).toEqual([...expectedChannels].sort());
	});

	it("uses the project profile through preload and returns only quota data", async () => {
		const api = createAgentAccountsApi({ invoke } as IpcRenderer).agentAccounts;
		const home = join(tempRoot, "home", ".codex");
		mkdirSync(home, { recursive: true });
		writeFileSync(
			join(home, "auth.json"),
			JSON.stringify({ tokens: { access_token: "fixture-access", account_id: "team" } }),
		);
		const { accountId } = await api.importSystemAccount({ provider: "codex", label: "Work" });
		const { profileId } = await api.createProfile({ name: "Work", codexAccountId: accountId });
		await api.setWorkspaceBinding("/work", profileId);
		const fetcher = vi
			.fn()
			.mockResolvedValueOnce(
				Response.json({
					plan_type: "plus",
					rate_limit: {
						primary_window: { used_percent: 90, limit_window_seconds: 18000 },
						secondary_window: { used_percent: 22, limit_window_seconds: 604800, reset_at: 1900000000 },
					},
					extra: "private",
				}),
			)
			.mockResolvedValueOnce(new Response("private", { status: 401 }))
			.mockResolvedValueOnce(new Response("private", { status: 429 }))
			.mockRejectedValueOnce(new Error("private"));
		vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
			const headers = new Headers(options.headers);
			if (
				url !== "https://chatgpt.com/backend-api/wham/usage" ||
				options.redirect !== "error" ||
				headers.get("Authorization") !== "Bearer fixture-access" ||
				headers.get("ChatGPT-Account-Id") !== "team" ||
				!headers.get("User-Agent")?.startsWith("Vetta")
			)
				return new Response(null, { status: 403 });
			return fetcher();
		});
		const read = () => api.getSubscriptionUsage("codex", "/work/sub", "main");
		expect(await read()).toEqual({
			status: "ok",
			plan: "Plus",
			account: "Work",
			updatedAt: expect.any(Number),
			windows: [
				{ period: "weekly", usedPercent: 22, resetsAt: 1900000000000 },
				{ period: "fiveHour", usedPercent: 90, resetsAt: null },
			],
		});
		expect(await read()).toEqual({ status: "login" });
		expect(await read()).toEqual({ status: "limited" });
		expect(await read()).toEqual({ status: "failed" });
		await expect(invoke(AGENT_ACCOUNTS_CHANNELS.GET_SUBSCRIPTION_USAGE, "file:///x", null, "main")).rejects.toThrow(
			/unknown subscription/,
		);
		await expect(invoke(AGENT_ACCOUNTS_CHANNELS.GET_SUBSCRIPTION_USAGE, "codex", {}, "main")).rejects.toThrow(/cwd/);
	});

	it("only reads the managed Claude organization, coalesces refreshes and excludes API keys", async () => {
		const api = createAgentAccountsApi({ invoke } as IpcRenderer).agentAccounts;
		await api.importSystemAccount({ provider: "claude", label: "Design", activate: true });
		ipcMocks.dashboard
			.mockResolvedValueOnce(Response.json([{ uuid: "other" }, { uuid: "org-ipc", name: "Design" }]))
			.mockImplementationOnce((url: string) =>
				url === "https://claude.ai/api/organizations/org-ipc/usage"
					? Response.json({ seven_day: { utilization: 0 }, five_hour: { utilization: 50 } })
					: new Response(null, { status: 403 }),
			)
			.mockResolvedValueOnce(Response.json([{ uuid: "other" }]));
		const read = () => api.getSubscriptionUsage("claude", null, "main");
		const [first, second] = await Promise.all([read(), read()]);
		expect(first).toMatchObject({
			account: "Design",
			plan: null,
			windows: [
				{ period: "weekly", usedPercent: 0 },
				{ period: "fiveHour", usedPercent: 50 },
			],
		});
		expect(first).toEqual(second);
		expect(await read()).toEqual({ status: "organization" });
		const requests: string[] = [];
		vi.stubGlobal("fetch", (url: string) => requests.push(url));
		const home = join(tempRoot, "home", ".codex");
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "fixture" }));
		await api.importSystemAccount({ provider: "codex", activate: true });
		expect(await api.getSubscriptionUsage("codex", null, "main")).toEqual({ status: "apiKey" });
		expect(requests).toEqual([]);
	});

	it("端到端完成导入账号、创建 Profile、绑定工作区并解析最终路由", async () => {
		const initial = await invoke<AgentAccountsSnapshot>(AGENT_ACCOUNTS_CHANNELS.GET_SNAPSHOT);
		expect(initial.claude.systemDefault.email).toBe("ipc-test@example.com");

		const imported = await invoke<{ accountId: string; snapshot: AgentAccountsSnapshot }>(
			AGENT_ACCOUNTS_CHANNELS.IMPORT_SYSTEM_ACCOUNT,
			{ provider: "claude", label: "Work Claude", activate: true },
		);
		expect(imported.snapshot.claude.activeAccountId).toBe(imported.accountId);

		const created = await invoke<{ profileId: string; snapshot: AgentAccountsSnapshot }>(
			AGENT_ACCOUNTS_CHANNELS.CREATE_PROFILE,
			{
				name: "Client Alpha",
				color: "emerald",
				claudeAccountId: imported.accountId,
				envOverrides: { CUSTOM_ENV: "alpha" },
			},
		);
		await invoke(AGENT_ACCOUNTS_CHANNELS.SET_WORKSPACE_BINDING, "/repos/alpha", created.profileId);

		const resolved = await invoke<EffectiveWorkspaceAccountsResolution>(
			AGENT_ACCOUNTS_CHANNELS.RESOLVE_WORKSPACE,
			"/repos/alpha/apps/web",
		);
		expect(resolved.source).toBe("workspace");
		expect(resolved.profile.id).toBe(created.profileId);
		expect(resolved.claude.accountId).toBe(imported.accountId);
		expect(resolved.envOverrides).toEqual({ CUSTOM_ENV: "alpha" });
	});
});
