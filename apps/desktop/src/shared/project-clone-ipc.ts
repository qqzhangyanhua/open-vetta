import type { ProjectCloneInput, ProjectCloneResult } from "../preload/api-types/project.js";
import { invokeChannel } from "./ipc-contract.js";

export const PROJECT_CLONE_CHANNELS = {
	CLONE: invokeChannel<[input: ProjectCloneInput], ProjectCloneResult>("vetta:project:clone"),
	CANCEL: invokeChannel<[requestId: string], void>("vetta:project:clone-cancel"),
} as const;
