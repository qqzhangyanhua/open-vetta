import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AgentAccountSignInProgress,
	DEFAULT_WORKSPACE_PROFILE_ID,
	SYSTEM_AGENT_ACCOUNT_ID,
} from "../../shared/agent-accounts-ipc.js";
import { createExternalInvocationService, type ExternalInvocationProcess } from "../external-invocation/service.js";
import {
	assertClaudeManagedOwnership,
	describeClaudeManagedAccountDir,
	provisionClaudeManagedHome,
	readClaudeIdentityFromDir,
	sanitizeClaudeSettingsForManagedHome,
} from "./claude-account.js";
import {
	normalizeCodexConfigForManagedHome,
	parseCodexAuthContents,
	provisionCodexManagedHome,
} from "./codex-account.js";
import { applyLaunchEnvironmentOverlay, buildLaunchEnvironmentOverlay } from "./routing.js";
import { AgentAccountsService } from "./service.js";
import { AgentAccountsStore } from "./store.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeJwt(payload: Record<string, unknown>): string {
	const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
	const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
	return `${header}.${body}.signature`;
}

function createFakeChildProcess(): {
	child: ChildProcess;
	stdout: PassThrough;
	stderr: PassThrough;
	killedSignals: string[];
	exit: (code: number | null) => void;
} {
	const emitter = new EventEmitter();
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const killedSignals: string[] = [];
	const child = Object.assign(emitter, {
		stdout,
		stderr,
		kill(signal?: string) {
			killedSignals.push(signal ?? "SIGTERM");
			emitter.emit("close", null);
			return true;
		},
	}) as unknown as ChildProcess;
	return {
		child,
		stdout,
		stderr,
		killedSignals,
		exit(code: number | null) {
			emitter.emit("close", code);
		},
	};
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("Claude / Codex 多账号隔离与配置镜像", () => {
	it("Claude 托管目录共享非凭据配置并剥离系统 settings.json 中的密钥", () => {
		const root = createTempDir("vetta-claude-prov-");
		const fakeHome = join(root, "user-home");
		const managedRoot = join(root, "managed");
		const systemClaude = join(fakeHome, ".claude");
		mkdirSync(join(systemClaude, "skills", "my-skill"), { recursive: true });
		mkdirSync(join(systemClaude, "plugins"), { recursive: true });
		writeFileSync(join(systemClaude, "CLAUDE.md"), "# Global rules\n", "utf8");
		writeFileSync(
			join(systemClaude, "settings.json"),
			JSON.stringify({
				theme: "dark",
				env: {
					ANTHROPIC_API_KEY: "sk-ant-secret",
					CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret",
					CUSTOM_SAFE_FLAG: "1",
				},
			}),
			"utf8",
		);
		writeFileSync(
			join(fakeHome, ".claude.json"),
			JSON.stringify({
				oauthAccount: {
					emailAddress: "personal@example.com",
					organizationName: "Personal Org",
					organizationUuid: "org-1",
					accountUuid: "acc-1",
				},
			}),
			"utf8",
		);

		const homeDir = provisionClaudeManagedHome({
			managedRoot,
			accountId: "claude-work",
			userHome: fakeHome,
		});

		expect(readFileSync(join(homeDir, "CLAUDE.md"), "utf8")).toBe("@~/.claude/CLAUDE.md\n");
		expect(lstatSync(join(homeDir, "skills")).isSymbolicLink()).toBe(true);
		expect(lstatSync(join(homeDir, "plugins")).isSymbolicLink()).toBe(true);
		// 托管目录绝不自动拷贝系统 .claude.json 凭据
		expect(existsSync(join(homeDir, ".claude.json"))).toBe(false);

		const mirroredSettings = JSON.parse(readFileSync(join(homeDir, "settings.json"), "utf8")) as {
			theme: string;
			env: Record<string, string>;
		};
		expect(mirroredSettings.theme).toBe("dark");
		expect(mirroredSettings.env).toEqual({ CUSTOM_SAFE_FLAG: "1" });
		expect(sanitizeClaudeSettingsForManagedHome({ env: { ANTHROPIC_AUTH_TOKEN: "secret" } })).toEqual({});

		const ownership = assertClaudeManagedOwnership(managedRoot, "claude-work");
		expect(ownership.homeDir).toBe(homeDir);
		expect(() => describeClaudeManagedAccountDir(managedRoot, "../escape")).toThrow(/Invalid managed Claude/);

		const systemIdentity = readClaudeIdentityFromDir(systemClaude, { userHome: fakeHome });
		expect(systemIdentity.signedIn).toBe(true);
		expect(systemIdentity.email).toBe("personal@example.com");
		expect(systemIdentity.organizationName).toBe("Personal Org");
	});

	it("Codex 解析 JWT 身份并规范化 config.toml 为文件凭据存储", () => {
		const idToken = makeJwt({
			email: "eng@acme.dev",
			exp: 1_900_000_000,
			"https://api.openai.com/auth": {
				chatgpt_account_id: "acct-acme-1",
				chatgpt_plan_type: "pro",
				workspace_name: "Acme Engineering",
				workspace_account_id: "ws-acme-1",
				chatgpt_user_id: "user-42",
			},
		});
		const parsed = parseCodexAuthContents(
			JSON.stringify({
				auth_mode: "chatgpt",
				tokens: { id_token: idToken, account_id: "acct-acme-1" },
			}),
		);
		expect(parsed).toMatchObject({
			signedIn: true,
			authMode: "oauth",
			email: "eng@acme.dev",
			planLabel: "Pro",
			workspaceLabel: "Acme Engineering",
			providerAccountId: "acct-acme-1",
			workspaceAccountId: "ws-acme-1",
			expiresAt: 1_900_000_000_000,
		});

		const normalizedToml = normalizeCodexConfigForManagedHome(
			'model = "o3"\ncli_auth_credentials_store = "keyring"\n\n[mcp_servers.git]\ncommand = "git-mcp"\n',
		);
		expect(normalizedToml).toContain('cli_auth_credentials_store = "file"');
		expect(normalizedToml).not.toContain('"keyring"');
		expect(normalizedToml).toContain('model = "o3"');
		expect(normalizedToml).toContain("[mcp_servers.git]");

		const root = createTempDir("vetta-codex-prov-");
		const fakeHome = join(root, "user-home");
		const managedRoot = join(root, "managed");
		const systemCodex = join(fakeHome, ".codex");
		mkdirSync(join(systemCodex, "skills"), { recursive: true });
		writeFileSync(join(systemCodex, "config.toml"), 'model = "gpt-5"\n', "utf8");

		const managedHome = provisionCodexManagedHome({
			managedRoot,
			accountId: "codex-work",
			userHome: fakeHome,
		});
		const configText = readFileSync(join(managedHome, "config.toml"), "utf8");
		expect(configText).toContain('cli_auth_credentials_store = "file"');
		expect(configText).toContain('model = "gpt-5"');
		expect(lstatSync(join(managedHome, "skills")).isSymbolicLink()).toBe(true);
	});
});

describe("AgentAccountsService 导入、交互登录、取消与工作区 Profile 多级路由", () => {
	it("支持系统默认导入、交互登录（含链接/设备码提取与取消清理）及多级路由优先级", async () => {
		const root = createTempDir("vetta-accounts-svc-");
		const fakeHome = join(root, "user-home");
		const managedRoot = join(root, "managed");
		const storeFile = join(root, "agent-accounts.v1.json");
		const systemClaude = join(fakeHome, ".claude");
		const systemCodex = join(fakeHome, ".codex");
		mkdirSync(systemClaude, { recursive: true });
		mkdirSync(systemCodex, { recursive: true });

		writeFileSync(
			join(fakeHome, ".claude.json"),
			JSON.stringify({
				oauthAccount: {
					emailAddress: "personal@claude.dev",
					organizationName: "Personal",
					organizationUuid: "org-p",
					accountUuid: "acc-p",
				},
			}),
			"utf8",
		);
		const personalCodexToken = makeJwt({
			email: "personal@openai.dev",
			"https://api.openai.com/auth": {
				chatgpt_account_id: "acct-p",
				chatgpt_plan_type: "plus",
			},
		});
		writeFileSync(
			join(systemCodex, "auth.json"),
			JSON.stringify({ auth_mode: "chatgpt", tokens: { id_token: personalCodexToken } }),
			"utf8",
		);

		const progressLog: Array<AgentAccountSignInProgress | null> = [];
		const spawnedCalls: Array<{ cmd: string; args: readonly string[]; env: Record<string, string> }> = [];
		const cancelledChildren: Array<ReturnType<typeof createFakeChildProcess>> = [];
		let idSeq = 0;

		const service = new AgentAccountsService({
			store: new AgentAccountsStore(storeFile),
			managedRoot,
			userHome: fakeHome,
			env: {
				PATH: "/usr/bin:/bin",
				CLAUDE_CODE_OAUTH_TOKEN: "stale-host-token",
				OPENAI_API_KEY: "sk-host-key",
			},
			createId: () => `id${++idSeq}`,
			resolveSpaceIdForCwd: (cwd) => (cwd.startsWith("/spaces/client") ? "space-client" : null),
			onSignInProgress: (progress) => progressLog.push(progress),
			spawnSignInProcess: (cmd, args, opts) => {
				spawnedCalls.push({ cmd, args, env: opts.env });
				const fake = createFakeChildProcess();
				if (cmd === "claude" && spawnedCalls.length === 1) {
					setTimeout(() => {
						fake.stdout.write("Open https://claude.ai/oauth/authorize?code=123\n");
						writeFileSync(
							join(opts.env.CLAUDE_CONFIG_DIR ?? "", ".claude.json"),
							JSON.stringify({
								oauthAccount: {
									emailAddress: "work@company.dev",
									organizationName: "Acme Corp",
									organizationUuid: "org-acme",
									accountUuid: "acc-acme",
								},
							}),
							"utf8",
						);
						fake.exit(0);
					}, 10);
				} else if (cmd === "codex" && args.includes("--device-auth")) {
					setTimeout(() => {
						fake.stdout.write("Visit https://auth.openai.com/device and enter code ABCD-9876\n");
						const workToken = makeJwt({
							email: "work@company.dev",
							"https://api.openai.com/auth": {
								chatgpt_account_id: "acct-work",
								chatgpt_plan_type: "team",
								workspace_name: "Acme Team",
							},
						});
						writeFileSync(
							join(opts.env.CODEX_HOME ?? "", "auth.json"),
							JSON.stringify({ auth_mode: "chatgpt", tokens: { id_token: workToken } }),
							"utf8",
						);
						fake.exit(0);
					}, 10);
				} else {
					cancelledChildren.push(fake);
				}
				return fake.child;
			},
		});

		// 1. 快照导入系统默认 Claude & Codex 账号
		const importedClaude = await service.importSystemAccount({ provider: "claude", activate: true });
		const importedCodex = await service.importSystemAccount({ provider: "codex", activate: true });
		expect(importedClaude.snapshot.claude.accounts[0]?.email).toBe("personal@claude.dev");
		expect(importedCodex.snapshot.codex.accounts[0]?.planLabel).toBe("Plus");

		// 2. 交互式登录新的工作 Claude 账号（剥离宿主的 CLAUDE_CODE_OAUTH_TOKEN）
		const workClaude = await service.startClaudeSignIn({ label: "Acme Claude" });
		expect(workClaude.snapshot.claude.accounts).toHaveLength(2);
		expect(spawnedCalls[0]?.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
		expect(spawnedCalls[0]?.env.CLAUDE_CONFIG_DIR).toContain(workClaude.accountId);
		expect(progressLog.some((p) => p?.authUrl?.includes("https://claude.ai/oauth/authorize"))).toBe(true);

		// 3. 交互式设备码登录工作 Codex 账号（强制 file 凭据存储并剥离 OPENAI_API_KEY）
		const workCodex = await service.startCodexSignIn({ label: "Acme Codex", deviceAuth: true });
		expect(spawnedCalls[1]?.args).toEqual(["-c", "cli_auth_credentials_store=file", "login", "--device-auth"]);
		expect(spawnedCalls[1]?.env.OPENAI_API_KEY).toBeUndefined();
		expect(progressLog.some((p) => p?.deviceCode === "ABCD-9876")).toBe(true);
		const savedWorkCodex = workCodex.snapshot.codex.accounts.find((a) => a.id === workCodex.accountId);
		expect(savedWorkCodex?.workspaceLabel).toBe("Acme Team");

		// 4. 取消进行中的登录会终止子进程并清理未完成的新账号目录
		const cancelledPromise = service.startClaudeSignIn({ label: "Cancelled" });
		await new Promise((r) => setTimeout(r, 15));
		expect(service.cancelSignIn()).toBe(true);
		await expect(cancelledPromise).rejects.toThrow(/cancelled/i);
		expect(cancelledChildren[0]?.killedSignals.length).toBeGreaterThan(0);
		expect(service.getSnapshot().claude.accounts).toHaveLength(2);

		// 5. 创建工作区 Profile 并验证多级路由优先级（路径前缀 > Space > 全局激活 Profile）
		const workProfile = await service.createProfile({
			name: "Acme Work",
			color: "emerald",
			claudeAccountId: workClaude.accountId,
			codexAccountId: workCodex.accountId,
			envOverrides: {
				ANTHROPIC_BASE_URL: "https://gateway.acme.internal",
				PATH: "/should-be-filtered",
				CLAUDE_CONFIG_DIR: "/should-be-filtered",
			},
		});
		const clientProfile = await service.createProfile({
			name: "Client Space",
			color: "amber",
			claudeAccountId: SYSTEM_AGENT_ACCOUNT_ID,
			codexAccountId: importedCodex.accountId,
		});

		await service.setWorkspaceBinding("/work/acme", workProfile.profileId);
		await service.setSpaceBinding("space-client", clientProfile.profileId);

		// 子目录命中项目路径绑定（优先级最高）
		const workRes = await service.resolveForWorkspace("/work/acme/packages/web");
		expect(workRes.source).toBe("workspace");
		expect(workRes.profile.id).toBe(workProfile.profileId);
		expect(workRes.claude.accountId).toBe(workClaude.accountId);
		expect(workRes.codex.accountId).toBe(workCodex.accountId);
		expect(workRes.envOverrides).toEqual({ ANTHROPIC_BASE_URL: "https://gateway.acme.internal" });

		const overlay = buildLaunchEnvironmentOverlay(workRes);
		expect(overlay.claudeConfigDir).toContain(workClaude.accountId);
		expect(overlay.codexHome).toContain(workCodex.accountId);
		expect(overlay.unsetKeys).toContain("CLAUDE_CODE_OAUTH_TOKEN");
		expect(overlay.unsetKeys).toContain("OPENAI_API_KEY");

		const applied = applyLaunchEnvironmentOverlay(
			{
				PATH: "/usr/bin",
				CLAUDE_CODE_OAUTH_TOKEN: "host-leak",
				OPENAI_API_KEY: "sk-leak",
			},
			overlay,
		);
		expect(applied.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
		expect(applied.OPENAI_API_KEY).toBeUndefined();
		expect(applied.CLAUDE_CONFIG_DIR).toBe(overlay.claudeConfigDir);
		expect(applied.CODEX_HOME).toBe(overlay.codexHome);
		expect(applied.VETTA_WORKSPACE_PROFILE).toBe(workProfile.profileId);
		expect(applied.ANTHROPIC_BASE_URL).toBe("https://gateway.acme.internal");

		// Space 绑定命中次优先级
		const spaceRes = await service.resolveForWorkspace("/spaces/client/repo");
		expect(spaceRes.source).toBe("space");
		expect(spaceRes.matchedSpaceId).toBe("space-client");
		expect(spaceRes.claude.accountId).toBe(SYSTEM_AGENT_ACCOUNT_ID);
		expect(spaceRes.codex.accountId).toBe(importedCodex.accountId);

		// 未命中绑定时回落到全局激活 Profile，再回落全局激活账号
		const defaultRes = await service.resolveForWorkspace("/tmp/random-project");
		expect(defaultRes.source).toBe("active-profile");
		expect(defaultRes.profile.id).toBe(DEFAULT_WORKSPACE_PROFILE_ID);
		expect(defaultRes.claude.accountId).toBe(importedClaude.accountId);
		expect(defaultRes.codex.accountId).toBe(importedCodex.accountId);

		// 6. 删除 Profile 后自动清理绑定并回退默认 Profile；删除托管账号后清理其目录与引用
		await service.selectActiveProfile(workProfile.profileId);
		const afterDeleteProfile = await service.deleteProfile(workProfile.profileId);
		expect(afterDeleteProfile.activeProfileId).toBe(DEFAULT_WORKSPACE_PROFILE_ID);
		expect(afterDeleteProfile.workspaceBindings["/work/acme"]).toBeUndefined();

		const workClaudeHome = describeClaudeManagedAccountDir(managedRoot, workClaude.accountId).homeDir;
		expect(existsSync(workClaudeHome)).toBe(true);
		await service.removeAccount("claude", workClaude.accountId);
		expect(existsSync(workClaudeHome)).toBe(false);
	});

	it("外部 Agent 启动通过 resolveLaunchEnvironment 注入托管账号并锁定会话根目录", async () => {
		const root = createTempDir("vetta-ext-inv-accounts-");
		const managedClaudeHome = join(root, "managed-claude");
		const sessionsDir = join(managedClaudeHome, "projects");
		const workCwd = join(root, "repo");
		mkdirSync(workCwd, { recursive: true });
		// Claude Code 按规范化 cwd 编码目录名查找会话 jsonl
		const encodedProjectDir = join(sessionsDir, workCwd.replace(/[^a-zA-Z0-9]/g, "-"));
		mkdirSync(encodedProjectDir, { recursive: true });

		const capturedStarts: Array<{
			file: string;
			env?: Readonly<Record<string, string>>;
			unsetEnvKeys?: readonly string[];
		}> = [];
		let exitListener: ((event: { exitCode: number | null }) => void) | undefined;

		const service = createExternalInvocationService({
			processes: {
				async start(options) {
					capturedStarts.push({
						file: options.file,
						env: options.env,
						unsetEnvKeys: options.unsetEnvKeys,
					});
					const proc: ExternalInvocationProcess = {
						onData: () => () => {},
						onExit: (listener) => {
							exitListener = listener;
							return () => {};
						},
						write: () => {},
						resize: () => {},
						kill: () => {},
					};
					return proc;
				},
			},
			entries: {
				append: () => {},
				list: () => [],
				forget: () => {},
			},
			artifactDirectory: (sessionId) => join(root, "artifacts", sessionId),
			clock: { now: () => Date.now() },
			ids: { next: () => "inv-1" },
			resolveLaunchEnvironment: async ({ agentId }) => {
				if (agentId !== "claude-code") return null;
				return {
					env: { CLAUDE_CONFIG_DIR: managedClaudeHome, VETTA_WORKSPACE_PROFILE: "work" },
					unsetEnvKeys: ["CLAUDE_CODE_OAUTH_TOKEN"],
					sessionsRoot: sessionsDir,
				};
			},
		});

		await service.start({
			sessionId: "s-1",
			cwd: workCwd,
			prompt: "check status",
			agentId: "claude-code",
		});

		expect(capturedStarts).toHaveLength(1);
		expect(capturedStarts[0]?.file).toBe("claude");
		expect(capturedStarts[0]?.env?.CLAUDE_CONFIG_DIR).toBe(managedClaudeHome);
		expect(capturedStarts[0]?.env?.VETTA_WORKSPACE_PROFILE).toBe("work");
		expect(capturedStarts[0]?.unsetEnvKeys).toEqual(["CLAUDE_CODE_OAUTH_TOKEN"]);
		exitListener?.({ exitCode: 0 });
	});
});
