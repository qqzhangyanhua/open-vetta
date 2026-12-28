/**
 * OAuth credential registry for AI providers.
 *
 * Vetta does not ship built-in OAuth logins that reuse third-party client identities.
 * Extensions may register their own OAuth providers via `registerOAuthProvider()`.
 */

// Set up HTTP proxy for fetch() calls (respects HTTP_PROXY, HTTPS_PROXY env vars)
import "../http-proxy.js";

export * from "./types.js";
// xAI (Grok/X subscription)
export { loginXai, refreshXaiToken, xaiOAuthProvider } from "./xai.js";

import type { OAuthCredentials, OAuthProviderId, OAuthProviderInfo, OAuthProviderInterface } from "./types.js";
import { xaiOAuthProvider } from "./xai.js";

const oauthProviderRegistry = new Map<string, OAuthProviderInterface>([[xaiOAuthProvider.id, xaiOAuthProvider]]);

/**
 * Desktop 把 SuperGrok 登录写进 `auth.json` 的 `grok` 键，协议仍是 xAI。
 * 别名只用于查找，不进入 `getOAuthProviders()`，避免 CLI `login` 列表出现两项。
 */
const OAUTH_PROVIDER_ALIASES: Readonly<Record<string, string>> = {
	grok: "xai",
};

/**
 * Get an OAuth provider by ID
 */
export function getOAuthProvider(id: OAuthProviderId): OAuthProviderInterface | undefined {
	const registered = oauthProviderRegistry.get(id);
	if (registered) return registered;
	const alias = OAUTH_PROVIDER_ALIASES[id];
	return alias ? oauthProviderRegistry.get(alias) : undefined;
}

/**
 * Register a custom OAuth provider
 */
export function registerOAuthProvider(provider: OAuthProviderInterface): void {
	oauthProviderRegistry.set(provider.id, provider);
}

/**
 * Get all registered OAuth providers
 */
export function getOAuthProviders(): OAuthProviderInterface[] {
	return Array.from(oauthProviderRegistry.values());
}

/**
 * @deprecated Use getOAuthProviders() which returns OAuthProviderInterface[]
 */
export function getOAuthProviderInfoList(): OAuthProviderInfo[] {
	return getOAuthProviders().map((p) => ({
		id: p.id,
		name: p.name,
		available: true,
	}));
}

/**
 * Refresh token for any OAuth provider.
 * @deprecated Use getOAuthProvider(id).refreshToken() instead
 */
export async function refreshOAuthToken(
	providerId: OAuthProviderId,
	credentials: OAuthCredentials,
): Promise<OAuthCredentials> {
	const provider = getOAuthProvider(providerId);
	if (!provider) {
		throw new Error(`Unknown OAuth provider: ${providerId}`);
	}
	return provider.refreshToken(credentials);
}

/**
 * Get API key for a provider from OAuth credentials.
 * Automatically refreshes expired tokens.
 *
 * @returns API key string and updated credentials, or null if no credentials
 * @throws Error if refresh fails
 */
export async function getOAuthApiKey(
	providerId: OAuthProviderId,
	credentials: Record<string, OAuthCredentials>,
): Promise<{ newCredentials: OAuthCredentials; apiKey: string } | null> {
	const provider = getOAuthProvider(providerId);
	if (!provider) {
		throw new Error(`Unknown OAuth provider: ${providerId}`);
	}

	let creds = credentials[providerId];
	if (!creds) {
		return null;
	}

	// Refresh if expired
	if (Date.now() >= creds.expires) {
		try {
			creds = await provider.refreshToken(creds);
		} catch (_error) {
			throw new Error(`Failed to refresh OAuth token for ${providerId}`);
		}
	}

	const apiKey = provider.getApiKey(creds);
	return { newCredentials: creds, apiKey };
}
