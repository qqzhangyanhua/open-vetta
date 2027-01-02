import type { GitToolStatus, RuntimeStatus, RuntimesStatus, RuntimeType } from "../main/runtimes/types.js";
import type { ShellCandidate } from "../preload/api-types/system.js";
import { invokeChannel } from "./ipc-contract.js";

export const RUNTIMES_CHANNELS = {
	GET_STATUS: invokeChannel<[], RuntimesStatus>("vetta:runtimes:get-status"),
	REINSTALL: invokeChannel<[type: RuntimeType], RuntimeStatus>("vetta:runtimes:reinstall"),
	REDETECT: invokeChannel<[], RuntimesStatus>("vetta:runtimes:redetect"),
	INSTALL_GIT: invokeChannel<[], GitToolStatus>("vetta:runtimes:install-git"),
	LIST_SHELL_CANDIDATES: invokeChannel<[], ShellCandidate[]>("vetta:runtimes:list-shell-candidates"),
	PROBE_SHELL_VERSIONS: invokeChannel<[paths: readonly string[]], ShellCandidate[]>(
		"vetta:runtimes:probe-shell-versions",
	),
	GET_SHELL_PATH: invokeChannel<[], string | null>("vetta:runtimes:get-shell-path"),
	SET_SHELL_PATH: invokeChannel<[path: string | null], void>("vetta:runtimes:set-shell-path"),
} as const;
