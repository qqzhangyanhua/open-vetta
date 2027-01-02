import { PROJECTS_CHANNELS } from "../../shared/projects-ipc.js";
import { getDesktopProjectService } from "../projects/project-service-instance.js";
import { composeDisposers, handleIpc } from "./typed-ipc.js";

function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function asOptionalString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * 项目增删改查的渲染进程入口。
 *
 * 渲染进程此前自己 `config.get()` → 改数组 → `config.set()`，与插件/Action 走的
 * ProjectService 形成两条并行写路径：校验（绝对路径、必须是目录）只有后者做，
 * 变更广播也只有后者发。这里把渲染进程接回同一个服务，写入只剩一条路径。
 */
export function registerProjectsIpc(): () => void {
	return composeDisposers(
		handleIpc(PROJECTS_CHANNELS.LIST, () => getDesktopProjectService().list()),
		handleIpc(PROJECTS_CHANNELS.CREATE, (_event, input) => {
			const raw = (input ?? {}) as Record<string, unknown>;
			return getDesktopProjectService().create(asString(raw.name), asOptionalString(raw.path));
		}),
		handleIpc(PROJECTS_CHANNELS.OPEN, (_event, input) => {
			const raw = (input ?? {}) as Record<string, unknown>;
			return getDesktopProjectService().open(asString(raw.path), asOptionalString(raw.name));
		}),
		handleIpc(PROJECTS_CHANNELS.RENAME, (_event, input) => {
			const raw = (input ?? {}) as Record<string, unknown>;
			return getDesktopProjectService().rename(asString(raw.path), asString(raw.name));
		}),
		handleIpc(PROJECTS_CHANNELS.ARCHIVE, (_event, path) => getDesktopProjectService().archive(asString(path))),
		handleIpc(PROJECTS_CHANNELS.UNARCHIVE, (_event, path) => getDesktopProjectService().unarchive(asString(path))),
		handleIpc(PROJECTS_CHANNELS.REMOVE, (_event, path) => getDesktopProjectService().remove(asString(path))),
	);
}
