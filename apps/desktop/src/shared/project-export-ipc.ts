import type { ProjectExportError, ProjectExportSuccess, ProjectImportSuccess } from "../preload/api-types/project.js";
import { invokeChannel } from "./ipc-contract.js";

export const PROJECT_EXPORT_CHANNELS = {
	EXPORT: invokeChannel<[projectDir: string], ProjectExportSuccess | ProjectExportError>("vetta:project:export"),
	IMPORT: invokeChannel<[], ProjectImportSuccess | ProjectExportError | null>("vetta:project:import"),
	READ_META: invokeChannel<[projectDir: string], Record<string, unknown> | null>("vetta:project:read-meta"),
} as const;
