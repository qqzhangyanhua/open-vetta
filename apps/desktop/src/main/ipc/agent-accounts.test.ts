import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipcMocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	removed: [] as string[],
}));

vi.mock("electron", () => ({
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
