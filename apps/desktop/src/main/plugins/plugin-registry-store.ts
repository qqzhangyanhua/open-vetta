import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InstalledPlugin } from "../../preload/api-types/plugins.js";
import { effectivePluginCommands, effectivePluginPermissions } from "./plugin-permission-policy.js";

export type PluginRegistry = Record<string, InstalledPlugin>;
export type SystemPluginPreferences = Record<string, { enabled: boolean; disabledCommands?: string[] }>;

interface FileStamp {
	readonly ino: number;
	readonly size: number;
	readonly mtimeMs: number;
}

function readStamp(path: string): FileStamp | null {
	try {
		const stats = statSync(path);
		return { ino: stats.ino, size: stats.size, mtimeMs: stats.mtimeMs };
	} catch {
		return null;
	}
}

function sameStamp(left: FileStamp, right: FileStamp): boolean {
	return left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs;
}

export class PluginRegistryStore {
	private cached: { readonly stamp: FileStamp; readonly registry: PluginRegistry } | undefined;

	constructor(
		private readonly path: string,
		private readonly pluginsBaseDir: string,
	) {}

	read(): PluginRegistry {
		const stamp = readStamp(this.path);
		if (!stamp) {
			this.cached = undefined;
			return {};
		}
		if (this.cached && sameStamp(this.cached.stamp, stamp)) {
			return structuredClone(this.cached.registry);
		}
		try {
			const registry = JSON.parse(readFileSync(this.path, "utf-8")) as PluginRegistry;
			for (const plugin of Object.values(registry)) {
				plugin.cliProviders ??= [];
				plugin.serviceProviders ??= [];
				plugin.allowedNetworkHosts ??= [];
				plugin.allowedBrowserHosts ??= [];
				plugin.styleUrls ??= [];
				plugin.activeVersion ??= plugin.version;
				plugin.defaultLocale ??= "zh";
				plugin.locales ??= {};
				plugin.source ??= "archive";
				plugin.required = false;
				// The user-editable registry is not a trust root.
				plugin.trustLevel = plugin.source === "remote" || plugin.source === "npm" ? "community" : "local";
				if (plugin.source !== "npm") plugin.distribution = undefined;
				plugin.permissions = effectivePluginPermissions(plugin.permissions ?? []);
				plugin.grantedPermissions = effectivePluginPermissions(plugin.grantedPermissions ?? []);
				plugin.declaredCommands = effectivePluginCommands(plugin.declaredCommands ?? []);
				plugin.grantedCommandNames = effectivePluginCommands(plugin.grantedCommandNames ?? []);
				plugin.rootPath = join(this.pluginsBaseDir, plugin.id, "versions", plugin.activeVersion);
			}
			this.cached = { stamp, registry: structuredClone(registry) };
			return registry;
		} catch {
			this.cached = undefined;
			return {};
		}
	}

	write(registry: PluginRegistry): void {
		mkdirSync(dirname(this.path), { recursive: true });
		writeFileSync(this.path, JSON.stringify(registry, null, 2), "utf-8");
		this.cached = undefined;
	}
}

export class SystemPluginPreferenceStore {
	private cached: { readonly stamp: FileStamp; readonly preferences: SystemPluginPreferences } | undefined;

	constructor(private readonly path: string) {}

	read(): SystemPluginPreferences {
		const stamp = readStamp(this.path);
		if (!stamp) {
			this.cached = undefined;
			return {};
		}
		if (this.cached && sameStamp(this.cached.stamp, stamp)) {
			return structuredClone(this.cached.preferences);
		}
		try {
			const preferences = JSON.parse(readFileSync(this.path, "utf-8")) as SystemPluginPreferences;
			this.cached = { stamp, preferences: structuredClone(preferences) };
			return preferences;
		} catch {
			this.cached = undefined;
			return {};
		}
	}

	write(preferences: SystemPluginPreferences): void {
		mkdirSync(dirname(this.path), { recursive: true });
		writeFileSync(this.path, JSON.stringify(preferences, null, 2), "utf-8");
		this.cached = undefined;
	}
}
