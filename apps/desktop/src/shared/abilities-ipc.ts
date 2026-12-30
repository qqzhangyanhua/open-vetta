import type {
	AbilityInstallMetadata,
	AbilityLedger,
	AddMarketplaceSourceInput,
	LocalAbilityPresentations,
	MarketplaceSource,
	OpenMarketplaceCatalog,
	OpenMarketplaceMcpRuntimeProgress,
	OpenMarketplaceSnapshot,
	OpenMarketplaceSourceSnapshot,
	UpdateMarketplaceSourceInput,
} from "../preload/api-types/abilities.js";
import type { McpServerConfigData } from "../preload/api-types/mcp.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

/** 能力模块的 IPC 合同（ADR-0198）：preload 和 main 都只从这里取通道。 */
export const ABILITIES_CHANNELS = {
	GET_LEDGER: invokeChannel<[], AbilityLedger>("vetta:abilities:get-ledger"),
	LIST_LOCAL_PRESENTATIONS: invokeChannel<[], LocalAbilityPresentations>("vetta:abilities:list-local-presentations"),
	RECORD_MCP_INSTALL: invokeChannel<[runtimeName: string, version: string, metadata?: AbilityInstallMetadata], void>(
		"vetta:abilities:record-mcp-install",
	),
	LIST_OPEN_MARKETPLACE: invokeChannel<[], OpenMarketplaceSnapshot>("vetta:abilities:list-open-marketplace"),
	REFRESH_OPEN_MARKETPLACE: invokeChannel<[], OpenMarketplaceSnapshot>("vetta:abilities:refresh-open-marketplace"),
	LIST_OPEN_MARKETPLACES: invokeChannel<[], OpenMarketplaceCatalog>("vetta:abilities:list-open-marketplaces"),
	REFRESH_OPEN_MARKETPLACES: invokeChannel<[], OpenMarketplaceCatalog>("vetta:abilities:refresh-open-marketplaces"),
	LIST_MARKETPLACE_SOURCES: invokeChannel<[], MarketplaceSource[]>("vetta:abilities:list-marketplace-sources"),
	ADD_MARKETPLACE_SOURCE: invokeChannel<[input: AddMarketplaceSourceInput], MarketplaceSource>(
		"vetta:abilities:add-marketplace-source",
	),
	UPDATE_MARKETPLACE_SOURCE: invokeChannel<[id: string, input: UpdateMarketplaceSourceInput], MarketplaceSource>(
		"vetta:abilities:update-marketplace-source",
	),
	CLEAR_MARKETPLACE_SOURCE_CREDENTIAL: invokeChannel<[id: string], void>(
		"vetta:abilities:clear-marketplace-source-credential",
	),
	REMOVE_MARKETPLACE_SOURCE: invokeChannel<[id: string], void>("vetta:abilities:remove-marketplace-source"),
	REFRESH_MARKETPLACE_SOURCE: invokeChannel<[id: string], OpenMarketplaceSourceSnapshot>(
		"vetta:abilities:refresh-marketplace-source",
	),
	INSTALL_OPEN_ABILITY: invokeChannel<[type: "skill" | "plugin", slug: string, sourceId?: string], void>(
		"vetta:abilities:install-open-ability",
	),
	PREPARE_OPEN_MCP_ABILITY: invokeChannel<[slug: string, sourceId?: string], McpServerConfigData>(
		"vetta:abilities:prepare-open-mcp-ability",
	),
	GET_OPEN_MCP_SETUP_STATUS: invokeChannel<[], Record<string, boolean>>("vetta:abilities:get-open-mcp-setup-status"),
	REMOVE_OPEN_MCP_RUNTIME: invokeChannel<[slug: string, sourceId?: string], void>(
		"vetta:abilities:remove-open-mcp-runtime",
	),
	/** main → renderer：后台同步激活了新快照，渲染端重新读取目录即可。 */
	OPEN_MARKETPLACES_UPDATED: eventChannel("vetta:abilities:open-marketplaces-updated"),
	/** main → renderer：受管 MCP 运行时的准备进度，只发给发起 prepare 的窗口。 */
	MCP_RUNTIME_PROGRESS: eventChannel<[progress: OpenMarketplaceMcpRuntimeProgress]>(
		"vetta:abilities:mcp-runtime-progress",
	),
} as const;
