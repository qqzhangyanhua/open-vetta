import type { RuntimeConfigurationJsonObject } from "@vetta/runtime-core/configuration";
import type {
	DesktopRuntimeConfigurationCatalog,
	DesktopRuntimeConfigurationChangedEvent,
} from "../preload/api-types/runtime-configuration.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

export const RUNTIME_CONFIGURATION_CHANNELS = {
	LIST: invokeChannel<[], DesktopRuntimeConfigurationCatalog>("vetta:runtime-configuration:list"),
	SET: invokeChannel<
		[configurationId: string, patch: RuntimeConfigurationJsonObject],
		DesktopRuntimeConfigurationCatalog
	>("vetta:runtime-configuration:set"),
	CHANGED: eventChannel<[event: DesktopRuntimeConfigurationChangedEvent]>("vetta:runtime-configuration:changed"),
} as const;
