import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { getClientUserAgent } from "@vetta/ai";
import { session } from "electron";
import type {
	ResolvedProviderAccount,
	SubscriptionProvider,
	SubscriptionUsage,
} from "../../shared/agent-accounts-ipc.js";
import { BROWSER_PARTITION } from "../../shared/browser-policy.js";
import { GROK_PRESET_PROVIDER_ID } from "../../shared/grok-oauth.js";
import { compareCliSemver, parseCliSemver } from "../environment-doctor/cli-catalog.js";
import { whenPathFixed } from "../fix-path.js";
import { readClaudeIdentityFromDir } from "./claude-account.js";
import { parseCodexAuthContents } from "./codex-account.js";
import { getDesktopAgentAccountsService } from "./host.js";
import { nonEmpty, parseSubscriptionWindows, record } from "./subscription-windows.js";

const run = promisify(execFile);
const inFlight = new Map<string, Promise<SubscriptionUsage>>();

async function readLogin(path: string): Promise<string | null> {
	try {
		const stat = await lstat(path);
		if (!stat.isFile() || stat.size > 1024 * 1024) return null;
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

function reading(
	provider: SubscriptionProvider,
	data: unknown,
	account: string | null = null,
	plan: string | null = null,
): SubscriptionUsage {
	const parsed = parseSubscriptionWindows(provider, data, plan);
	if (!parsed.windows.length) return { status: "unsupported" };
	return { status: "ok", ...parsed, account, updatedAt: Date.now() };
}

const endpoints = {
	codex: "https://chatgpt.com/backend-api/wham/usage",
	grok: "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
};

async function oauthUsage(
	provider: keyof typeof endpoints,
	token: string | null,
	headers: Record<string, string>,
	account?: string | null,
	plan?: string | null,
): Promise<SubscriptionUsage> {
	if (!token) return { status: "login" };
	const response = await fetch(endpoints[provider], {
		headers: {
			"User-Agent": getClientUserAgent(),
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
			...headers,
		},
		signal: AbortSignal.timeout(10000),
		redirect: "error",
		credentials: "omit",
	});
	return responseError(response) ?? reading(provider, await response.json(), account, plan);
}

async function codexUsage(account: ResolvedProviderAccount): Promise<SubscriptionUsage> {
	if (account.authMode === "api-key") return { status: "apiKey" };
	const file = await readLogin(
		join(
			account.homeDir ?? getDesktopAgentAccountsService().getSnapshot().codex.systemDefault.codexHome,
			"auth.json",
		),
	);
	if (!file) return { status: "login" };
	const identity = parseCodexAuthContents(file);
	if (identity.authMode !== "oauth") return { status: identity.authMode === "api-key" ? "apiKey" : "login" };
	const tokens = record(record(JSON.parse(file)).tokens);
	const token = nonEmpty(tokens.access_token ?? tokens.accessToken);
	const headers: Record<string, string> = {};
	if (identity.providerAccountId) headers["ChatGPT-Account-Id"] = identity.providerAccountId;
	return oauthUsage("codex", token, headers, account.isManaged ? account.label : identity.email, identity.planLabel);
}

async function dashboard(url: string): Promise<Response> {
	return session.fromPartition(BROWSER_PARTITION).fetch(url, {
		credentials: "include",
		redirect: "manual",
		signal: AbortSignal.timeout(10000),
		cache: "no-store",
	});
}

function responseError(response: Response): SubscriptionUsage | null {
	if (response.status === 429) return { status: "limited" };
	if (
		response.status === 401 ||
		response.status === 403 ||
		(response.status >= 300 && response.status < 400) ||
		response.headers.get("content-type")?.includes("text/html")
	)
		return { status: "login" };
	return response.ok ? null : { status: "failed" };
}

async function claudeUsage(account: ResolvedProviderAccount): Promise<SubscriptionUsage> {
	if (account.authMode === "api-key") return { status: "apiKey" };
	const identity = account.homeDir
		? readClaudeIdentityFromDir(account.homeDir)
		: getDesktopAgentAccountsService().getSnapshot().claude.systemDefault;
	const response = await dashboard("https://claude.ai/api/organizations");
	const error = responseError(response);
	if (error) return error;
	const raw: unknown = await response.json();
	if (!Array.isArray(raw)) return { status: "unsupported" };
	const organizations = raw
		.map(record)
		.filter((org) => typeof org.uuid === "string" && /^[a-z0-9-]+$/i.test(org.uuid));
	// Do not guess between organizations or use a different organization for a routed profile.
	const org = identity.organizationUuid
		? organizations.find((item) => item.uuid === identity.organizationUuid)
		: !account.isManaged && organizations.length === 1
			? organizations[0]
			: null;
	if (!org) return { status: "organization" };
	const usage = await dashboard(`https://claude.ai/api/organizations/${org.uuid}/usage`);
	return (
		responseError(usage) ?? reading("claude", await usage.json(), nonEmpty(org.name) ?? identity.organizationName)
	);
}

async function grokUsage(): Promise<SubscriptionUsage> {
	const { getSharedModelAuth } = await import("../agent-runtime/host-services.js");
	const auth = getSharedModelAuth();
	const login = auth.get(GROK_PRESET_PROVIDER_ID);
	if (!login) return { status: "login" };
	if (login.type !== "oauth") return { status: "apiKey" };
	if (login.expires <= Date.now() && !auth.getRuntimeApiKey(GROK_PRESET_PROVIDER_ID)) {
		await auth.getApiKey(GROK_PRESET_PROVIDER_ID);
	}
	const current = auth.get(GROK_PRESET_PROVIDER_ID);
	if (current?.type !== "oauth" || current.expires <= Date.now()) return { status: "login" };
	return oauthUsage("grok", nonEmpty(current.access), { "X-XAI-Token-Auth": "xai-grok-cli" });
}

async function cursorUsage(): Promise<SubscriptionUsage> {
	const response = await dashboard("https://cursor.com/api/usage-summary");
	return responseError(response) ?? reading("cursor", await response.json());
}

async function antigravityUsage(): Promise<SubscriptionUsage> {
	await whenPathFixed();
	const options = {
		cwd: homedir(),
		windowsHide: true,
		maxBuffer: 512 * 1024,
		env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
	};
	try {
		// Older versions may treat an unknown command as a paid model request.
		const info = await run("agy", ["--version"], { ...options, timeout: 5000 });
		const version = parseCliSemver(info.stdout || info.stderr);
		if (!version || compareCliSemver(version, "1.5.22") < 0) return { status: "cli" };
		const result = await run("agy", ["usage", "--output-format", "json"], { ...options, timeout: 20000 });
		const json = result.stdout.trim();
		return reading("agy", JSON.parse(json.slice(json.indexOf("{"), json.lastIndexOf("}") + 1)));
	} catch {
		return { status: "cli" };
	}
}

function query(provider: SubscriptionProvider, account: ResolvedProviderAccount | null): Promise<SubscriptionUsage> {
	switch (provider) {
		case "grok":
			return grokUsage();
		case "agy":
			return antigravityUsage();
		case "cursor":
			return cursorUsage();
		case "claude":
			return account ? claudeUsage(account) : Promise.resolve({ status: "login" });
		case "codex":
			return account ? codexUsage(account) : Promise.resolve({ status: "login" });
	}
}

export async function getSubscriptionUsage(
	provider: SubscriptionProvider,
	cwd: string,
	spaceId: string,
): Promise<SubscriptionUsage> {
	try {
		const account =
			provider === "codex" || provider === "claude"
				? (await getDesktopAgentAccountsService().resolveForWorkspace(cwd, spaceId))[provider]
				: null;
		const key = JSON.stringify([provider, account?.accountId, account?.email, account?.label]);
		const pending = inFlight.get(key);
		if (pending) return pending;
		// Never serialize upstream messages, command output or credentials across IPC.
		const request = query(provider, account)
			.catch((): SubscriptionUsage => ({ status: "failed" }))
			.finally(() => inFlight.delete(key));
		inFlight.set(key, request);
		return request;
	} catch {
		return { status: "failed" };
	}
}
