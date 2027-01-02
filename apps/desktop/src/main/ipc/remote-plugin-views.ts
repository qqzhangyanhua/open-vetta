import {
	PLUGIN_REMOTE_VIEW_CHANNELS,
	type PluginRemoteCallResult,
	type PluginRemoteViewSlot,
} from "../../shared/plugin-remote-views-ipc.js";
import type { RemotePluginCallBridge } from "../remote-control/remote-plugin-call.js";
import type { RemotePluginViewsHost } from "../remote-control/remote-plugin-views.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

export interface RemotePluginViewsIpcDependencies {
	readonly views: Pick<RemotePluginViewsHost, "setSlots">;
	readonly calls: Pick<RemotePluginCallBridge, "respond" | "dispose">;
}

function asSlots(value: unknown): PluginRemoteViewSlot[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((item): PluginRemoteViewSlot[] => {
		const { toolName, pluginId } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
		return typeof toolName === "string" && toolName && typeof pluginId === "string" && pluginId
			? [{ toolName, pluginId }]
			: [];
	});
}

function asCallResult(value: unknown): PluginRemoteCallResult {
	const record = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
	if (record.ok === true) return { ok: true, value: record.value };
	return {
		ok: false,
		code: record.code === "inactive" ? "inactive" : "failed",
		message: typeof record.message === "string" ? record.message : "The plugin call failed",
	};
}

/** The renderer's side of phones rendering plugin tool-call views (ADR-0173). */
export function registerRemotePluginViewsIpc({ views, calls }: RemotePluginViewsIpcDependencies): () => void {
	return composeDisposers(
		handleIpc(PLUGIN_REMOTE_VIEW_CHANNELS.SET_SLOTS, (_event, slots) => {
			views.setSlots(asSlots(slots));
		}),
		handleIpc(PLUGIN_REMOTE_VIEW_CHANNELS.CALL_RESPONSE, (_event, requestId, result) => {
			if (typeof requestId === "string") calls.respond(requestId, asCallResult(result));
		}),
		() => calls.dispose(),
	);
}
