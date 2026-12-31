import { startConfiguredPluginDevWatches } from "../plugins/plugin-dev-bootstrap.js";
import type { MainLog } from "./types.js";

/** 开发态按配置拉起插件开发会话；结果只记日志，失败不影响启动。 */
export function startPluginDevSessions({ appRoot, log }: { appRoot: string; log: MainLog }): Promise<void> {
	return startConfiguredPluginDevWatches(appRoot)
		.then(({ ready, failures }) => {
			if (ready.length > 0) {
				log.info("plugin development sessions ready", {
					plugins: ready.map((project) => project.id),
				});
			}
			if (failures.length > 0) {
				log.error("some configured plugin development sessions failed", {
					failures: failures.map(({ project, error }) => ({
						pluginId: project.id,
						projectDir: project.projectDir,
						error: error.message,
					})),
				});
			}
		})
		.catch((error: unknown) => {
			log.error("failed to start configured plugin development sessions", error);
		});
}
