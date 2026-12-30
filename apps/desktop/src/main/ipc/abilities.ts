import { app, BrowserWindow } from "electron";
import type {
	AbilityInstallMetadata,
	AbilityInstallOrigin,
	AddMarketplaceSourceInput,
	OpenMarketplaceMcpRuntimeProgress,
	UpdateMarketplaceSourceInput,
} from "../../preload/api-types/abilities.js";
import { ABILITIES_CHANNELS } from "../../shared/abilities-ipc.js";
import { sendIpc } from "../../shared/ipc-contract.js";
import { readAbilityLedger, recordAbilityInstall } from "../abilities/ability-ledger.js";
import { DEFAULT_MARKETPLACE_SOURCE_ID } from "../abilities/open-marketplace/official-marketplace-source.js";
import { getOpenMarketplaceManager } from "../abilities/open-marketplace/open-marketplace-manager.js";
import { listLocalAbilityPresentations } from "../abilities/presentation/local-ability-presentations.js";
import { recordAppMonitorEvent } from "../app-monitor/app-monitor-service.js";
import { readMcpConfig } from "../mcp/mcp-settings-service.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

function requireString(value: unknown, field: string): string {
	if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string`);
	return value;
}

const MAX_MARKETPLACE_CREDENTIAL_LENGTH = 1024;

function parseMarketplaceCredential(value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error("credential must be a string");
	if (value.length > MAX_MARKETPLACE_CREDENTIAL_LENGTH) throw new Error("credential is too long");
	return value;
}

function parseAddSourceInput(value: unknown): AddMarketplaceSourceInput {
	if (value == null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("addMarketplaceSource requires an input object");
	}
	const input = value as Record<string, unknown>;
	if (input.name !== undefined && typeof input.name !== "string") throw new Error("name must be a string");
	if (input.ref !== undefined && typeof input.ref !== "string") throw new Error("ref must be a string");
	const credential = parseMarketplaceCredential(input.credential);
	return {
		repository: requireString(input.repository, "repository"),
		...(typeof input.name === "string" ? { name: input.name } : {}),
		...(typeof input.ref === "string" ? { ref: input.ref } : {}),
		...(credential === undefined ? {} : { credential }),
	};
}

function parseUpdateSourceInput(value: unknown): UpdateMarketplaceSourceInput {
	if (value == null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("updateMarketplaceSource requires an input object");
	}
	const input = value as Record<string, unknown>;
	if (input.name !== undefined && typeof input.name !== "string") throw new Error("name must be a string");
	if (input.ref !== undefined && typeof input.ref !== "string") throw new Error("ref must be a string");
	if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
		throw new Error("enabled must be a boolean");
	}
	if (input.autoUpdate !== undefined && typeof input.autoUpdate !== "boolean") {
		throw new Error("autoUpdate must be a boolean");
	}
	const credential = parseMarketplaceCredential(input.credential);
	return {
		...(typeof input.name === "string" ? { name: input.name } : {}),
		...(typeof input.ref === "string" ? { ref: input.ref } : {}),
		...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
		...(typeof input.autoUpdate === "boolean" ? { autoUpdate: input.autoUpdate } : {}),
		...(credential === undefined ? {} : { credential }),
	};
}

function parseAbilityInstallOrigin(value: unknown): AbilityInstallOrigin | undefined {
	if (value === undefined) return undefined;
	if (value == null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("origin must be an object");
	}
	const origin = value as Record<string, unknown>;
	if (origin.kind === "server") return { kind: "server" };
	if (origin.kind !== "github-marketplace") throw new Error("origin kind is invalid");
	return {
		kind: "github-marketplace",
		...(origin.sourceId === undefined ? {} : { sourceId: requireString(origin.sourceId, "origin.sourceId") }),
		marketplace: requireString(origin.marketplace, "origin.marketplace"),
		marketplaceVersion: requireString(origin.marketplaceVersion, "origin.marketplaceVersion"),
		repository: requireString(origin.repository, "origin.repository"),
		...(origin.ref === undefined ? {} : { ref: requireString(origin.ref, "origin.ref") }),
	};
}

function parseMcpInstallMetadata(value: unknown): AbilityInstallMetadata | undefined {
	if (value === undefined) return undefined;
	if (value == null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("recordMcpInstall metadata must be an object");
	}
	const metadata = value as Record<string, unknown>;
	if (
		metadata.configVersion !== undefined &&
		(typeof metadata.configVersion !== "number" ||
			!Number.isInteger(metadata.configVersion) ||
			metadata.configVersion < 1)
	) {
		throw new Error("configVersion must be a positive integer");
	}
	const origin = parseAbilityInstallOrigin(metadata.origin);
	const catalogId = metadata.catalogId === undefined ? undefined : requireString(metadata.catalogId, "catalogId");
	const slug = metadata.slug === undefined ? undefined : requireString(metadata.slug, "slug");
	const runtimeName =
		metadata.runtimeName === undefined ? undefined : requireString(metadata.runtimeName, "runtimeName");
	return {
		...(origin ? { origin } : {}),
		...(typeof metadata.configVersion === "number" ? { configVersion: metadata.configVersion } : {}),
		...(catalogId ? { catalogId } : {}),
		...(slug ? { slug } : {}),
		...(runtimeName ? { runtimeName } : {}),
	};
}

export function registerAbilitiesIpc(): () => void {
	const openMarketplace = getOpenMarketplaceManager(app.getVersion());
	const unsubscribeFromUpdates = openMarketplace.subscribeToUpdates(() => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (!win.isDestroyed()) sendIpc(win.webContents, ABILITIES_CHANNELS.OPEN_MARKETPLACES_UPDATED);
		}
	});
	return composeDisposers(
		unsubscribeFromUpdates,
		// 一次性下发全量台账；读取时顺带剔除漂移条目（ADR-0049）。
		handleIpc(ABILITIES_CHANNELS.GET_LEDGER, () => readAbilityLedger()),
		handleIpc(ABILITIES_CHANNELS.LIST_LOCAL_PRESENTATIONS, () => listLocalAbilityPresentations()),
		handleIpc(ABILITIES_CHANNELS.LIST_OPEN_MARKETPLACE, async () => {
			const { source: _source, ...snapshot } = await openMarketplace.listSource(DEFAULT_MARKETPLACE_SOURCE_ID);
			return snapshot;
		}),
		handleIpc(ABILITIES_CHANNELS.REFRESH_OPEN_MARKETPLACE, async () => {
			const { source: _source, ...snapshot } = await openMarketplace.refreshSource(DEFAULT_MARKETPLACE_SOURCE_ID);
			return snapshot;
		}),
		handleIpc(ABILITIES_CHANNELS.LIST_OPEN_MARKETPLACES, () => openMarketplace.list()),
		handleIpc(ABILITIES_CHANNELS.REFRESH_OPEN_MARKETPLACES, () => openMarketplace.refresh()),
		handleIpc(ABILITIES_CHANNELS.LIST_MARKETPLACE_SOURCES, () => openMarketplace.listSources()),
		handleIpc(ABILITIES_CHANNELS.ADD_MARKETPLACE_SOURCE, (_event, input) =>
			openMarketplace.addSource(parseAddSourceInput(input)),
		),
		handleIpc(ABILITIES_CHANNELS.UPDATE_MARKETPLACE_SOURCE, (_event, id, input) =>
			openMarketplace.updateSource(requireString(id, "id"), parseUpdateSourceInput(input)),
		),
		handleIpc(ABILITIES_CHANNELS.CLEAR_MARKETPLACE_SOURCE_CREDENTIAL, (_event, id) =>
			openMarketplace.clearSourceCredential(requireString(id, "id")),
		),
		handleIpc(ABILITIES_CHANNELS.REMOVE_MARKETPLACE_SOURCE, (_event, id) =>
			openMarketplace.removeSource(requireString(id, "id")),
		),
		handleIpc(ABILITIES_CHANNELS.REFRESH_MARKETPLACE_SOURCE, (_event, id) =>
			openMarketplace.refreshSource(requireString(id, "id")),
		),
		handleIpc(ABILITIES_CHANNELS.INSTALL_OPEN_ABILITY, async (_event, type, slug, sourceId) => {
			if ((type !== "skill" && type !== "plugin") || typeof slug !== "string" || !slug.trim()) {
				throw new Error("installOpenAbility requires a skill/plugin type and non-empty slug");
			}
			const resolvedSourceId = sourceId === undefined ? undefined : requireString(sourceId, "sourceId");
			await openMarketplace.install(type, slug, resolvedSourceId);
		}),
		handleIpc(ABILITIES_CHANNELS.PREPARE_OPEN_MCP_ABILITY, (event, slug, sourceId) => {
			const resolvedSourceId = sourceId === undefined ? undefined : requireString(sourceId, "sourceId");
			const progress = (payload: OpenMarketplaceMcpRuntimeProgress): void => {
				if (!event.sender.isDestroyed()) sendIpc(event.sender, ABILITIES_CHANNELS.MCP_RUNTIME_PROGRESS, payload);
			};
			return openMarketplace.prepareMcp(requireString(slug, "slug"), resolvedSourceId, progress);
		}),
		handleIpc(ABILITIES_CHANNELS.GET_OPEN_MCP_SETUP_STATUS, () => openMarketplace.mcpSetupStatus()),
		handleIpc(ABILITIES_CHANNELS.REMOVE_OPEN_MCP_RUNTIME, (_event, slug, sourceId) => {
			const resolvedSourceId =
				sourceId === undefined ? DEFAULT_MARKETPLACE_SOURCE_ID : requireString(sourceId, "sourceId");
			return openMarketplace.removeMcpRuntime(requireString(slug, "slug"), resolvedSourceId);
		}),
		// 市场 MCP 装完后补记台账：mcp.json 由渲染层整份覆写，主进程无从得知市场版本。
		// 只接受确实已写进 mcp.json 的 server，避免渲染层写出幽灵条目。
		handleIpc(ABILITIES_CHANNELS.RECORD_MCP_INSTALL, async (_event, runtimeName, version, metadata) => {
			if (typeof runtimeName !== "string" || typeof version !== "string") {
				throw new Error("recordMcpInstall requires runtimeName and version strings");
			}
			if (!runtimeName.trim() || !version.trim()) return;
			const parsedMetadata = parseMcpInstallMetadata(metadata);
			if (parsedMetadata?.runtimeName && parsedMetadata.runtimeName !== runtimeName) {
				throw new Error("metadata.runtimeName must match runtimeName");
			}
			const config = await readMcpConfig();
			if (!config.mcpServers[runtimeName]) return;
			const previous = readAbilityLedger()[`mcp:${runtimeName}`];
			recordAbilityInstall("mcp", runtimeName, version, {
				...parsedMetadata,
				runtimeName,
			});
			if (parsedMetadata?.origin?.kind === "github-marketplace") {
				const origin = parsedMetadata.origin;
				recordAppMonitorEvent(
					{
						type: "resource.lifecycle",
						resourceKind: "mcp",
						resourceId: runtimeName,
						operation: previous ? "updated" : "installed",
						source: "market",
					},
					{
						version,
						installMode: "marketplace",
						artifactKind: "snapshot-source",
						...(origin.sourceId ? { marketplaceSourceId: origin.sourceId } : {}),
						marketplaceName: origin.marketplace,
						marketplaceVersion: origin.marketplaceVersion,
						marketplaceRepository: origin.repository,
						...(origin.ref ? { marketplaceRef: origin.ref } : {}),
					},
				);
			}
		}),
	);
}
