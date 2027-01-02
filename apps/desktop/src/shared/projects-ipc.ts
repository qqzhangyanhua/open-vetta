import type { ProjectEntrySnapshot, ProjectListSnapshot } from "../preload/api-types/project.js";
import { eventChannel, invokeChannel } from "./ipc-contract.js";

/**
 * 项目列表 CRUD 与变更广播（ADR-0198）。
 *
 * 变更广播不带载荷：渲染进程收到信号后自己 `refreshProjects()` 重读配置。
 */
export const PROJECTS_CHANNELS = {
	LIST: invokeChannel<[], ProjectListSnapshot>("vetta:projects:list"),
	CREATE: invokeChannel<[input: { name: string; path?: string }], ProjectEntrySnapshot>("vetta:projects:create"),
	OPEN: invokeChannel<[input: { path: string; name?: string }], ProjectEntrySnapshot>("vetta:projects:open"),
	RENAME: invokeChannel<[input: { path: string; name: string }], ProjectEntrySnapshot>("vetta:projects:rename"),
	ARCHIVE: invokeChannel<[path: string], void>("vetta:projects:archive"),
	UNARCHIVE: invokeChannel<[path: string], void>("vetta:projects:unarchive"),
	REMOVE: invokeChannel<[path: string], void>("vetta:projects:remove"),
	/** main → renderer：无载荷，仅通知「项目列表已变，去重读」。 */
	CHANGED: eventChannel<[]>("vetta:projects:changed"),
} as const;
