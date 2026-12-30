import type { IpcRenderer } from "electron";
import { ABILITIES_CHANNELS } from "../../shared/abilities-ipc.js";
import type { DesktopApi } from "../api.js";
import { invokeIpc, onIpc } from "./helper.js";

export function createAbilitiesApi(ipc: IpcRenderer): Pick<DesktopApi, "abilities"> {
	return {
		abilities: {
			getLedger: () => invokeIpc(ipc, ABILITIES_CHANNELS.GET_LEDGER),
			listLocalPresentations: () => invokeIpc(ipc, ABILITIES_CHANNELS.LIST_LOCAL_PRESENTATIONS),
			recordMcpInstall: (runtimeName, version, metadata) =>
				invokeIpc(ipc, ABILITIES_CHANNELS.RECORD_MCP_INSTALL, runtimeName, version, metadata),
			listOpenMarketplace: () => invokeIpc(ipc, ABILITIES_CHANNELS.LIST_OPEN_MARKETPLACE),
			refreshOpenMarketplace: () => invokeIpc(ipc, ABILITIES_CHANNELS.REFRESH_OPEN_MARKETPLACE),
			listOpenMarketplaces: () => invokeIpc(ipc, ABILITIES_CHANNELS.LIST_OPEN_MARKETPLACES),
			refreshOpenMarketplaces: () => invokeIpc(ipc, ABILITIES_CHANNELS.REFRESH_OPEN_MARKETPLACES),
			listMarketplaceSources: () => invokeIpc(ipc, ABILITIES_CHANNELS.LIST_MARKETPLACE_SOURCES),
			addMarketplaceSource: (input) => invokeIpc(ipc, ABILITIES_CHANNELS.ADD_MARKETPLACE_SOURCE, input),
			updateMarketplaceSource: (id, input) =>
				invokeIpc(ipc, ABILITIES_CHANNELS.UPDATE_MARKETPLACE_SOURCE, id, input),
			clearMarketplaceSourceCredential: (id) =>
				invokeIpc(ipc, ABILITIES_CHANNELS.CLEAR_MARKETPLACE_SOURCE_CREDENTIAL, id),
			removeMarketplaceSource: (id) => invokeIpc(ipc, ABILITIES_CHANNELS.REMOVE_MARKETPLACE_SOURCE, id),
			refreshMarketplaceSource: (id) => invokeIpc(ipc, ABILITIES_CHANNELS.REFRESH_MARKETPLACE_SOURCE, id),
			onOpenMarketplacesUpdated: (handler) => onIpc(ipc, ABILITIES_CHANNELS.OPEN_MARKETPLACES_UPDATED, handler),
			installOpenAbility: (type, slug, sourceId) =>
				invokeIpc(ipc, ABILITIES_CHANNELS.INSTALL_OPEN_ABILITY, type, slug, sourceId),
			prepareOpenMcpAbility: (slug, sourceId) =>
				invokeIpc(ipc, ABILITIES_CHANNELS.PREPARE_OPEN_MCP_ABILITY, slug, sourceId),
			onMcpRuntimeProgress: (handler) => onIpc(ipc, ABILITIES_CHANNELS.MCP_RUNTIME_PROGRESS, handler),
			getOpenMcpSetupStatus: () => invokeIpc(ipc, ABILITIES_CHANNELS.GET_OPEN_MCP_SETUP_STATUS),
			removeOpenMcpRuntime: (slug, sourceId) =>
				invokeIpc(ipc, ABILITIES_CHANNELS.REMOVE_OPEN_MCP_RUNTIME, slug, sourceId),
		},
	};
}
